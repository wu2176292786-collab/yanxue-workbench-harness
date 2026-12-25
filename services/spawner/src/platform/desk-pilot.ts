import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Pool } from "pg";
import type { ConfigEnv, InstanceConfig, SpawnerConfig } from "../config.ts";
import { AppError } from "../errors.ts";
import { inspectPluginTarball } from "./plugin-package.ts";
import type { PlatformCatalog } from "./types.ts";

const name = "dsh-study-material-design";
const previous = "0.4.10";
export const version = "0.4.17";
const legacyVersion = "0.4.12";

export interface DeskPilot {
  user: string;
  tenant: string;
  instance: string;
  sha: string;
  token: string;
  version: typeof version | "0.4.18" | typeof legacyVersion;
  paid?: {
    worker: string;
    billing: string;
    review: string;
    reviewUrl: string;
    // 轮换模式按实例当前 gateway_key_id 核对，无需长期固定密钥指纹。
    gatewayHash: string | null;
  };
}

export function readPilot(env: ConfigEnv, pin: InstanceConfig["canary"], common: string): DeskPilot | null {
  const tenant = env.YX_DESK_PILOT_TENANT ?? "";
  const instance = env.YX_DESK_PILOT_INSTANCE ?? "";
  const sha = env.YX_DESK_PILOT_SHA256 ?? "";
  const token = env.YX_DESK_PILOT_TOKEN ?? "";
  if (!pin || !common || token === common || !/^t_[0-9a-f]{16}$/.test(tenant) ||
      !/^inst_[0-9a-f]{16}$/.test(instance) || !/^[a-f0-9]{64}$/.test(sha) ||
      !/^[a-f0-9]{64}$/.test(token) || token === sha) return null;
  const pilot = { user: pin.userId, tenant, instance, sha, token };
  const worker = env.YX_DESK_WORKER_TOKEN ?? "";
  const billing = env.YX_DESK_BILLING_TOKEN ?? "";
  const review = env.YX_DESK_REVIEW_TOKEN ?? "";
  const reviewUrl = env.YX_DESK_REVIEW_URL ?? "";
  if (![worker, billing, review, reviewUrl, env.YX_DESK_ROTATING, env.YX_DESK_GATEWAY_KEY_HASH].some(Boolean)) {
    return { ...pilot, version: legacyVersion };
  }
  const keys = [worker, billing, review];
  const gatewayHash = env.YX_DESK_ROTATING === "on" ? null : env.YX_DESK_GATEWAY_KEY_HASH ?? "";
  const base = (env.YX_INSTANCE_STUDY_API_BASE?.trim() || "http://study-backend:8896").replace(/\/+$/, "");
  if (keys.some(k => !/^[a-f0-9]{64}$/.test(k) || [token, common, sha, gatewayHash].includes(k)) ||
      new Set(keys).size !== keys.length || (gatewayHash !== null && !/^[a-f0-9]{64}$/.test(gatewayHash)) ||
      !/^https?:\/\/[\w.-]+(:\d+)?$/.test(reviewUrl) || reviewUrl !== base) return null;
  // Only the cutover overlay supplies an explicit, inventory-checked version.
  const selected = env.YX_DESK_PILOT_VERSION ?? version;
  if (selected !== version && selected !== "0.4.18") return null;
  return { ...pilot, version: selected, paid: { worker, billing, review, reviewUrl, gatewayHash } };
}

export function scopedToken(header: string | undefined, pilot: DeskPilot) {
  const actual = Buffer.from(header ?? "");
  const expected = Buffer.from("Bearer " + pilot.token);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export async function bound(pool: Pool, pilot: DeskPilot, staging = false) {
  const result = await pool.query(
    `SELECT 1 FROM instances i JOIN users u ON u.id=i.user_id AND u.tenant_id=i.tenant_id
      WHERE u.status='active' AND i.id=$1 AND i.user_id=$2 AND i.tenant_id=$3
        AND (i.status IN ('booting','ready','idle') OR ($4 AND i.status='stopped'))`,
    [pilot.instance, pilot.user, pilot.tenant, staging],
  );
  return result.rowCount === 1;
}

export function reserved(info: { packageName: string; version: string }) {
  return info.packageName === name && /^0\.4\.1[2-8]$/.test(info.version);
}

function pathFor(config: SpawnerConfig, pilot: DeskPilot) {
  return join(config.platform.dir, "desk-pilot", [pilot.user, pilot.tenant, pilot.instance, pilot.sha].join("-") + ".tgz");
}

function digest(bytes: Buffer) {
  return createHash("sha256").update(bytes).digest("hex");
}

export async function stage(
  config: SpawnerConfig, pilot: DeskPilot, bytes: Buffer | null, audit: () => Promise<void>,
) {
  const dest = pathFor(config, pilot);
  if (!bytes) {
    rmSync(dest, { force: true });
    return audit();
  }
  if (digest(bytes) !== pilot.sha) throw new AppError("invalid_request");
  const info = inspectPluginTarball(bytes);
  if (!reserved(info) || info.version !== pilot.version) throw new AppError("invalid_request");
  mkdirSync(join(config.platform.dir, "desk-pilot"), { recursive: true, mode: 0o700 });
  const tmp = dest + "." + randomUUID();
  try {
    writeFileSync(tmp, bytes, { flag: "wx", mode: 0o600 });
    await audit();
    renameSync(tmp, dest);
  } finally {
    rmSync(tmp, { force: true });
  }
}

export function downloadPath(pilot: DeskPilot) {
  return "/internal/desk-pilot/" + pilot.sha + ".tgz";
}

// Verify a pre-existing package once per digest, not on every catalog poll.
let inspected: { sha: string; version: string } | undefined;

export function candidate(config: SpawnerConfig, pilot: DeskPilot, source: PlatformCatalog) {
  const rows = source.plugins.filter(plugin => plugin.name === name);
  if (rows.length !== 1 || rows[0]?.version !== previous) return null;
  let bytes: Buffer;
  try {
    bytes = readFileSync(pathFor(config, pilot));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
  if (digest(bytes) !== pilot.sha) return null;
  if (inspected?.sha !== pilot.sha) {
    const info = inspectPluginTarball(bytes);
    if (!reserved(info)) return null;
    inspected = { sha: pilot.sha, version: info.version };
  }
  if (inspected.version !== pilot.version) return null;
  const path = downloadPath(pilot);
  const url = config.platform.internalBaseUrl + path;
  const plugins = source.plugins.map(row => row.name === name ? { ...row, version: pilot.version, url } : row);
  return { catalog: { ...source, plugins }, path, bytes };
}
