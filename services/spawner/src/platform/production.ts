import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { PlatformService } from "./service.ts";
import type { PlatformCatalog } from "./types.ts";
import { AppError } from "../errors.ts";

type Pin = { name: string; version: string; sha256: string };
export type ProductionProfile = { imageId: string; canaryImageId?: string; catalogToken: string; plugins: Pin[] };

const embedded = new Map([
  ["dsh-study-material-design", "0.4.10"],
  ["dsh-study-planning", "0.1.2"],
]);
const downloadable = new Set(["trip-workflow", "photo-deck", "ontology", "context-hub"].map(p => "dsh-study-" + p));

export function readPins(raw: string): Pin[] | null {
  let list;
  try { list = JSON.parse(raw); } catch { return null; }
  if (!Array.isArray(list) || list.length > embedded.size + downloadable.size) return null;
  const seen = new Set<string>();
  for (const p of list) {
    if (!p || typeof p.name !== "string" || seen.has(p.name) ||
        typeof p.version !== "string" || !/^\d+\.\d+\.\d+$/.test(p.version) ||
        typeof p.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(p.sha256) ||
        (!downloadable.has(p.name) && embedded.get(p.name) !== p.version)) return null;
    seen.add(p.name);
  }
  return list;
}

function unavailable(): never { throw new AppError("service_unavailable"); }

// Match the published set exactly. Never mutate the shared catalog or serve an unverified file by ID.
export async function productionDistribution(profile: ProductionProfile, source: PlatformCatalog,
    platform: Pick<PlatformService, "findPlugin" | "pluginTarballPath">, origin: string, download?: string) {
  const pins = new Map(profile.plugins.map(pin => [pin.name, pin]));
  if (!Array.isArray(source.plugins) || source.plugins.length !== pins.size ||
      !Array.isArray(source.disabledPlugins) || source.disabledPlugins.length ||
      !Array.isArray(source.builtinPlugins) || source.builtinPlugins.some(p =>
        !p.enabled || p.status === "disabled" || (p.replacedBy && (p.replacedBy !== p.name || !pins.has(p.name))))) unavailable();
  const plugins = [];
  let bytes: Buffer | undefined;
  for (const plugin of source.plugins) {
    const pin = pins.get(plugin.name);
    const id = /\/internal\/plugins\/(pp_[0-9a-f]{16})\.tgz$/.exec(plugin.url)?.[1];
    if (!pin || pin.version !== plugin.version || !id || plugin.url !== origin + "/internal/plugins/" + id + ".tgz") unavailable();
    pins.delete(pin.name);
    const row = await platform.findPlugin(id);
    if (!row?.enabled || row.package_name !== pin.name || row.version !== pin.version ||
        (row.replaces_builtin && row.replaces_builtin !== pin.name) || row.tarball_file !== id + ".tgz") unavailable();
    const file = platform.pluginTarballPath(row.tarball_file);
    if (!file) unavailable();
    const data = await readFile(file).catch(unavailable);
    if (!data.length || data.length > 20 * 1024 * 1024 ||
        createHash("sha256").update(data).digest("hex") !== pin.sha256) unavailable();
    if (!embedded.has(pin.name)) {
      plugins.push({ name: pin.name, version: pin.version, url: plugin.url, sha256: pin.sha256 });
      if (download === id) bytes = data;
    }
  }
  const builtinPlugins = source.builtinPlugins.map(p => embedded.has(p.name)
    ? {name:p.name, version:p.name === "dsh-study-planning" ? "0.1.3" : "0.4.12", enabled:true, status:"active"} : p);
  return { catalog: { ...source, studyProfile: "study-production", builtinPlugins, plugins }, bytes };
}
