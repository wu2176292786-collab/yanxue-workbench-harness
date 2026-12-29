import type {} from './request-identity.ts';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { HttpError } from './errors.ts';

const used = new Map<string, number>();
const actors = new WeakMap<FastifyRequest, 'agent' | 'user'>();
const digests = new WeakMap<FastifyRequest, string>();

/**
 * 内容解析器在解析前调用：按原始字节记下请求体 digest。
 * 工作台证明（x-yx-browser-proof）和 A5 插画证明（x-yx-a5-browser-proof）都绑定
 * 原始请求体——Spawner 签发时对原始字节做 digest，后端验证必须用同一份字节，
 * 不能用 JSON.stringify 重新序列化（pretty JSON 和紧凑 JSON 语义相同但字节不同）。
 */
export function rememberBody(req: FastifyRequest, body: string | Buffer) {
  if (req.headers['x-yx-browser-proof'] || req.headers['x-yx-a5-browser-proof']) {
    digests.set(req, createHash('sha256').update(body).digest('hex'));
  }
}

/** 这个请求在解析时记下的原始字节 digest；没有证明头或没经过自定义解析器时为 undefined。 */
export function rawBodyDigest(req: FastifyRequest): string | undefined {
  return digests.get(req);
}

function verify(req: FastifyRequest, method: string, path: string, type: string, digest: string) {
  const key = process.env.YX_BROWSER_PROOF_KEY?.trim() ?? '';
  const token = req.headers['x-yx-browser-proof'];
  if (!req.tenant?.inst || !req.tenant.sub || !/^[a-f0-9]{64,128}$/.test(key) ||
      typeof token !== 'string' || !/^\d{10}\.[a-f0-9]{32}\.[a-f0-9]{64}$/.test(token)) return false;
  const [stamp, nonce, mac] = token.split('.');
  const now = Math.floor(Date.now() / 1000);
  if (!nonce || !mac || Math.abs(now - Number(stamp)) > 75 || used.has(nonce)) return false;
  const expected = createHmac('sha256', key).update(JSON.stringify([
    'study-browser-v1', req.tenant.sub, req.tenant.inst, method, path, type, stamp, nonce, digest,
  ])).digest();
  if (!timingSafeEqual(expected, Buffer.from(mac, 'hex'))) return false;
  for (const [id, until] of used) {
    if (until >= now) break;
    used.delete(id);
  }
  if (used.size >= 100000) return false;
  used.set(nonce, now + 150);
  return true;
}

export function localBrowserMode() {
  return process.env.YX_LOCAL_TRUST_BROWSER === '1' &&
    (process.env.NODE_ENV === 'test' || (process.env.NODE_ENV === 'development' && process.env.TENANT_AUTH_MODE === 'off'));
}

export function actorOf(req: FastifyRequest): 'agent' | 'user' {
  if (req.headers['x-yx-actor'] === 'agent') return 'agent';
  const cached = actors.get(req);
  if (cached) return cached;
  const digest = digests.get(req) ?? createHash('sha256').update('').digest('hex');
  const valid = (req.body === undefined || digests.has(req)) &&
    verify(req, req.method, req.url, req.headers['content-type'] ?? '', digest);
  const actor = valid || localBrowserMode() ? 'user' : 'agent';
  actors.set(req, actor);
  return actor;
}

// Deck handlers run inside the instance. Only a digest crosses this boundary.
// Consume the nonce here. Never return a proof or accept a client-selected tenant.
export function registerDeckProof(app: FastifyInstance) {
  app.post('/api/browser-proof/deck', async req => {
    const { path, type, digest } = (req.body ?? {}) as Record<string, unknown>;
    if (typeof path !== 'string' || !path.startsWith('/study-deck/api/') ||
        typeof type !== 'string' || typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest) ||
        !verify(req, 'POST', path, type, digest)) throw new HttpError(403, 'user_only', '请在展播页面操作');
    return { verified: true };
  });
}
