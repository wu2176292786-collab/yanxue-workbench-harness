/**
 * Spawner 运行时配置（TASK-3.1）。
 *
 * 设计原则：
 * - 启动即校验：缺配置、占位符、明显不安全的组合一律抛 ConfigError，由 index.ts
 *   打印到 stderr 后以非 0 退出；绝不带着半截配置启动。
 * - 错误信息只点名变量，不回显变量值（避免密钥进日志）。
 * - 生产环境强制 HTTPS 公开地址 + Secure Cookie；开发环境才允许明文 HTTP。
 *
 * 变量命名沿用 M2 网关客户端的 YX_ 前缀；本文件只负责 Spawner 自身，
 * 网关密钥托管配置见 src/gateway/config.ts（M2 所有权，本任务不改）。
 */

import { readPins, type ProductionProfile } from "./platform/production.ts";
import { readPilot, type DeskPilot } from "./platform/desk-pilot.ts";
import { DEFAULT_RADAR_CONFIG, type RadarConfig } from "./radar/engine.ts";

export const PILOT_ROLES: readonly string[] = Object.freeze([
  "material-designer", "resource-coordinator", "planning-designer", "course-designer",
  "handbook-designer", "cost-estimator", "safety-reviewer",
]);

export class ConfigError extends Error {
  readonly issues: string[];

  constructor(issues: string[]) {
    super(`配置校验失败：\n- ${issues.join("\n- ")}`);
    this.name = "ConfigError";
    this.issues = issues;
  }
}

export type AppEnv = "development" | "production" | "test";

export interface LoginRateLimitConfig {
  /** 同一 IP 在窗口内允许的失败次数。 */
  ipMaxFailures: number;
  ipWindowMs: number;
  /** 同一账号在窗口内允许的失败次数；达到后锁定。 */
  accountMaxFailures: number;
  accountWindowMs: number;
}

/** 实例生命周期与运行时（TASK-3.3）。 */
export interface InstanceConfig {
  /** M1 镜像，默认 yx-harness:m1。 */
  image: string;
  /** 单账号灰度，仅影响新建容器。两项均未配置时关闭。 */
  deskPilot: DeskPilot | null;
  production?: ProductionProfile;
  canary: Readonly<{ userId: string; imageId: string;
    pilot?: { browserProofKey: string; studyApiBase: string; tenantTokenSecret: string; bindings: string } }> | null;
  /** 生产应为 tenant-net；空串表示 Docker 默认网络（仅本地调试）。 */
  network: string;
  /**
   * 实例归属标签（2026-12-21，PR #33 返修 P0）：`yx.spawner.owner` 的值。
   * 默认 yx-cloud；同机第二 compose 项目（预发）必须设成自己的项目名。
   * 升级前创建的无 owner 标签容器按默认 owner（yx-cloud）处理——生产升级
   * 后现存的未标签实例不会被对账误删。
   */
  owner: string;
  /**
   * 容器运行时（TASK-4.1）：生产用 runsc（gVisor），开发/测试默认 runc
   * （Linux 开发机未必安装 runsc）。生产环境强制 runsc。
   */
  runtime: string;
  /**
   * Path B（R3 §6.1）：自定义 seccomp 在宿主机上的绝对路径，传入容器的
   * `--security-opt seccomp=<path>`，恢复 runsc/runc 下 bwrap 所需的命名空间
   * syscall。空串表示用 Docker 默认 profile（仅本机调试）。
   */
  seccompProfile: string;
  /**
   * D12：实例地址获取方式必须可替换。
   * container-ip：生产 Linux，直接访问 tenant-net 内的容器 IP；
   * published：本机 macOS / 测试，映射到 127.0.0.1 的随机端口。
   */
  endpointMode: "container-ip" | "published";
  publishHost: string;
  memoryMb: number;
  pidsLimit: number;
  startTimeoutMs: number;
  healthPollMs: number;
  stopGraceSeconds: number;
  idleStopMs: number;
  maxInstances: number;
  prewarmSize: number;
  /** 迁移期间保留的旧池仍计入物理容量，不能参与认领或回收。 */
  prewarmHoldIds: string[];
  queueWaitMs: number;
  queueCapacity: number;
  hostDomain: string;
  /**
   * 本机/非 443 部署时公开 authority 需要带端口（例如本地 :8080），
   * 否则 Harness Cookie 的 authority 与浏览器 Host 不一致。生产 443 留空。
   */
  publicPort: number | null;
  gatewayMode: "mock" | "real";
  gatewayBaseUrl: string;
  imageGatewayBaseUrl: string;
  studioBackground: boolean;
  studioBackgroundConcurrency: number;
  studyApiBase: string;
  /** 实例内 Agent 工具直连 PPT 工作区服务的地址（tenant-net 静态 IP）。 */
  deckApiBase: string;
  studyTenantHeader: string;
  tenantTokenSecret: string;
  tenantTokenTtlSeconds: number;
  tenantTokenIssuer: string;
  tenantTokenAudience: string;
  /**
   * 平台级模型/插件分发（2026-12-04）：实例启动时从这里拉 catalog.json。
   * 地址与令牌通过环境变量注入容器；未配置时实例退回镜像内置模型。
   */
  platformConfigUrl: string;
  platformConfigToken: string;
  /**
   * 内网 web 代理（2026-12-05）：实例的搜索/抓取插件指向这里。
   * 代理持有上游密钥并出公网；实例只拿平台统一令牌。
   */
  webProxyBaseUrl: string;
  webProxyToken: string;
  /**
   * 手册隔离渲染签名服务地址（2026-12-18，计划 §5.6）：实例插件
   * POST $YX_HANDBOOK_RENDER_BASE/render 制作手册。空串表示未开通——插件
   * 保持「尚未开通手册文件核验」文案（向后兼容）。
   */
  handbookRenderBase: string;
  /** /admin/revoke 共享头令牌（spawner 与渲染服务持有；实例 FORBIDDEN）。 */
  handbookAdminToken: string;
}

/** 运营控制台 v1：用量统计的数据源（admin 用量面板）。 */
export interface UsageConfig {
  /** 生图张数计数的 Redis；空串表示未配置（面板生图列显示不可用）。 */
  redisUrl: string;
  /** image-quota 的 key 前缀，与网关一致（默认 yx:imgq）。 */
  redisPrefix: string;
  /** LiteLLM 用量库的只读连接串；空串表示未配置（面板文本列显示不可用）。 */
  litellmDatabaseUrl: string;
  /**
   * LiteLLM 原生 Dashboard 的对外地址（管理员会话门后的子域）。
   * 空串表示不展示入口；管理台用量页据此渲染「打开模型网关 Dashboard」。
   */
  litellmUiUrl: string;
}

