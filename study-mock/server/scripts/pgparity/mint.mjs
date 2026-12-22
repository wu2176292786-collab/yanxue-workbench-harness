/**
 * 租户 JWT 铸造（对拍用）。镜像 src/tenant/auth.ts 的验证契约：
 *   alg=HS256 三段式、iss/aud/nbf/exp、sub=tenantId、inst=实例 id、scope。
 * 只用于合成测试数据——不连生产、密钥是测试常量。
 */
import { createHash, createHmac, randomBytes } from 'node:crypto';

export const TENANT_SECRET = 'pgparity-test-tenant-secret-hs256-key';

function b64url(input) {
  return Buffer.from(typeof input === 'string' ? input : JSON.stringify(input)).toString('base64url');
}

export function mintTenantJwt(claims, secret = TENANT_SECRET) {
  const now = Math.floor(Date.now() / 1000);
  const { badSignature = false, ...rest } = claims;
  const payload = {
    iss: 'yanxue-spawner',
    aud: 'yanxue-study-backend',
    nbf: now - 10,
    exp: now + 3600,
    scope: 'study:read study:write',
    inst: 'inst_pgparity_test',
    ...rest,
  };
  const header = { alg: 'HS256', typ: 'JWT' };
  const unsigned = `${b64url(header)}.${b64url(payload)}`;
  // badSignature：结构合法但签名用错密钥——命中 401 invalid 路径而非格式拒绝。
  const sig = createHmac('sha256', badSignature ? 'wrong-secret-for-parity' : secret).update(unsigned).digest('base64url');
  return `${unsigned}.${sig}`;
}

/** 授权头构造助手。 */
export function bearer(token) {
  return { authorization: `Bearer ${token}` };
}

// ── 浏览器证明铸造（镜像 src/browser-proof.ts 的 verify 契约）────────────
// 对拍 harness 不用 YX_LOCAL_TRUST_BROWSER=1：那会强制一切请求 actor=user，
// Agent 脱敏（context 供应商电话/地址隐去）这类 actor 分叉语义就测不到了。
// 证明铸造是 spawner 侧职责的测试镜像——密钥是对拍专用测试常量。
export const BROWSER_PROOF_KEY = 'ab'.repeat(32); // 64 hex chars，测试常量

export function mintBrowserProof({ tenant, inst, method, path, type, bodyBytes }) {
  const digest = createHash('sha256').update(bodyBytes ?? '').digest('hex');
  const stamp = String(Math.floor(Date.now() / 1000));
  const nonce = randomBytes(16).toString('hex');
  const mac = createHmac('sha256', BROWSER_PROOF_KEY)
    .update(JSON.stringify(['study-browser-v1', tenant, inst, method, path, type, stamp, nonce, digest]))
    .digest('hex');
  return `${stamp}.${nonce}.${mac}`;
}
