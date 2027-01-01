/**
 * Configuration resolution. Precedence: environment variables > server/config.local.json > defaults.
 * Keys are never echoed back through any API surface.
 *
 * P3 change: image-provider / queue / upscale / Chrome configuration was removed
 * with the generation pipeline. What remains configures the data backend only.
 */
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const serverRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
export const SERVER_ROOT = serverRoot;
export const DATA_DIR = process.env.YX_DATA_DIR || join(serverRoot, 'data');
export const FILES_DIR = join(DATA_DIR, 'files');
/**
 * 平台级模板参考图目录（只读共享层，见 docs/deploy/platform-templates.md）。
 *
 * - 本机/测试：默认取仓库根 `template-refs/`（serverRoot 是 backend/study）。
 * - 云上后端容器：由 compose 把仓库根 template-refs/ 只读挂到 /opt/template-refs。
 * 目录里的 44 张图属于平台内容，不属于任何租户；实例通过内网研学后端读取。
 */
export const TEMPLATE_REFS_DIR =
  process.env.YX_TEMPLATE_REFS_DIR || join(serverRoot, '..', '..', 'template-refs');
export const MIGRATIONS_DIR = join(serverRoot, 'migrations');

export interface LocalConfig {
  port?: number;
  host?: string;
  corsOrigin?: string | boolean;
  databaseUrl?: string;
  auth?: {
    required?: boolean;
    devMode?: boolean;
    sessionDays?: number;
  };
  sms?: {
    provider?: 'log' | 'tencent';
    tencent?: { secretId?: string; secretKey?: string; appId?: string; sign?: string; templateId?: string };
  };
  cos?: {
    secretId?: string;
    secretKey?: string;
    bucket?: string;
    region?: string;
    /** Optional key prefix inside the bucket, e.g. 'yanxue/'. */
    prefix?: string;
  };
  /** Text LLM for plan parsing / material suggestion (OpenAI-compatible chat). */
  enhance?: {
    apiKey?: string;
    baseUrl?: string;
    model?: string;
  };
  /**
   * 图像工作台画面构思用的文字模型（画面方案、项目视觉规范）。
   * 不配置时复用 enhance——第一版就是网关里的 MiniMax；配了可以单独换模型做对比。
   */
  studio?: {
    apiKey?: string;
    baseUrl?: string;
    model?: string;
  };
  wechat?: {
    appid?: string;
    secret?: string;
    /** Dev mode: code 'dev-<openid>' skips the real jscode2session exchange. */
    devMode?: boolean;
  };
  /** 研学标书域：上传解析与十八项招标解析（默认 Mock 模型）。 */
  bid?: {
    maxFileBytes?: number;
    parseTimeoutMs?: number;
    maxMarkdownChars?: number;
    analysisChunkChars?: number;
    laneConcurrency?: number;
  };
  /** 多租户凭据（契约 3 §9）；默认 off，保持单机版旧行为。 */
  tenantAuth?: {
    mode?: 'off' | 'optional' | 'required';
    secret?: string;
    previousSecret?: string;
    keyId?: string;
    previousKeyId?: string;
    issuer?: string;
    audience?: string;
    clockSkewSeconds?: number;
    rateLimitRpm?: number;
  };
}

function readLocalConfig(): LocalConfig {
  const path = join(serverRoot, 'config.local.json');
  if (!existsSync(path)) return {};
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as LocalConfig;
  } catch (err) {
    throw new Error(`config.local.json is not valid JSON: ${(err as Error).message}`);
  }
}

const local = readLocalConfig();

function bool(v: string | undefined): boolean {
  return v === 'true' || v === '1' || v === 'yes';
}

function tenantModeOf(value: string | undefined): 'off' | 'optional' | 'required' {
  const normalized = (value ?? '').trim().toLowerCase();
  if (normalized === 'optional' || normalized === 'required' || normalized === 'off') return normalized;
  if (normalized) {
    throw new Error(`TENANT_AUTH_MODE 只能是 off / optional / required（当前 ${value}）`);
  }
  return 'off';
}

function intOf(value: string | number | undefined, fallback: number): number {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? Math.trunc(n) : fallback;
}

const tenantMode = tenantModeOf(process.env.TENANT_AUTH_MODE ?? local.tenantAuth?.mode);
const tenantSecret = process.env.TENANT_TOKEN_SECRET ?? local.tenantAuth?.secret ?? null;
const tenantPreviousSecret =
  process.env.TENANT_TOKEN_SECRET_PREVIOUS ?? local.tenantAuth?.previousSecret ?? null;

if (tenantMode === 'required') {
  if (!tenantSecret) {
    // Fail fast: a deployment that requires tenant auth must never boot open.
    throw new Error('TENANT_AUTH_MODE=required 但未配置 TENANT_TOKEN_SECRET');
  }
  if (tenantSecret.length < 32) {
    throw new Error('TENANT_TOKEN_SECRET 至少需要 32 个字符（HS256 密钥）');
  }
}