/** 全局模型 / 插件管理台（2026-12-04）。 */
export interface PlatformConfig {
  /** /etc/yx/agent-config（Spawner 可写、LiteLLM/gateway-front 只读挂载）。 */
  dir: string;
  /** 分发给实例子进程的内网基址，例如 http://172.32.40.2:8080。 */
  internalBaseUrl: string;
  /** 实例拉取 catalog/插件时的 Bearer 令牌；空串表示关闭分发。 */
  token: string;
}

/** 薄积分层 v1（钱包 / 流水 / 兑换码 / 每日免费额度 / 定价双写）。 */
export interface CreditsConfig {
  /** 关闭后管理台仍可看历史流水，但不再记账/发放/兑换。 */
  enabled: boolean;
  /** 1 积分的人民币价值（默认 0.1）。 */
  cnyPerCredit: number;
  /** 文本用户价相对上游成本的加价倍率（默认 1.2）。 */
  textMarkup: number;
  /** 每个活跃用户每天补满的免费积分（内测 ¥5/天 = 50 积分）。 */
  dailyFreeCredits: number;
  /** 固定记账汇率（USD per CNY），与网关预算口径一致。 */
  usdPerCny: number;
  /** LiteLLM 管理面地址（模型定价同步）。 */
  litellmAdminUrl: string;
  /** 允许通过 Docker API 重启的网关容器名；空串表示不提供「应用并重启」。 */
  litellmContainer: string;
  /**
   * docker-api-proxy 的基址（http://host:port，工作包 2-2）。
   * 生产形态下 LiteLLM 重启与实例 Docker 操作都经代理；空串 = 直连 unix
   * socket 的旧路径（仅本机开发）。
   */
  dockerProxyUrl: string;
  /** 云上 LiteLLM 配置文件的绝对路径（双写目标）；空串表示仅写积分库。 */
  litellmConfigPath: string;
  /** 生图记账事件 Redis Stream；与 gateway-front 约定一致。 */
  imageStreamKey: string;
  /** 记账轮询间隔（毫秒）。 */
  syncIntervalMs: number;
  /** 生图模型白名单（LiteLLM 账本排除口径）。 */
  imageModels: string[];
}

export interface SpawnerConfig {
  env: AppEnv;
  port: number;
  /** 只供控制面访问研学后端，不能随 InstanceConfig 注入实例。 */
  learningAdmin: { baseUrl: string; key: string } | null;
  /** PostgreSQL 连接串（含密码），只允许来自环境变量/secret。 */
  databaseUrl: string;
  /** 灵感图镜像根目录（控制面本机）。空 = 未配置，镜像桥一律 404。 */
  inspirationMirrorDir: string | null;
  /** PPT 工作区上游（如 http://photo-deck:4199）。空 = 未配置，桥一律 503。 */
  photoDeckUpstream: string | null;
  /** 桥→photo-deck 的内网共享密钥（x-yx-internal）。空=本地开发模式，上游不验。 */
  photoDeckInternalSecret: string | null;
  usage: UsageConfig;
  platform: PlatformConfig;
  credits: CreditsConfig;
  /** 商机雷达后台监测（Study-Radar）。 */
  radar: RadarConfig;
  /** 对外公开基址，例如 https://spawner.example.com；无尾部斜杠。 */
  publicBaseUrl: string;
  /** 会话 Cookie 的 HMAC/摘要密钥；>= 32 字符，不入库。 */
  sessionSecret: string;
  sessionTtlSeconds: number;
  cookieName: string;
  cookieSecure: boolean;
  cookieSameSite: "Lax" | "Strict";
  /**
   * 例如 `.example.com`。生产给实例子域名共用登录态时需要；
   * 留空表示 host-only（Spawner 与实例不同域时浏览器不会把会话带给实例）。
   */
  sessionCookieDomain: string | null;
  /** 部署在 Caddy 之后时为 true，才信任 X-Forwarded-For 首段。 */
  trustProxy: boolean;
  passwordMinLength: number;
  loginRateLimit: LoginRateLimitConfig;
  /** 注册失败按 IP 限流，防止邀请码枚举。 */
  registrationRateLimit: { ipMaxFailures: number; ipWindowMs: number };
  bodyLimitBytes: number;
  instances: InstanceConfig;
}

export type ConfigEnv = Record<string, string | undefined>;

interface IssueList {
  add(message: string): void;
}

function parseInteger(
  env: ConfigEnv,
  name: string,
  fallback: number,
  issues: IssueList,
  min: number,
  max: number,
): number {
  const raw = env[name]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    issues.add(`${name} 必须是 ${min}–${max} 之间的整数`);
    return fallback;
  }
  return value;
}

function parseDecimal(
  env: ConfigEnv,
  name: string,
  fallback: number,
  issues: IssueList,
  min: number,
  max: number,
): number {
  const raw = env[name]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < min || value > max) {
    issues.add(`${name} 必须是 ${min}–${max} 之间的数字`);
    return fallback;
  }
  return value;
}

function parseBoolean(
  env: ConfigEnv,
  name: string,
  fallback: boolean,
  issues: IssueList,
): boolean {
  const raw = env[name]?.trim().toLowerCase();
  if (!raw) return fallback;
  if (["1", "true", "yes", "on"].includes(raw)) return true;
  if (["0", "false", "no", "off"].includes(raw)) return false;
  issues.add(`${name} 只能是 true/false（或 1/0）`);
  return fallback;
}

function parseAppEnv(env: ConfigEnv, issues: IssueList): AppEnv {
  const raw = env.NODE_ENV?.trim().toLowerCase();
  if (!raw) return "development";
  if (raw === "development" || raw === "production" || raw === "test") return raw;
  issues.add("NODE_ENV 只能是 development / production / test");
  return "development";
}

function parsePublicBaseUrl(raw: string, issues: IssueList): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    issues.add("YX_PUBLIC_BASE_URL 必须是完整 URL，例如 https://spawner.example.com");
    return "";
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    issues.add("YX_PUBLIC_BASE_URL 只支持 http/https");
    return "";
  }
  if (url.username || url.password) {
    issues.add("YX_PUBLIC_BASE_URL 不得包含用户名或密码");
    return "";
  }
  if (url.pathname !== "/" && url.pathname !== "") {
    issues.add("YX_PUBLIC_BASE_URL 不得带路径（子域名方案由 TASK-3.4 处理）");
    return "";
  }
  if (url.search || url.hash) {
    issues.add("YX_PUBLIC_BASE_URL 不得带查询串或锚点");
    return "";
  }
  return url.origin;
}

