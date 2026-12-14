import { createHash, createHmac, randomBytes } from 'node:crypto';

export const browserHeader = 'x-yx-browser-proof';

export function proofPath(url = '') {
  if (/^\/study\/api\/(context|projects\/[^/?]+\/planning)(?:[/?]|$)/.test(url)) return url.slice(6);
  return url.startsWith('/study-deck/api/') ? url : null;
}

// Only called after session, owner, tenant and same-origin checks.
export function signBrowser(key: string, tenant: string, instance: string, method: string,
  path: string, type: string, raw: Buffer, now = Date.now()) {
  if (!/^[a-f0-9]{64,128}$/.test(key)) return null;
  const stamp = String(Math.floor(now / 1000));
  const nonce = randomBytes(16).toString('hex');
  const digest = createHash('sha256').update(raw).digest('hex');
  const mac = createHmac('sha256', key).update(JSON.stringify([
    'study-browser-v1', tenant, instance, method, path, type, stamp, nonce, digest,
  ])).digest('hex');
  return [stamp, nonce, mac].join('.');
}
