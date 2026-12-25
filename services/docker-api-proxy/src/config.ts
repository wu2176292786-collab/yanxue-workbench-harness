/**
 * docker-api-proxy 配置：全部来自服务端环境变量，绝不来自请求。
 *
 * 威胁模型（docs/plans/2026-12-21-architecture-hardening.md 工作包 2-2）：
 * spawner 进程被攻破后不能获得宿主 root 等价能力。owner/镜像集/网络/
 * 资源上下限/seccomp 全部由本进程固定配置决定——请求正文或头里的任何
 * 「自称 owner」「自带 seccomp」「自带镜像」都不被信任。
 */

import { readFileSync } from "node:fs";

import { readGrants, type Grant } from "./grants.ts";

export class ProxyConfigError extends Error {}

export interface ProxyConfig {
  /** 本代理固定服务的 owner（生产 yx-cloud / 预发 yx-staging）。 */
  owner: string;
  /** 规范化 owner 规则的默认归属：无 owner 标签的 legacy 对象按此计。 */
  legacyOwner: string;
  volumeGrants?: Grant[];
  listenHost: string;
  listenPort: number;
  /** 真实 Docker daemon 的 unix socket。 */
  socketPath: string;
  /** 实例镜像允许集：tag（yx-harness:<tag>）或不可变镜像 ID（sha256:hex64）。 */
  allowedImages: string[];
  /** 实例容器唯一允许加入的网络。 */
  tenantNetwork: string;
  /** 容器创建时强制注入的 runsc 运行时名（空串 = 不强制，开发用）。 */
  runtime: string;
  /** 容器创建时强制注入的 seccomp JSON 原文（空串 = 不注入）。 */
  seccompJson: string;
  /** LiteLLM 唯一固定重启许可：容器名（空串 = 不提供该许可）。 */
  litellmContainer: string;
  /** LiteLLM 容器必须携带的 compose project 标签值；空串按 owner 推导。 */
  litellmProject: string;
  /** 资源上下限（字节 / nanoCPU / pid 数）。上限必须 ≥ 下限。 */
  memoryMin: number;
  memoryMax: number;
  nanoCpusMin: number;
  nanoCpusMax: number;
  pidsMin: number;
  pidsMax: number;
  /** Env 数组总大小（字节）上限。 */
  envTotalBytesMax: number;
  /** tmpfs /tmp 大小上限（字节）。 */
  tmpfsSizeMax: number;
  /** 请求正文大小上限（字节）。 */
  bodyBytesMax: number;
  /** exec stdin 流式总字节上限。 */
  execStdinBytesMax: number;
  /** 上游 daemon 请求超时（毫秒）。 */
  upstreamTimeoutMs: number;
}

function requireEnv(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name]?.trim() ?? "";
  if (!value) throw new ProxyConfigError(`缺少必需环境变量 ${name}`);
  return value;
}

function parseIntRange(
  env: NodeJS.ProcessEnv,
  name: string,
  fallback: number,
  min: number,
  max: number,
): number {
  const raw = env[name]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new ProxyConfigError(`${name} 必须是 ${min}–${max} 之间的整数（收到 ${raw.slice(0, 40)}）`);
  }
  return value;
}