function parseDatabaseUrl(raw: string, issues: IssueList, label = "YX_DATABASE_URL"): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    issues.add(`${label} 不是合法 URL（需形如 postgres://user:pass@host:5432/db）`);
    return "";
  }
  if (url.protocol !== "postgres:" && url.protocol !== "postgresql:") {
    issues.add(`${label} 必须以 postgres:// 或 postgresql:// 开头`);
    return "";
  }
  return raw;
}

const PLACEHOLDER_SECRETS = new Set([
  "change-me",
  "changeme",
  "replace-me",
  "secret",
  "development-secret",
  "test-secret",
]);

/**
 * 读取并校验配置。任何问题汇总后一次性抛出，便于运维一次改完。
 * `env` 可注入，测试不依赖真实进程环境。
 */
export function loadConfig(env: ConfigEnv = process.env): SpawnerConfig {
  const issues: string[] = [];
  const add = (message: string) => issues.push(message);

  const appEnv = parseAppEnv(env, { add });

  const rawDatabaseUrl = env.YX_DATABASE_URL?.trim();
  const databaseUrl = rawDatabaseUrl ? parseDatabaseUrl(rawDatabaseUrl, { add }) : "";
  if (!rawDatabaseUrl) add("缺少 YX_DATABASE_URL");

  const rawPublicBaseUrl = env.YX_PUBLIC_BASE_URL?.trim();
  const publicBaseUrl = rawPublicBaseUrl ? parsePublicBaseUrl(rawPublicBaseUrl, { add }) : "";
  if (!rawPublicBaseUrl) add("缺少 YX_PUBLIC_BASE_URL");

  const sessionSecret = env.YX_SESSION_SECRET?.trim() ?? "";
  if (!sessionSecret) {
    add("缺少 YX_SESSION_SECRET（至少 32 个随机字符）");
  } else if (sessionSecret.length < 32) {
    add("YX_SESSION_SECRET 太短，至少 32 个字符");
  } else if (
    PLACEHOLDER_SECRETS.has(sessionSecret.toLowerCase()) ||
    /(change-me|replace-me|changeme)/i.test(sessionSecret)
  ) {
    add("YX_SESSION_SECRET 仍是占位符，拒绝启动");
  }

  const port = parseInteger(env, "YX_SPAWNER_PORT", 8080, { add }, 1, 65_535);

  const cookieSecure = parseBoolean(
    env,
    "YX_COOKIE_SECURE",
    appEnv === "production",
    { add },
  );

  if (appEnv === "production" && publicBaseUrl && !publicBaseUrl.startsWith("https://")) {
    add("生产环境 YX_PUBLIC_BASE_URL 必须是 https:// 地址");
  }
  if (appEnv === "production" && !cookieSecure) {
    add("生产环境 Cookie 必须带 Secure（YX_COOKIE_SECURE 不能为 false）");
  }

  const sameSiteRaw = env.YX_COOKIE_SAMESITE?.trim().toLowerCase() ?? "lax";
  let cookieSameSite: "Lax" | "Strict";
  if (sameSiteRaw === "lax") cookieSameSite = "Lax";
  else if (sameSiteRaw === "strict") cookieSameSite = "Strict";
  else {
    add("YX_COOKIE_SAMESITE 只能是 lax 或 strict（不使用 None）");
    cookieSameSite = "Lax";
  }

  const sessionTtlHours = parseInteger(env, "YX_SESSION_TTL_HOURS", 168, { add }, 1, 720);
  const trustProxy = parseBoolean(env, "YX_TRUST_PROXY", false, { add });
  // 内测放宽：默认最短 6 位；允许运营用环境变量调高，但不允许低于 6。
  const passwordMinLength = parseInteger(env, "YX_PASSWORD_MIN_LENGTH", 6, { add }, 6, 128);
  const loginRateLimit: LoginRateLimitConfig = {
    ipMaxFailures: parseInteger(env, "YX_LOGIN_IP_MAX_FAILURES", 30, { add }, 1, 10_000),
    ipWindowMs: parseInteger(env, "YX_LOGIN_IP_WINDOW_SECONDS", 900, { add }, 10, 86_400) * 1000,
    accountMaxFailures: parseInteger(env, "YX_LOGIN_ACCOUNT_MAX_FAILURES", 5, { add }, 1, 1_000),
    accountWindowMs:
      parseInteger(env, "YX_LOGIN_ACCOUNT_WINDOW_SECONDS", 900, { add }, 10, 86_400) * 1000,
  };
  const bodyLimitBytes = parseInteger(env, "YX_BODY_LIMIT_BYTES", 16 * 1024, { add }, 1_024, 1_048_576);
  const registrationRateLimit = {
    ipMaxFailures: parseInteger(env, "YX_REGISTER_IP_MAX_FAILURES", 20, { add }, 1, 10_000),
    ipWindowMs: parseInteger(env, "YX_REGISTER_IP_WINDOW_SECONDS", 900, { add }, 10, 86_400) * 1000,
  };

  // ── 实例生命周期 ────────────────────────────────────────────────
  const tenantTokenSecret = env.YX_TENANT_TOKEN_SECRET?.trim() ?? "";
  if (!tenantTokenSecret) {
    add("缺少 YX_TENANT_TOKEN_SECRET（至少 32 个随机字符，Spawner 与研学后端共享）");
  } else if (tenantTokenSecret.length < 32) {
    add("YX_TENANT_TOKEN_SECRET 太短，至少 32 个字符");
  } else if (
    PLACEHOLDER_SECRETS.has(tenantTokenSecret.toLowerCase()) ||
    /(change-me|replace-me|changeme)/i.test(tenantTokenSecret)
  ) {
    add("YX_TENANT_TOKEN_SECRET 仍是占位符，拒绝启动");
  }

  const endpointModeRaw = env.YX_INSTANCE_ENDPOINT_MODE?.trim().toLowerCase();
  let endpointMode: InstanceConfig["endpointMode"];
  if (endpointModeRaw === "container-ip" || endpointModeRaw === "published") {
    endpointMode = endpointModeRaw;
  } else if (endpointModeRaw) {
    add("YX_INSTANCE_ENDPOINT_MODE 只能是 container-ip 或 published");
    endpointMode = "container-ip";
  } else {
    // macOS 的 Docker Desktop 无法从宿主机直连容器 IP，本地默认用映射端口。
    endpointMode = process.platform === "darwin" ? "published" : "container-ip";
  }

  const runtimeRaw = env.YX_INSTANCE_RUNTIME?.trim().toLowerCase();
  let runtime: string;
  if (!runtimeRaw) {
    // 生产默认必须是 gVisor；开发/测试默认 runc（Linux 开发机未必装了 runsc）。
    runtime = appEnv === "production" ? "runsc" : "runc";
  } else if (runtimeRaw === "runc" || runtimeRaw === "runsc") {
    runtime = runtimeRaw;
  } else {
    add("YX_INSTANCE_RUNTIME 只能是 runc 或 runsc");
    runtime = appEnv === "production" ? "runsc" : "runc";
  }
  if (appEnv === "production" && runtime !== "runsc") {
    add("生产环境 YX_INSTANCE_RUNTIME 必须是 runsc（gVisor）；runc 只允许本机开发/测试");
  }

  // Path B（R3 §6.1）→ 工作包 2-2 变更：seccomp 不再经 spawner 传给 CLI。
  // 生产形态下 spawner 不挂 /etc/yx（除 agent-config），profile 由
  // docker-api-proxy sidecar 代持并在 /containers/create 强制注入——所以
  // 这里的默认是空串（关闭客户端侧 seccomp 路径）。只有直连 docker.sock 的
  // 本机开发场景才需要显式设置 YX_INSTANCE_SECCOMP_PROFILE。
  const seccompProfile = (env.YX_INSTANCE_SECCOMP_PROFILE ?? "").trim();

  const gatewayModeRaw = env.YX_GATEWAY_MODE?.trim().toLowerCase() ?? "mock";
  let gatewayMode: InstanceConfig["gatewayMode"];
  if (gatewayModeRaw === "mock" || gatewayModeRaw === "real") gatewayMode = gatewayModeRaw;
  else {
    add("YX_GATEWAY_MODE 只能是 mock 或 real");
    gatewayMode = "mock";
  }
  if (appEnv === "production" && gatewayMode === "mock") {
    add("生产环境 YX_GATEWAY_MODE 不能是 mock（必须调用 M2 网关签发虚拟密钥）");
  }

  const hostDomain = (env.YX_INSTANCE_DOMAIN?.trim() || "instances.localhost").toLowerCase();
  if (!/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/.test(hostDomain) || hostDomain.includes("..")) {
    add("YX_INSTANCE_DOMAIN 必须是合法的小写域名，例如 instances.example.com");
  }

  const publicPortRaw = env.YX_INSTANCE_PUBLIC_PORT?.trim();
  let publicPort: number | null = null;
  if (publicPortRaw) {
    const value = Number(publicPortRaw);
    if (!Number.isInteger(value) || value < 1 || value > 65_535) {
      add("YX_INSTANCE_PUBLIC_PORT 必须是 1–65535 之间的整数");
    } else {
      publicPort = value;
    }
  }

  const rawCookieDomain = env.YX_SESSION_COOKIE_DOMAIN?.trim();
  let sessionCookieDomain: string | null = null;
  if (rawCookieDomain) {
    const domain = rawCookieDomain.replace(/^\./, "").toLowerCase();
    if (!/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/.test(domain) || domain.includes("..")) {
      add("YX_SESSION_COOKIE_DOMAIN 必须是合法域名，例如 example.com（可带前导点）");
    } else {
      sessionCookieDomain = domain;
    }
  }

  const maxInstances = parseInteger(env, "YX_MAX_INSTANCES", 40, { add }, 1, 10_000);
  const prewarmSize = parseInteger(env, "YX_PREWARM_SIZE", 2, { add }, 0, 1_000);
  const prewarmHoldIds = env.YX_PREWARM_HOLD_IDS?.split(",") ?? [];
  if (prewarmHoldIds.some(id => !/^inst_[a-f0-9]{16}$/.test(id)) ||
      new Set(prewarmHoldIds).size !== prewarmHoldIds.length) {
    add("YX_PREWARM_HOLD_IDS 必须逐项列出不重复的预热实例 ID");
  }
  if (prewarmSize > maxInstances) {
    add("YX_PREWARM_SIZE 不能大于 YX_MAX_INSTANCES");
  }

  const instanceImage = env.YX_INSTANCE_IMAGE?.trim() || "yx-harness:m1";
  if (!instanceImage) add("YX_INSTANCE_IMAGE 不能为空");

  // 只接受 auth/service 生成的单个 users.id 与本机不可变镜像 ID。
  // 不接受用户名、列表、通配符、短哈希、可被重新打标的 tag 或 Docker CLI 参数。
  const canaryUserId = env.YX_INSTANCE_CANARY_USER_ID?.trim() ?? "";
  const canaryImageId = env.YX_INSTANCE_CANARY_IMAGE_ID?.trim() ?? "";
  let canary: InstanceConfig["canary"] = null;
  if (canaryUserId || canaryImageId) {
    if (!/^u_[A-Za-z0-9_-]{12}$/.test(canaryUserId)) {
      add("YX_INSTANCE_CANARY_USER_ID 必须是单个有效的内部用户 ID");
    } else if (!/^sha256:[0-9a-f]{64}$/.test(canaryImageId)) {
      add("YX_INSTANCE_CANARY_IMAGE_ID 必须是本机完整 Docker 镜像 ID（sha256: 加 64 位小写十六进制）");
    } else {
      canary = { userId: canaryUserId, imageId: canaryImageId };
    }
  }

  const pilotBase = env.YX_INSTANCE_CANARY_STUDY_API_BASE?.trim();
  const pilotSecret = env.YX_INSTANCE_CANARY_TENANT_SECRET?.trim();
  const bindings = env.YX_INSTANCE_CANARY_BINDINGS?.trim() || "[]";
  const proofKey = env.YX_INSTANCE_CANARY_BROWSER_PROOF_KEY?.trim();
  if (pilotBase || pilotSecret || proofKey || bindings !== "[]") {
    if (!canary || pilotBase !== "http://study-pilot:8896" ||
        pilotBase === env.YX_INSTANCE_STUDY_API_BASE?.trim().replace(/\/+$/, "") ||
        !pilotSecret || pilotSecret.length < 32 || pilotSecret === tenantTokenSecret ||
        PLACEHOLDER_SECRETS.has(pilotSecret.toLowerCase()) || /(change-me|replace-me|changeme)/i.test(pilotSecret)) {
      add("YX_INSTANCE_CANARY_STUDY_API_BASE 与独立 YX_INSTANCE_CANARY_TENANT_SECRET 必须和固定镜像一起配置");
    } else if (!proofKey || !/^[a-f0-9]{64,128}$/.test(proofKey) ||
        [sessionSecret, tenantTokenSecret, pilotSecret, env.YX_BROWSER_PROOF_KEY?.trim(),
          env.YX_PLATFORM_CONFIG_TOKEN?.trim(), env.YX_INSTANCE_WEB_PROXY_TOKEN?.trim(),
          env.YX_LEARNING_ADMIN_KEY?.trim(), env.YX_DECK_INTERNAL_SECRET?.trim()].includes(proofKey)) {
      add("YX_INSTANCE_CANARY_BROWSER_PROOF_KEY 必须使用独立的浏览器签名密钥");
    } else {
      try {
        const entries = JSON.parse(bindings);
        if (!Array.isArray(entries) || entries.length > 28 ||
            entries.some(b => !b || ![b.session,b.project,b.task,b.role].every(v => typeof v === "string" && v.trim()) ||
              Object.keys(b).length !== 6 || !/^[a-f0-9]{64}$/.test(b.task) ||
              !PILOT_ROLES.includes(b.role) ||
              !(b.expert === null || b.expert === b.role) || !Number.isSafeInteger(b.expires)) ||
            ["session","project","task"].some(k => new Set(entries.map(b => b[k])).size !== entries.length)) {
          throw Error();
        }
        canary = { ...canary, pilot: { browserProofKey: proofKey, studyApiBase: pilotBase, tenantTokenSecret: pilotSecret, bindings } };
      } catch {
        add("YX_INSTANCE_CANARY_BINDINGS 必须是独立任务绑定列表");
      }
    }
  }

  const instanceNetwork = env.YX_INSTANCE_NETWORK?.trim() ?? "";
  if (appEnv === "production" && !instanceNetwork) {
    add("生产环境必须设置 YX_INSTANCE_NETWORK（实例隔离网络，通常为 tenant-net）；空网络只允许本机调试");
  }

  // 实例归属（2026-12-21，PR #33 返修 P0）：同一 Docker daemon 上跑多个
  // compose 项目（生产 yx-cloud + 预发 yx-staging）时，启动对账只许清理本
  // owner 的受管容器。空串表示默认/legacy owner——升级前创建的实例容器没有
  // owner 标签，按默认 owner 处理，这样生产升级后现存实例不被误删。
  const instanceOwnerRaw = env.YX_INSTANCE_OWNER?.trim() ?? "";
  if (instanceOwnerRaw && !/^[a-z0-9][a-z0-9-]{0,62}$/.test(instanceOwnerRaw)) {
    add("YX_INSTANCE_OWNER 只能是小写字母/数字/连字符（如 yx-staging）");
  }
  const instanceOwner = instanceOwnerRaw || "yx-cloud";

  // ── 平台级模型/插件分发（2026-12-04）───────────────────────────
  const platformDir = env.YX_PLATFORM_DIR?.trim() || "/etc/yx/agent-config";
  if (!platformDir.startsWith("/")) {
    add("YX_PLATFORM_DIR 必须是绝对路径（Spawner 要在这里写 catalog 与密钥文件）");
  }
  const platformInternalBase = (
    env.YX_PLATFORM_INTERNAL_BASE_URL?.trim() || "http://172.32.40.2:8080"
  ).replace(/\/+$/, "");
  if (!/^https?:\/\//.test(platformInternalBase)) {
    add("YX_PLATFORM_INTERNAL_BASE_URL 必须是 http(s):// 开头的地址");
  }
  const platformToken = env.YX_PLATFORM_CONFIG_TOKEN?.trim() || "";
  if (appEnv === "production" && gatewayMode === "real" && !platformToken) {
    add("生产真实网关模式缺少 YX_PLATFORM_CONFIG_TOKEN（实例拉取模型/插件目录需要）");
  }

  const platform: PlatformConfig = {
    dir: platformDir,
    internalBaseUrl: platformInternalBase,
    token: platformToken,
  };

  // ── 内网 web 代理（2026-12-05）──────────────────────────────────
  // 默认复用平台统一令牌；代理与 Spawner 从同一个 .env 变量取值。
  const webProxyBaseUrl = (
    env.YX_INSTANCE_WEB_PROXY_BASE?.trim() || "http://172.32.40.12:8099/v1/tools"
  ).replace(/\/+$/, "");
  if (!/^https?:\/\//.test(webProxyBaseUrl)) {
    add("YX_INSTANCE_WEB_PROXY_BASE 必须是 http(s):// 开头的地址");
  }
  const deskPilot = readPilot(env, canary, platformToken);
  const hasDeskInput = ["TENANT", "INSTANCE", "TOKEN", "SHA256"].some(k => env["YX_DESK_PILOT_" + k]) ||
    ["WORKER_TOKEN", "BILLING_TOKEN", "REVIEW_TOKEN", "REVIEW_URL", "ROTATING", "GATEWAY_KEY_HASH"]
      .some(k => env["YX_DESK_" + k]);
  const deskCredentials = [deskPilot?.token, deskPilot?.paid?.worker, deskPilot?.paid?.billing, deskPilot?.paid?.review];
  const protectedKeys = [sessionSecret, tenantTokenSecret, env.YX_BROWSER_PROOF_KEY?.trim(),
    env.YX_INSTANCE_WEB_PROXY_TOKEN?.trim(), env.YX_STUDENT_A5_BROWSER_PROOF_KEY?.trim(),
    env.YX_BUDGET_TOKEN?.trim(), env.YX_DECK_INTERNAL_SECRET?.trim(), env.YX_LEARNING_ADMIN_KEY?.trim()];
  if (hasDeskInput && (!deskPilot || canary?.pilot || deskCredentials.some(k => k && protectedKeys.includes(k)))) {
    add("YX_DESK_PILOT 需要完整独立的单实例绑定，不能与专家试点同时启用");
  }
  const webProxyToken = env.YX_INSTANCE_WEB_PROXY_TOKEN?.trim() || platformToken;

  // 旧工作台保持原目录与插件版本，但只接收独立的只读凭据。未切换的环境沿用原配置。
  const reader = env.YX_INSTANCE_CATALOG_TOKEN?.trim();
  if ((env.YX_DESK_PILOT_VERSION !== undefined || (reader && deskPilot)) &&
      (!deskPilot || !reader || env.YX_DESK_PILOT_VERSION !== deskPilot.version)) {
    add("YX_DESK_PILOT_VERSION 必须与调度器支持的设计台试点版本一致，且保留原绑定和独立目录凭据");
  }
  if (env.YX_INSTANCE_CATALOG_TOKEN !== undefined) {
    const browserKey = env.YX_BROWSER_PROOF_KEY?.trim();
    const keys = [reader, webProxyToken, platformToken, sessionSecret, tenantTokenSecret, browserKey];
    const scoped = [...deskCredentials, env.YX_INSTANCE_PRODUCTION_CATALOG_TOKEN?.trim(),
      env.YX_INSTANCE_CANARY_BROWSER_PROOF_KEY?.trim(), pilotSecret, env.YX_STUDENT_A5_BROWSER_PROOF_KEY?.trim(),
      env.YX_BUDGET_TOKEN?.trim(), env.YX_DECK_INTERNAL_SECRET?.trim(), env.YX_LEARNING_ADMIN_KEY?.trim()];
    const credentials = [...keys, ...scoped.filter(Boolean)];
    if (keys.some(k => !k) || new Set(credentials).size !== credentials.length ||
        !/^[a-f0-9]{64}$/.test(reader ?? "") || !/^[a-f0-9]{64}$/.test(webProxyToken) ||
        !/^[a-f0-9]{64,128}$/.test(browserKey ?? "")) {
      add("YX_INSTANCE_CATALOG_TOKEN 需要独立的目录、平台、联网、租户、浏览器与会话凭据");
    }
  }

  const imageId = env.YX_INSTANCE_PRODUCTION_IMAGE_ID?.trim();
  const productionCanaryImage = env.YX_INSTANCE_PRODUCTION_CANARY_IMAGE_ID?.trim();
  const catalogToken = env.YX_INSTANCE_PRODUCTION_CATALOG_TOKEN?.trim();
  const pins = env.YX_INSTANCE_PRODUCTION_PLUGINS?.trim();
  const studyApiBase = (env.YX_INSTANCE_STUDY_API_BASE?.trim() || "http://study-backend:8896").replace(/\/+$/, "");
  let production: ProductionProfile | undefined;
  if (imageId || catalogToken || pins || productionCanaryImage) {
    const proof = env.YX_BROWSER_PROOF_KEY?.trim();
    const plugins = readPins(pins ?? "");
    const base = URL.canParse(studyApiBase) && new URL(studyApiBase);
    const secrets = [catalogToken, proof, platformToken, tenantTokenSecret, sessionSecret, webProxyToken];
    if (!imageId || !/^sha256:[a-f0-9]{64}$/.test(imageId) ||
        (productionCanaryImage && (imageId !== instanceImage || productionCanaryImage === imageId || productionCanaryImage !== canary?.imageId)) ||
        (imageId !== instanceImage && imageId !== canary?.imageId) || deskPilot || canary?.pilot ||
        !base || !["http:", "https:"].includes(base.protocol) || base.origin !== studyApiBase ||
        base.hostname.replace(/\.$/, "") === "study-pilot" || !plugins || !platformToken ||
        !catalogToken || !/^[a-f0-9]{64}$/.test(catalogToken) || !proof || !/^[a-f0-9]{64,128}$/.test(proof) ||
        !/^[a-f0-9]{64}$/.test(webProxyToken) || secrets.length !== new Set(secrets).size ||
        plugins.some(p => secrets.includes(p.sha256))) {
      add("YX_INSTANCE_PRODUCTION 需要固定镜像、独立凭据、正式项目服务及已核对的插件清单，不能混用试点配置");
    } else production = { imageId, catalogToken, plugins, ...(productionCanaryImage && { canaryImageId: productionCanaryImage }) };
  }

  const instances: InstanceConfig = {
    production,
    image: instanceImage,
    canary,
    deskPilot,
    network: instanceNetwork,
    owner: instanceOwner,
    runtime,
    seccompProfile,
    endpointMode,
    publishHost: env.YX_INSTANCE_PUBLISH_HOST?.trim() || "127.0.0.1",
    memoryMb: parseInteger(env, "YX_INSTANCE_MEMORY_MB", 768, { add }, 128, 65_536),
    pidsLimit: parseInteger(env, "YX_INSTANCE_PIDS_LIMIT", 256, { add }, 16, 65_536),
    startTimeoutMs: parseInteger(env, "YX_INSTANCE_START_TIMEOUT_MS", 15_000, { add }, 1_000, 300_000),
    healthPollMs: parseInteger(env, "YX_INSTANCE_HEALTH_POLL_MS", 250, { add }, 50, 10_000),
    stopGraceSeconds: parseInteger(env, "YX_INSTANCE_STOP_GRACE_SECONDS", 10, { add }, 1, 120),
    idleStopMs: parseInteger(env, "YX_IDLE_STOP_SECONDS", 1_800, { add }, 1, 86_400) * 1000,
    maxInstances,
    prewarmSize,
    prewarmHoldIds,
    queueWaitMs: parseInteger(env, "YX_INSTANCE_QUEUE_WAIT_SECONDS", 30, { add }, 1, 600) * 1000,
    queueCapacity: parseInteger(env, "YX_INSTANCE_QUEUE_CAPACITY", 100, { add }, 1, 10_000),
    hostDomain,
    publicPort,
    gatewayMode,
    gatewayBaseUrl: (env.YX_INSTANCE_GATEWAY_BASE_URL?.trim() || "http://gateway:4000").replace(/\/+$/, ""),
    imageGatewayBaseUrl: (env.YX_INSTANCE_IMAGE_GATEWAY_BASE_URL?.trim() || "http://gateway:4000/v1").replace(/\/+$/, ""),
    studioBackground: env.YX_STUDIO_BACKGROUND === "on" && Boolean(platformToken),
    studioBackgroundConcurrency: parseInteger(env, "YX_STUDIO_BACKGROUND_CONCURRENCY", 1, { add }, 1, 3),
    studyApiBase,
    deckApiBase: (env.YX_DECK_API_BASE?.trim() || "http://172.32.40.2:8080/internal/photo-deck").replace(/\/+$/, ""),
    studyTenantHeader: env.YX_STUDY_TENANT_HEADER?.trim() || "authorization",
    tenantTokenSecret,
    tenantTokenTtlSeconds: parseInteger(env, "YX_TENANT_TOKEN_TTL_SECONDS", 86_400, { add }, 300, 2_592_000),
    tenantTokenIssuer: env.YX_TENANT_TOKEN_ISSUER?.trim() || "yanxue-spawner",
    tenantTokenAudience: env.YX_TENANT_TOKEN_AUDIENCE?.trim() || "yanxue-study-backend",
    platformConfigUrl: platformToken
      ? `${platform.internalBaseUrl}/internal/instance-config`
      : "",
    platformConfigToken: reader || platformToken,
    webProxyBaseUrl,
    webProxyToken,
    handbookRenderBase: (env.YX_HANDBOOK_RENDER_BASE?.trim() ?? "").replace(/\/+$/, ""),
    handbookAdminToken: env.YX_HANDBOOK_ADMIN_TOKEN?.trim() ?? "",
  };
  if (instances.handbookRenderBase && !/^https?:\/\//.test(instances.handbookRenderBase)) {
    add("YX_HANDBOOK_RENDER_BASE 必须是 http(s):// 开头的地址");
  }

  // 用量数据源都是可选的：mock 网关模式下没有意义，生产在 compose 里注入。
  // 生产+真实网关模式下必须齐全，否则后台面板永远不可用——启动期暴露，
  // 不要等到管理员发现面板空白才来查。
  const redisUrl = env.YX_REDIS_URL?.trim() ?? "";
  const litellmDatabaseUrl = env.YX_LITELLM_DATABASE_URL?.trim() ?? "";
  const litellmUiUrl = env.YX_LITELLM_UI_URL?.trim() ?? "";
  if (litellmUiUrl && !/^https?:\/\//.test(litellmUiUrl)) {
    add("YX_LITELLM_UI_URL 必须是 http(s):// 开头的完整地址（留空表示不展示入口）");
  }
  if (appEnv === "production" && gatewayMode === "real") {
    if (!redisUrl) add("生产真实网关模式缺少 YX_REDIS_URL（生图用量统计需要）");
    if (!litellmDatabaseUrl) {
      add("生产真实网关模式缺少 YX_LITELLM_DATABASE_URL（文本用量统计需要）");
    } else {
      parseDatabaseUrl(litellmDatabaseUrl, { add }, "YX_LITELLM_DATABASE_URL");
    }
  }

  const usage: UsageConfig = {
    redisUrl,
    redisPrefix: env.YX_IMAGE_QUOTA_PREFIX?.trim() || "yx:imgq",
    litellmDatabaseUrl,
    litellmUiUrl,
  };

  // 薄积分层：默认在「有 LiteLLM 用量库」的环境启用；本机 mock 模式不启用，
  // 避免把示例数字写进真实账本。显式 YX_CREDITS_ENABLED 可覆盖。
  const creditsEnabled = parseBoolean(
    env,
    "YX_CREDITS_ENABLED",
    Boolean(litellmDatabaseUrl),
    { add },
  );
  const imageModels = (env.YX_IMAGE_MODEL_IDS ??
    "gpt-image-2.6-flare,gpt-image-2.6-sunburst")
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
  const credits: CreditsConfig = {
    enabled: creditsEnabled,
    cnyPerCredit: parseDecimal(env, "YX_CREDIT_CNY_PER_CREDIT", 0.1, { add }, 0.0001, 10_000),
    textMarkup: parseDecimal(env, "YX_CREDIT_TEXT_MARKUP", 1.2, { add }, 1, 100),
    dailyFreeCredits: parseDecimal(env, "YX_CREDIT_DAILY_FREE_CREDITS", 50, { add }, 0, 1_000_000),
    usdPerCny: parseDecimal(env, "YX_USD_PER_CNY", 0.139, { add }, 0.0001, 1),
    litellmAdminUrl: (env.YX_LITELLM_ADMIN_URL?.trim() || "http://litellm:4000").replace(/\/+$/, ""),
    litellmContainer: env.YX_LITELLM_CONTAINER?.trim() ?? "",
    dockerProxyUrl: (env.YX_DOCKER_PROXY_URL?.trim() ?? "").replace(/\/+$/, ""),
    litellmConfigPath: env.YX_LITELLM_CONFIG_PATH?.trim() ?? "",
    imageStreamKey: env.YX_CREDITS_IMAGE_STREAM?.trim() || "yx:credits:image",
    syncIntervalMs: parseInteger(env, "YX_CREDITS_SYNC_INTERVAL_MS", 60_000, { add }, 5_000, 3_600_000),
    imageModels,
  };
  if (credits.enabled) {
    if (!redisUrl) add("积分记账需要 YX_REDIS_URL（生图事件与配额对账）");
    if (!litellmDatabaseUrl) add("积分记账需要 YX_LITELLM_DATABASE_URL（文本 spend 读取）");
    if (credits.litellmContainer && !credits.litellmConfigPath) {
      add("配置了 YX_LITELLM_CONTAINER 但没有 YX_LITELLM_CONFIG_PATH（无处双写成本配置）");
    }
  }
  if (credits.dockerProxyUrl && !/^http:\/\/[a-zA-Z0-9.-]+:\d{2,5}$/.test(credits.dockerProxyUrl)) {
    add("YX_DOCKER_PROXY_URL 必须是 http://host:port 形态（内网明文通道，不允许 https/路径）");
  }
  // 生产形态下 Docker 通道必须经代理（工作包 2-2）：spawner 不再挂真实
  // docker.sock，CLI 经 DOCKER_HOST、LiteLLM 重启经 YX_DOCKER_PROXY_URL 走代理。
  // 缺配意味着会回落到不存在的 /var/run/docker.sock——启动期就报出来，不允许半可用。
  if (appEnv === "production" && !credits.dockerProxyUrl) {
    add("生产环境缺少 YX_DOCKER_PROXY_URL（docker-api-proxy sidecar 地址，工作包 2-2 降权后的唯一 Docker 通道）");
  }

  if (appEnv === "production" && reader &&
      (env.DOCKER_CONTEXT?.trim() || env.DOCKER_HOST !== credits.dockerProxyUrl.replace(/^http:/, "tcp:") ||
       !/^sha256:[a-f0-9]{64}$/.test(instanceImage))) {
    add("独立目录切换需要固定工作台镜像 ID，DOCKER_HOST 必须与受限代理一致且不得被 DOCKER_CONTEXT 覆盖");
  }

  const providerRaw = env.YX_RADAR_PROVIDER?.trim() || "none";
  if (providerRaw !== "none" && providerRaw !== "fixture") add("YX_RADAR_PROVIDER 只支持 none / fixture（真实数据源接入后再扩展）");
  if (providerRaw === "fixture" && appEnv === "production") add("生产环境禁止 YX_RADAR_PROVIDER=fixture（演示数据不能冒充真实公告）");
  const radar: RadarConfig = {
    enabled: parseBoolean(env, "YX_RADAR_ENABLED", DEFAULT_RADAR_CONFIG.enabled, { add }),
    providerKind: providerRaw === "fixture" ? "fixture" : "none",
    tickMs: parseInteger(env, "YX_RADAR_TICK_MS", DEFAULT_RADAR_CONFIG.tickMs, { add }, 1_000, 3_600_000),
    leaseMs: parseInteger(env, "YX_RADAR_LEASE_MS", DEFAULT_RADAR_CONFIG.leaseMs, { add }, 10_000, 3_600_000),
    maxRulesPerUser: parseInteger(env, "YX_RADAR_MAX_RULES_PER_USER", DEFAULT_RADAR_CONFIG.maxRulesPerUser, { add }, 1, 100),
    minIntervalHours: parseInteger(env, "YX_RADAR_MIN_INTERVAL_HOURS", DEFAULT_RADAR_CONFIG.minIntervalHours, { add }, 1, 168),
    manualRunsPerDay: parseInteger(env, "YX_RADAR_MANUAL_RUNS_PER_DAY", DEFAULT_RADAR_CONFIG.manualRunsPerDay, { add }, 0, 1000),
    contactDailyLimit: parseInteger(env, "YX_RADAR_CONTACT_DAILY_LIMIT", DEFAULT_RADAR_CONFIG.contactDailyLimit, { add }, 0, 100000),
    platformDailyCallLimit: parseInteger(env, "YX_RADAR_DAILY_CALL_LIMIT", DEFAULT_RADAR_CONFIG.platformDailyCallLimit, { add }, 0, 10_000_000),
    platformDailyCoinLimit: parseInteger(env, "YX_RADAR_DAILY_COIN_LIMIT", DEFAULT_RADAR_CONFIG.platformDailyCoinLimit, { add }, 0, 1_000_000_000),
    maxPagesPerRun: parseInteger(env, "YX_RADAR_MAX_PAGES_PER_RUN", DEFAULT_RADAR_CONFIG.maxPagesPerRun, { add }, 1, 100),
    overlapMinutes: parseInteger(env, "YX_RADAR_OVERLAP_MINUTES", DEFAULT_RADAR_CONFIG.overlapMinutes, { add }, 0, 1440),
    initialLookbackDays: parseInteger(env, "YX_RADAR_LOOKBACK_DAYS", DEFAULT_RADAR_CONFIG.initialLookbackDays, { add }, 1, 90),
    minFetchGapMinutes: parseInteger(env, "YX_RADAR_MIN_FETCH_GAP_MINUTES", DEFAULT_RADAR_CONFIG.minFetchGapMinutes, { add }, 0, 1440),
    maxRetries: parseInteger(env, "YX_RADAR_MAX_RETRIES", DEFAULT_RADAR_CONFIG.maxRetries, { add }, 0, 5),
  };

  const learningKey = env.YX_LEARNING_ADMIN_KEY?.trim();
  const learningBase = env.YX_LEARNING_ADMIN_BASE_URL?.trim() || instances.studyApiBase;
  if (learningKey) {
    if (!/^[!-~]{32,}$/.test(learningKey) ||
        [sessionSecret, tenantTokenSecret, platformToken, env.YX_BROWSER_PROOF_KEY?.trim(),
          instances.handbookAdminToken, instances.webProxyToken, env.YX_DECK_INTERNAL_SECRET?.trim()].includes(learningKey)) {
      add("YX_LEARNING_ADMIN_KEY 需要独立生成，至少 32 位可打印的非空格 ASCII 字符");
    }
    const base = URL.parse(learningBase);
    if (!base || !["https:", "http:"].includes(base.protocol) || base.username || base.password || base.search || base.hash) {
      add("请为 YX_LEARNING_ADMIN_BASE_URL 配置研学后端的 HTTP(S) 内网地址");
    }
  }
  if (issues.length > 0) throw new ConfigError(issues);

  return {
    env: appEnv,
    port,
    learningAdmin: learningKey ? { baseUrl: learningBase, key: learningKey } : null,
    databaseUrl,
    inspirationMirrorDir: env.INSPIRATION_MIRROR_DIR?.trim() || null,
    photoDeckUpstream: env.YX_PHOTO_DECK_UPSTREAM?.trim() || null,
    photoDeckInternalSecret: env.YX_DECK_INTERNAL_SECRET?.trim() || null,
    usage,
    platform,
    credits,
    radar,
    publicBaseUrl,
    sessionSecret,
    sessionTtlSeconds: sessionTtlHours * 3600,
    cookieName: env.YX_SESSION_COOKIE_NAME?.trim() || "yx_session",
    cookieSecure,
    cookieSameSite,
    sessionCookieDomain,
    trustProxy,
    passwordMinLength,
    loginRateLimit,
    registrationRateLimit,
    bodyLimitBytes,
    instances,
  };
}

/** 供 index.ts 启动日志使用：只输出非敏感字段。 */
export function describeConfig(config: SpawnerConfig): string {
  return [
    `env=${config.env}`,
    `port=${config.port}`,
    `publicBaseUrl=${config.publicBaseUrl}`,
    `cookieSecure=${config.cookieSecure}`,
    `trustProxy=${config.trustProxy}`,
    `instances=${config.instances.maxInstances}/prewarm=${config.instances.prewarmSize}`,
    `instanceCanary=${config.instances.canary ? "on" : "off"}`,
    `runtime=${config.instances.runtime}`,
    `endpoint=${config.instances.endpointMode}`,
    `instancePort=${config.instances.publicPort ?? "(default)"}`,
    `cookieDomain=${config.sessionCookieDomain ?? "(host-only)"}`,
    `gateway=${config.instances.gatewayMode}`,
    `credits=${config.credits.enabled ? "on" : "off"}`,
    `radar=${config.radar.enabled ? config.radar.providerKind : "off"}`,
  ].join(" ");
}
