/** 认证与账户×项目隔离的回归测试——这是多租户 PPT 工作区的信任根基。 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'

const b64 = (x: object | string) => Buffer.from(typeof x === 'string' ? x : JSON.stringify(x)).toString('base64url')
function mintJwt(claims: Record<string, unknown>, secret: string): string {
  const header = b64({ alg: 'HS256', typ: 'JWT' })
  const payload = b64(claims)
  const sig = createHmac('sha256', secret).update(`${header}.${payload}`).digest('base64url')
  return `${header}.${payload}.${sig}`
}
const validClaims = (over: Record<string, unknown> = {}) => ({
  iss: 'yanxue-spawner', aud: 'yanxue-study-backend', sub: 't_abc123',
  iat: Math.floor(Date.now() / 1000) - 5, nbf: Math.floor(Date.now() / 1000) - 5,
  exp: Math.floor(Date.now() / 1000) + 600, jti: 'tk_x', inst: 'inst_x', scope: 'study:read',
  ...over,
})

// 每个用例独立进程环境——auth.ts 读的是 process.env，统一在一处装好还原
function withEnv(env: Record<string, string | undefined>, fn: () => void) {
  const backup: Record<string, string | undefined> = {}
  for (const k of Object.keys(env)) { backup[k] = process.env[k]; if (env[k] === undefined) delete process.env[k]; else process.env[k] = env[k] }
  try { fn() } finally { for (const k of Object.keys(env)) { if (backup[k] === undefined) delete process.env[k]; else process.env[k] = backup[k] } }
}

const SECRET = 'test-tenant-secret'
const INTERNAL = 'test-internal-secret'

test('JWT 验证：合法 token 解出租户', async () => {
  const { verifyTenantJwt } = await import('../../../backend/photo-deck/auth.ts')
  withEnv({ YX_TENANT_TOKEN_SECRET: SECRET, YX_TENANT_TOKEN_ISSUER: undefined, YX_TENANT_TOKEN_AUDIENCE: undefined }, () => {
    assert.equal(verifyTenantJwt(mintJwt(validClaims(), SECRET)), 't_abc123')
  })
})

test('JWT 验证：签名错/issuer错/过期/aud错 一律拒', async () => {
  const { verifyTenantJwt } = await import('../../../backend/photo-deck/auth.ts')
  withEnv({ YX_TENANT_TOKEN_SECRET: SECRET, YX_TENANT_TOKEN_ISSUER: undefined, YX_TENANT_TOKEN_AUDIENCE: undefined }, () => {
    assert.equal(verifyTenantJwt(mintJwt(validClaims(), 'wrong-secret')), null)
    assert.equal(verifyTenantJwt(mintJwt(validClaims({ iss: 'evil' }), SECRET)), null)
    assert.equal(verifyTenantJwt(mintJwt(validClaims({ aud: 'evil' }), SECRET)), null)
    assert.equal(verifyTenantJwt(mintJwt(validClaims({ exp: Math.floor(Date.now() / 1000) - 10 }), SECRET)), null)
    assert.equal(verifyTenantJwt('not-a-jwt'), null)
  })
})

test('身份解析：本地模式（无密钥配置）回落 local', async () => {
  const { resolveIdentity } = await import('../../../backend/photo-deck/auth.ts')
  withEnv({ YX_TENANT_TOKEN_SECRET: undefined, YX_DECK_INTERNAL_SECRET: undefined }, () => {
    assert.deepEqual(resolveIdentity({ headers: {} }), { tenant: 'local' })
  })
})

test('身份解析：生产模式无凭据 → null（必须 401）', async () => {
  const { resolveIdentity } = await import('../../../backend/photo-deck/auth.ts')
  withEnv({ YX_TENANT_TOKEN_SECRET: SECRET, YX_DECK_INTERNAL_SECRET: INTERNAL }, () => {
    assert.equal(resolveIdentity({ headers: {} }), null)
    // 光伪造 x-yx-tenant 没内部密钥——拒
    assert.equal(resolveIdentity({ headers: { 'x-yx-tenant': 't_abc123' } }), null)
  })
})

test('身份解析：内部密钥+租户头（桥通路）', async () => {
  const { resolveIdentity } = await import('../../../backend/photo-deck/auth.ts')
  withEnv({ YX_TENANT_TOKEN_SECRET: SECRET, YX_DECK_INTERNAL_SECRET: INTERNAL }, () => {
    assert.deepEqual(
      resolveIdentity({ headers: { 'x-yx-internal': INTERNAL, 'x-yx-tenant': 't_abc123' } }),
      { tenant: 't_abc123' },
    )
    // 密钥错——伪造租户头无效
    assert.equal(resolveIdentity({ headers: { 'x-yx-internal': 'wrong', 'x-yx-tenant': 't_abc123' } }), null)
  })
})

test('身份解析：Bearer JWT（实例 Agent 通路）优先于伪造头', async () => {
  const { resolveIdentity } = await import('../../../backend/photo-deck/auth.ts')
  withEnv({ YX_TENANT_TOKEN_SECRET: SECRET, YX_DECK_INTERNAL_SECRET: INTERNAL }, () => {
    const jwt = mintJwt(validClaims(), SECRET)
    assert.deepEqual(
      resolveIdentity({ headers: { authorization: `Bearer ${jwt}`, 'x-yx-tenant': 't_evil' } }),
      { tenant: 't_abc123' },
    )
  })
})
