import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Pool } from "pg";
import type { InstanceConfig, SpawnerConfig } from "../config.ts";
import type { PlatformCatalog } from "./types.ts";
import { inspectPluginTarball } from "./desk-package.ts";
import { AppError } from "../errors.ts";

const name = "dsh-study-material-design";
const version = "0.4.12";
const previous = "0.4.10";
export const pilotPath = "/internal/desk-pilot/";
export interface DeskPilot {
  user: string;
  tenant: string;
  instance: string;
  sha: string;
  token: string;
}

export function readPilot(env: NodeJS.ProcessEnv, pin: InstanceConfig["canary"], common: string): DeskPilot | null {
  const tenant = env.YX_DESK_PILOT_TENANT ?? "";
  const instance = env.YX_DESK_PILOT_INSTANCE ?? "";
  const sha = env.YX_DESK_PILOT_SHA256 ?? "";
  const token = env.YX_DESK_PILOT_TOKEN ?? "";
  if (!pin || !common || token === common || !/^t_[0-9a-f]{16}$/.test(tenant) ||
      !/^inst_[0-9a-f]{16}$/.test(instance) || !/^[a-f0-9]{64}$/.test(sha) ||
      !/^[a-f0-9]{64}$/.test(token) || token === sha) return null;
  return { user:pin.userId, tenant, instance, sha, token };
}

export function scopedToken(header: string | undefined, p: DeskPilot) {
  const a = Buffer.from(header ?? "");
  const b = Buffer.from("Bearer " + p.token);
  return a.length === b.length && timingSafeEqual(a,b);
}
export function bound(pool: Pool, p: DeskPilot, staging=false) {
  return pool.query(
    "SELECT 1 FROM instances i JOIN users u ON u.id=i.user_id AND u.tenant_id=i.tenant_id " +
    "WHERE u.status='active' AND i.id=$1 AND i.user_id=$2 AND i.tenant_id=$3 " +
    "AND (i.status IN ('booting','ready','idle') OR ($4 AND i.status='stopped'))",
    [p.instance,p.user,p.tenant,staging],
  ).then(res => res.rowCount === 1);
}
export function reserved(info: { packageName:string; version:string }) {
  return info.packageName === name && info.version === version;
}
function pathFor(config: SpawnerConfig, p: DeskPilot) {
  return join(config.platform.dir,"desk-pilot",p.user+"-"+p.tenant+"-"+p.instance+"-"+p.sha+".tgz");
}
const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
export function stage(config: SpawnerConfig, p: DeskPilot, bytes: Buffer | null) {
  const dest = pathFor(config,p);
  if (!bytes) return rmSync(dest,{ force:true });
  if (digest(bytes) !== p.sha || !reserved(inspectPluginTarball(bytes))) throw new AppError("invalid_request");
  mkdirSync(join(config.platform.dir,"desk-pilot"),{recursive:true,mode:0o700});
  const tmp = dest+"."+randomUUID();
  try {
    writeFileSync(tmp,bytes,{flag:"wx",mode:0o600});
    renameSync(tmp,dest);
  } finally { rmSync(tmp,{force:true}); }
}
function selected(config: SpawnerConfig, p: DeskPilot, source: PlatformCatalog) {
  const rows = source.plugins.filter(plugin=>plugin.name===name);
  if (rows.length!==1 || rows[0]?.version!==previous) return null;
  const bytes = readFileSync(pathFor(config,p));
  if (digest(bytes)!==p.sha) return null;
  const path = pilotPath+p.sha+".tgz";
  const url = config.platform.internalBaseUrl+path;
  // 只派生本次请求的返回值，不动共享目录、版本、模型或全局插件记录。
  const plugins = source.plugins.map(row=>row.name===name ? {...row,version,url} : row);
  return { catalog:{...source,plugins}, path, bytes };
}
export function candidate(config: SpawnerConfig, p: DeskPilot, source: PlatformCatalog) {
  try { return selected(config,p,source); } catch { return null; }
}