export const config = {
  port: Number(process.env.PORT || local.port || 8790),
  /** Bind host — 127.0.0.1 locally, 0.0.0.0 behind nginx on the cloud. */
  host: process.env.HOST || local.host || '127.0.0.1',
  /** CORS: off by default (vite proxy pattern). Set to an origin string or 'true' for '*'. */
  corsOrigin: (process.env.CORS_ORIGIN ?? local.corsOrigin ?? false) as string | boolean,
  /** PostgreSQL connection string. Absent -> JSONL stores + in-memory auth. */
  databaseUrl: process.env.DATABASE_URL || local.databaseUrl || null,
  auth: {
    /** When true, project/plan endpoints require a Bearer session token. */
    required: process.env.AUTH_REQUIRED !== undefined ? bool(process.env.AUTH_REQUIRED) : (local.auth?.required ?? false),
    /** Dev mode: send-code returns the code in the response (devCode) so the flow is testable without SMS. */
    devMode: process.env.AUTH_DEV_MODE !== undefined ? bool(process.env.AUTH_DEV_MODE) : (local.auth?.devMode ?? false),
    sessionDays: Number(process.env.AUTH_SESSION_DAYS || local.auth?.sessionDays || 30),
  },
  sms: {
    provider: (process.env.SMS_PROVIDER || local.sms?.provider || 'log') as 'log' | 'tencent',
    tencent: {
      secretId: process.env.TENCENT_SMS_SECRET_ID || local.sms?.tencent?.secretId || null,
      secretKey: process.env.TENCENT_SMS_SECRET_KEY || local.sms?.tencent?.secretKey || null,
      appId: process.env.TENCENT_SMS_APP_ID || local.sms?.tencent?.appId || null,
      sign: process.env.TENCENT_SMS_SIGN || local.sms?.tencent?.sign || null,
      templateId: process.env.TENCENT_SMS_TEMPLATE_ID || local.sms?.tencent?.templateId || null,
    },
  },
  cos: {
    secretId: process.env.COS_SECRET_ID || local.cos?.secretId || null,
    secretKey: process.env.COS_SECRET_KEY || local.cos?.secretKey || null,
    bucket: process.env.COS_BUCKET || local.cos?.bucket || null,
    region: process.env.COS_REGION || local.cos?.region || null,
    prefix: process.env.COS_PREFIX || local.cos?.prefix || '',
  },
  enhance: {
    apiKey: process.env.ENHANCE_API_KEY || local.enhance?.apiKey || null,
    baseUrl: process.env.ENHANCE_BASE_URL || local.enhance?.baseUrl || 'https://api.openai.com/v1',
    model: process.env.ENHANCE_MODEL || local.enhance?.model || 'gpt-4o-mini',
  },
  studio: {
    apiKey: process.env.STUDIO_LLM_API_KEY || local.studio?.apiKey || null,
    baseUrl: process.env.STUDIO_LLM_BASE_URL || local.studio?.baseUrl || process.env.ENHANCE_BASE_URL || local.enhance?.baseUrl || 'https://api.openai.com/v1',
    model: process.env.STUDIO_LLM_MODEL || local.studio?.model || process.env.ENHANCE_MODEL || local.enhance?.model || 'gpt-4o-mini',
  },
  bid: {
    maxFileBytes: Math.max(1, Number(process.env.BID_MAX_FILE_BYTES || local.bid?.maxFileBytes || 33_554_432)),
    parseTimeoutMs: Math.max(1, Number(process.env.BID_PARSE_TIMEOUT_MS || local.bid?.parseTimeoutMs || 20_000)),
    maxMarkdownChars: Math.max(1, Number(process.env.BID_MAX_MARKDOWN_CHARS || local.bid?.maxMarkdownChars || 2_000_000)),
    analysisChunkChars: Math.max(1, Number(process.env.BID_ANALYSIS_CHUNK_CHARS || local.bid?.analysisChunkChars || 24_000)),
    laneConcurrency: Math.max(1, Number(process.env.BID_LANE_CONCURRENCY || local.bid?.laneConcurrency || 1)),
    /** Only process environment can enable live calls; config files cannot turn on paid external requests. */
    llmMode: (process.env.BID_LLM_MODE ?? '').trim().toLowerCase() === 'live' ? ('live' as const) : ('mock' as const),
  },
  wechat: {
    /** WeChat mini-program credentials. Absent → /api/auth/wechat-login answers 503. */
    appid: process.env.WECHAT_APPID || local.wechat?.appid || null,
    secret: process.env.WECHAT_SECRET || local.wechat?.secret || null,
    /** Dev mode: {code: 'dev-<openid>'} skips the real exchange. Never enable in production. */
    devMode: process.env.WECHAT_DEV_MODE !== undefined ? bool(process.env.WECHAT_DEV_MODE) : (local.wechat?.devMode ?? false),
  },
  /**
   * 租户鉴权（契约 3 §9）。
   *   off      — 单机版/本地开发；完全不校验租户 JWT，旧行为不变。
   *   optional — 兼容期：带 JWT 就按租户隔离，不带就回落 legacy 会话/公开行为。
   *   required — 部署模式：除 health/materials/认证/公开文件外全部要求有效 JWT。
   */
  tenantAuth: {
    mode: tenantMode,
    secret: tenantSecret,
    previousSecret: tenantPreviousSecret,
    keyId: process.env.TENANT_TOKEN_KEY_ID || local.tenantAuth?.keyId || null,
    previousKeyId: process.env.TENANT_TOKEN_PREVIOUS_KEY_ID || local.tenantAuth?.previousKeyId || null,
    issuer: process.env.TENANT_TOKEN_ISSUER || local.tenantAuth?.issuer || 'yanxue-spawner',
    audience: process.env.TENANT_TOKEN_AUDIENCE || local.tenantAuth?.audience || 'yanxue-study-backend',
    clockSkewSeconds: intOf(
      process.env.TENANT_TOKEN_CLOCK_SKEW_SECONDS ?? local.tenantAuth?.clockSkewSeconds,
      60,
    ),
    /** 每租户每分钟请求上限（仅 LLM 端点）；0 = 关闭。 */
    rateLimitRpm: intOf(process.env.TENANT_RATE_LIMIT_RPM ?? local.tenantAuth?.rateLimitRpm, 60),
  },
} as const;

export function cosConfigured(): boolean {
  return !!(config.cos.secretId && config.cos.secretKey && config.cos.bucket && config.cos.region);
}