const SHA256_ID = /^sha256:[0-9a-f]{64}$/;
/** 实例镜像 tag 形态：yx-harness:<tag>，tag 为字母数字与 . _ -。 */
const IMAGE_TAG = /^yx-harness:[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ProxyConfig {
  const owner = requireEnv(env, "YX_PROXY_OWNER");
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(owner)) {
    throw new ProxyConfigError("YX_PROXY_OWNER 只能是小写字母/数字/连字符");
  }
  const legacyOwner = (env.YX_PROXY_LEGACY_OWNER?.trim() || "yx-cloud");
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(legacyOwner)) {
    throw new ProxyConfigError("YX_PROXY_LEGACY_OWNER 只能是小写字母/数字/连字符");
  }

  const images = (env.YX_PROXY_ALLOWED_IMAGES ?? "")
    .split(/[,\s]+/)
    .map((item) => item.trim())
    .filter(Boolean);
  if (images.length === 0) {
    throw new ProxyConfigError("YX_PROXY_ALLOWED_IMAGES 为空——不知道允许哪个实例镜像时绝不能放行任意镜像");
  }
  for (const image of images) {
    if (!SHA256_ID.test(image) && !IMAGE_TAG.test(image)) {
      throw new ProxyConfigError(
        `YX_PROXY_ALLOWED_IMAGES 只接受 yx-harness:<tag> 或 sha256:<hex64> 镜像 ID（收到 ${image.slice(0, 60)}）`,
      );
    }
  }

  let volumeGrants: Grant[] | undefined;
  if (env.YX_PROXY_VOLUME_GRANTS_FILE !== undefined) {
    try {
      if (owner === legacyOwner || images.some(image => !SHA256_ID.test(image))) throw Error();
      volumeGrants = readGrants(env.YX_PROXY_VOLUME_GRANTS_FILE, owner);
      if (volumeGrants.some(g => !images.includes(g.image))) throw Error();
    } catch {
      throw new ProxyConfigError("历史数据卷授权清单不合法");
    }
  }

  const tenantNetwork = requireEnv(env, "YX_PROXY_TENANT_NETWORK");
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(tenantNetwork)) {
    throw new ProxyConfigError("YX_PROXY_TENANT_NETWORK 不是合法 Docker 网络名");
  }

  const runtime = (env.YX_PROXY_RUNTIME ?? "runsc").trim();
  if (runtime !== "" && runtime !== "runsc") {
    throw new ProxyConfigError("YX_PROXY_RUNTIME 只接受 runsc 或空（空 = 开发环境不强制）");
  }

  let seccompJson = "";
  const seccompFile = (env.YX_PROXY_SECCOMP_FILE ?? "").trim();
  if (seccompFile) {
    try {
      seccompJson = readFileSync(seccompFile, "utf8").trim();
    } catch (error) {
      throw new ProxyConfigError(
        `YX_PROXY_SECCOMP_FILE 不可读：${error instanceof Error ? error.message : String(error)}`,
      );
    }
    try {
      JSON.parse(seccompJson);
    } catch {
      throw new ProxyConfigError("YX_PROXY_SECCOMP_FILE 不是合法 JSON");
    }
    if (seccompJson.length > 1_048_576) {
      throw new ProxyConfigError("YX_PROXY_SECCOMP_FILE 超过 1MiB，不是 seccomp profile 的合理形态");
    }
  }

  const memoryMin = parseIntRange(env, "YX_PROXY_MEMORY_MIN_MB", 128, 4, 65_536) * 1024 * 1024;
  const memoryMax = parseIntRange(env, "YX_PROXY_MEMORY_MAX_MB", 4096, 4, 262_144) * 1024 * 1024;
  if (memoryMax < memoryMin) throw new ProxyConfigError("YX_PROXY_MEMORY_MAX_MB 不能小于 MIN");
  const nanoCpusMin = parseIntRange(env, "YX_PROXY_CPUS_MIN_MC", 100, 10, 64_000) * 1_000_000;
  const nanoCpusMax = parseIntRange(env, "YX_PROXY_CPUS_MAX_MC", 4000, 10, 256_000) * 1_000_000;
  if (nanoCpusMax < nanoCpusMin) throw new ProxyConfigError("YX_PROXY_CPUS_MAX_MC 不能小于 MIN");
  const pidsMin = parseIntRange(env, "YX_PROXY_PIDS_MIN", 16, 1, 65_536);
  const pidsMax = parseIntRange(env, "YX_PROXY_PIDS_MAX", 4096, 1, 262_144);
  if (pidsMax < pidsMin) throw new ProxyConfigError("YX_PROXY_PIDS_MAX 不能小于 MIN");

  const litellmContainer = (env.YX_PROXY_LITELLM_CONTAINER ?? "").trim();
  if (litellmContainer && !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(litellmContainer)) {
    throw new ProxyConfigError("YX_PROXY_LITELLM_CONTAINER 不是合法容器名");
  }
  const litellmProject = (env.YX_PROXY_LITELLM_PROJECT ?? "").trim() || owner;

  const listenPort = parseIntRange(env, "YX_PROXY_PORT", 2375, 1, 65_535);

  return {
    owner,
    legacyOwner,
    volumeGrants,
    listenHost: (env.YX_PROXY_HOST ?? "0.0.0.0").trim() || "0.0.0.0",
    listenPort,
    socketPath: (env.YX_PROXY_SOCKET ?? "/var/run/docker.sock").trim(),
    allowedImages: [...new Set(images)],
    tenantNetwork,
    runtime,
    seccompJson,
    litellmContainer,
    litellmProject,
    memoryMin,
    memoryMax,
    nanoCpusMin,
    nanoCpusMax,
    pidsMin,
    pidsMax,
    envTotalBytesMax: parseIntRange(env, "YX_PROXY_ENV_TOTAL_BYTES_MAX", 32_768, 1_024, 1_048_576),
    tmpfsSizeMax: parseIntRange(env, "YX_PROXY_TMPFS_SIZE_MAX_MB", 256, 1, 4096) * 1024 * 1024,
    bodyBytesMax: parseIntRange(env, "YX_PROXY_BODY_BYTES_MAX", 262_144, 4_096, 4_194_304),
    execStdinBytesMax: parseIntRange(env, "YX_PROXY_EXEC_STDIN_BYTES_MAX", 16_384, 1_024, 1_048_576),
    upstreamTimeoutMs: parseIntRange(env, "YX_PROXY_UPSTREAM_TIMEOUT_MS", 120_000, 1_000, 600_000),
  };
}
