import { createHash, createHmac, randomBytes } from 'node:crypto';

export const browserHeader = 'x-yx-browser-proof';

export function proofPath(url = '') {
  if (url === '/study/api/workspace/draft-reminders' || url === '/study/api/studio/desk' ||
      url === '/study/api/studio/desk/projects') return url.slice(6);
  // 策划、物料任务单、物料归档、企业资料库、学习库（撤销、置顶、锁定、开关）：这些接口里有「只有用户能做」的操作。
  if (/^\/study\/api\/(context|learning|projects\/[^/?]+\/(planning|studio|materials))(?:[/?]|$)/.test(url)) return url.slice(6);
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
