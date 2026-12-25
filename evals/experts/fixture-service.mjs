// Dedicated process only. The optional Harness listener is loopback-only. No shared keys or databases.
import assert from 'node:assert/strict'
import { randomBytes, generateKeyPairSync, createHash, sign } from 'node:crypto'
import { readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { signBrowser, proofPath } from '../../services/spawner/src/proxy/browser-proof.ts'
import { signTenantToken } from '../../services/spawner/src/tenant-token.ts'

export async function isolatedService(dir, tenantId, instanceId) {
  assert.equal(readdirSync(dir).length, 0, '隔离服务必须使用空目录')
  const secret = () => randomBytes(32).toString('hex')
  Object.assign(process.env, {
    NODE_ENV: 'test',
    YX_DATA_DIR: dir,
    YX_HANDBOOK_STORE_DIR: join(dir, 'books'),
    YX_HANDBOOK_PUBLIC_KEYS_FILE: join(dir, 'keys.json'),
    YX_LOCAL_TRUST_BROWSER: '0',
    TENANT_AUTH_MODE: 'required',
    TENANT_TOKEN_SECRET: secret(),
    YX_BROWSER_PROOF_KEY: secret(),
    AUTH_REQUIRED: 'false',
    DATABASE_URL: '',
  })
  const { DATA_DIR, cosConfigured } = await import('../../study-mock/server/src/config.ts')
  assert.equal(DATA_DIR, dir, '请用独立进程初始化隔离服务')
  assert.ok(!cosConfigured(), '隔离副本禁止使用对象存储')
  const { buildApp } = await import('../../study-mock/server/src/app.ts')
  const { JsonlProjectStore } = await import('../../study-mock/server/src/projects/store.ts')
  const { JsonlPlanningStore } = await import('../../study-mock/server/src/planning/store.ts')
  const { MemoryAuthStore } = await import('../../study-mock/server/src/auth/store.ts')
  const { LocalStorageDriver } = await import('../../study-mock/server/src/storage/index.ts')
  const { LogSmsSender } = await import('../../study-mock/server/src/auth/sms.ts')
  const { JsonlAssetStore } = await import('../../study-mock/server/src/assets/store.ts')
  const stores = { tenantId, instanceId, storage: new LocalStorageDriver() }
  const start = () =>
    buildApp({
      projectStore: (stores.projects = new JsonlProjectStore(join(dir, 'projects.jsonl'))),
      planningStore: (stores.planning = new JsonlPlanningStore(join(dir, 'planning.jsonl'))),
      assetStore: (stores.assets = new JsonlAssetStore(join(dir, 'assets.jsonl'))),
      storage: stores.storage,
      authStore: new MemoryAuthStore(),
      smsSender: new LogSmsSender(),
      drivers: { storage: 'local', authStore: 'memory' },
    })
  let app = start()
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  writeFileSync(process.env.YX_HANDBOOK_PUBLIC_KEYS_FILE, JSON.stringify({
    [tenantId]: { [instanceId]: publicKey.export({ format: 'pem', type: 'spki' }) },
  }))
  const { token } = signTenantToken({
    tenantId,
    instanceId,
    config: {
      tenantTokenSecret: process.env.TENANT_TOKEN_SECRET,
      tenantTokenTtlSeconds: 600,
      tenantTokenIssuer: 'yanxue-spawner',
      tenantTokenAudience: 'yanxue-study-backend',
    },
  })
  async function call(method, url, body, status = 200, browser = true) {
    const headers = { authorization: 'Bearer ' + token }
    if (!browser) headers['x-yx-actor'] = 'agent'
    const payload = JSON.stringify(body)
    const path = proofPath('/study' + url)
    if (payload) headers['content-type'] = 'application/json'
    if (browser && path)
      headers['x-yx-browser-proof'] = signBrowser(
        process.env.YX_BROWSER_PROOF_KEY,
        tenantId,
        instanceId,
        method,
        path,
        headers['content-type'] ?? '',
        Buffer.from(payload ?? '')
      )
    const upload = url.match(/^\/api\/projects\/(p_\w+)\/planning\/handbooks\/student\/files\/([^/]+)\/([^/]+)$/)
    if (method === 'POST' && upload) {
      const name = [upload[1], 'student', upload[2], upload[3]].join('-')
      const hash = createHash('sha256').update(headers.authorization).digest('hex')
      headers['x-yx-handbook-signature'] = sign(null, Buffer.from('yx-book-v1:' + hash + ':' + name), privateKey).toString('base64url')
    }
    const res = await app.inject({ method, url, headers, payload })
    assert.equal(res.statusCode, status, method + ' ' + url + ' ' + res.body.slice(0, 200))
    if (['image/jpeg', 'application/pdf'].includes(res.headers['content-type'])) return res.rawPayload
    return res.json()
  }
  return {
    call, stores,
    listen: () => app.listen({ host: '127.0.0.1', port: 0 }),
    token,
    inject: options => app.inject(options),
    close: () => app.close(),
    async restart() {
      await app.close()
      app = start()
    },
  }
}

// Run with the real Harness admission/role projection, without a paid provider.
export async function isolatedReads(t, dir) {
  const service = await isolatedService(dir, 't_aaaaaaaaaaaaaaaa', 'inst_aaaaaaaaaaaaaaaa')
  t.after(service.close)
  const { pairedProjects } = await import('./paired-projects.mjs')
  const pairs = await pairedProjects(service.call, service.stores)
  await service.restart()
  const sessions = new Map(pairs.rows.map(row => [row.run, crypto.randomUUID()]))
  const pilot = await pairs.bindRuns(sessions, Date.now() + 60000)
  const get = url => service.call('GET', url, undefined, 200, false)
  Object.assign(process.env, {
    YX_EXPERT_PROFILE: 'study-experts',
    YX_EXPERT_PILOT_BINDINGS: JSON.stringify(pilot),
    YX_TENANT_TOKEN_FILE: '',
    YX_TENANT_TOKEN: service.token,
  })
  return { pilot, verify: pairs.verify, studyApiBase: await service.listen() }
}
