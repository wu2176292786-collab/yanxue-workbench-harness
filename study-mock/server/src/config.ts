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
  wechat?: {
    appid?: string;
    secret?: string;
    /** Dev mode: code 'dev-<openid>' skips the real jscode2session exchange. */
    devMode?: boolean;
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
  wechat: {
    /** WeChat mini-program credentials. Absent → /api/auth/wechat-login answers 503. */
    appid: process.env.WECHAT_APPID || local.wechat?.appid || null,
    secret: process.env.WECHAT_SECRET || local.wechat?.secret || null,
    /** Dev mode: {code: 'dev-<openid>'} skips the real exchange. Never enable in production. */
    devMode: process.env.WECHAT_DEV_MODE !== undefined ? bool(process.env.WECHAT_DEV_MODE) : (local.wechat?.devMode ?? false),
  },
} as const;

export function cosConfigured(): boolean {
  return !!(config.cos.secretId && config.cos.secretKey && config.cos.bucket && config.cos.region);
}
