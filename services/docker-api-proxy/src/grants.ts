import { readFileSync, statSync } from "node:fs";
import { INSTANCE_ID_PATTERN, TENANT_ID_PATTERN } from "./shapes.ts";
import type { InspectedVolume } from "./backend.ts";

export interface Grant {
  volume: string;
  image: string;
  created: string;
  instance: string;
  tenant: string | null;
  original: string | null;
  mode: "use" | "hold";
}

// Immutable for a proxy lifetime. Revoke by changing use to hold and draining/restarting
// the proxy, which also discards outstanding exec grants. Never drop a reserved name.
export function readGrants(path: string, owner: string): Grant[] {
  const stat = statSync(path);
  if (!stat.isFile() || stat.size > 1_048_576 || stat.mode & 0o077) throw Error();
  const data = JSON.parse(readFileSync(path, "utf8"));
  if (data.owner !== owner || !Array.isArray(data.volumes) || !data.volumes.length) throw Error();
  const grants: Grant[] = data.volumes;
  for (const g of grants) {
    if (Object.keys(g).sort().join() !== "created,image,instance,mode,original,tenant,volume" ||
        typeof g.image !== "string" || !/^sha256:[0-9a-f]{64}$/.test(g.image) ||
        typeof g.instance !== "string" || !INSTANCE_ID_PATTERN.test(g.instance) ||
        typeof g.created !== "string" || !Number.isFinite(Date.parse(g.created)) ||
        !(g.mode === "use" || g.mode === "hold") ||
        !(g.tenant === null ? g.mode === "hold" : typeof g.tenant === "string" && TENANT_ID_PATTERN.test(g.tenant)) ||
        !(g.original === null || (typeof g.original === "string" && /^[a-f0-9]{64}$/.test(g.original))) ||
        !(g.volume === `yx-prewarm-${g.instance}-data` || (g.tenant && g.volume === `yx-tenant-${g.tenant}-data`))) {
      throw Error();
    }
  }
  for (const key of ["volume", "instance", "tenant", "original"] as const) {
    const values = grants.map(g => g[key]).filter(Boolean);
    if (new Set(values).size !== values.length) throw Error();
  }
  return grants;
}

export function matchesVolume(g: Grant, v: InspectedVolume): boolean {
  return g.mode === "use" && g.volume === v.name && g.created === v.created &&
    v.local && Object.keys(v.labels).every(k => k === "yx.spawner.managed" && v.labels[k] === "true");
}

export function matchesIdentity(g: Grant, labels: Record<string, string>, original = false): boolean {
  if (g.mode !== "use" || !g.tenant || labels["yx.spawner.managed"] !== "true" ||
      labels["yx.instance-id"] !== g.instance) return false;
  const adopted = labels["yx.adopted-tenant-id"];
  if (g.volume.startsWith("yx-prewarm-")) {
    return labels["yx.prewarm"] === "true" && labels["yx.tenant-id"] === undefined &&
      (adopted === g.tenant || (original && adopted === undefined));
  }
  return labels["yx.tenant-id"] === g.tenant && !("yx.prewarm" in labels) && adopted === undefined;
}
