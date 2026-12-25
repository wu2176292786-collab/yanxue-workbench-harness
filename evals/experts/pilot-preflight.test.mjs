// EXP-09 本地预检。仅使用临时存储、临时签名和进程内 HTTP，不产生模型答卷。
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { signBrowser, proofPath } from '../../services/spawner/src/proxy/browser-proof.ts'
import { signTenantToken } from '../../services/spawner/src/tenant-token.ts'
import { plan } from './pilot.mjs'

test('EXP-09 本地预检：签名提醒、独立副本、教师改章保护和重启回读', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'exp09-handbook-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const secret = () => randomBytes(32).toString('hex')
  Object.assign(process.env, {
    NODE_ENV: 'test',
    YX_DATA_DIR: dir,
    YX_LOCAL_TRUST_BROWSER: '0',
    TENANT_AUTH_MODE: 'required',
    TENANT_TOKEN_SECRET: secret(),
    YX_BROWSER_PROOF_KEY: secret(),
    AUTH_REQUIRED: 'false',
    DATABASE_URL: '',
  })
  const { buildApp } = await import('../../study-mock/server/src/app.ts')
  const { JsonlProjectStore } = await import('../../study-mock/server/src/projects/store.ts')
  const { JsonlPlanningStore } = await import('../../study-mock/server/src/planning/store.ts')
  const { MemoryAuthStore } = await import('../../study-mock/server/src/auth/store.ts')
  const { LocalStorageDriver } = await import('../../study-mock/server/src/storage/index.ts')
  const { LogSmsSender } = await import('../../study-mock/server/src/auth/sms.ts')
  let projectStore
  const start = () => buildApp({
    projectStore: projectStore = new JsonlProjectStore(join(dir, 'projects.jsonl')),
    planningStore: new JsonlPlanningStore(join(dir, 'planning.jsonl')),
    storage: new LocalStorageDriver(),
    authStore: new MemoryAuthStore(),
    smsSender: new LogSmsSender(),
    drivers: { storage: 'local', authStore: 'memory' },
  })
  let app = start()
  t.after(() => app.close())
  const tenantId = 't_aaaaaaaaaaaaaaaa'
  const instanceId = 'inst_aaaaaaaaaaaaaaaa'
  const { token } = signTenantToken({ tenantId, instanceId, config: {
    tenantTokenSecret: process.env.TENANT_TOKEN_SECRET, tenantTokenTtlSeconds: 600,
    tenantTokenIssuer: 'yanxue-spawner', tenantTokenAudience: 'yanxue-study-backend',
  } })
  async function call(method, url, body, status = 200, browser = true) {
    const headers = { authorization: 'Bearer ' + token }
    const payload = JSON.stringify(body)
    const path = proofPath('/study' + url)
    if (payload) headers['content-type'] = 'application/json'
    if (browser && path) headers['x-yx-browser-proof'] = signBrowser(
      process.env.YX_BROWSER_PROOF_KEY, tenantId, instanceId, method, path,
      headers['content-type'] ?? '', Buffer.from(payload ?? ''),
    )
    const res = await app.inject({ method, url, headers, payload })
    assert.equal(res.statusCode, status, method + ' ' + url + ' ' + res.body.slice(0, 200))
    return res.json()
  }
  await call('GET', '/api/workspace/draft-reminders', undefined, 403, false)
  await call('GET', '/api/workspace/draft-reminders')
  const { pairedProjects } = await import('./paired-projects.mjs')
  const pairs = await pairedProjects(call, projectStore)
  assert.equal(pairs.rows.filter(r=>r.state.blocked).length,10)
  const snapshots = new Map()
  const pair = plan().find(q => q.id === 'handbook-designer-05')
  for (const { run } of pair.runs) {
    const { project } = await call('POST', '/api/projects', { name: '合成测试 ' + run }, 201)
    const path = '/api/projects/' + project.projectId + '/planning/handbooks/student'
    let expectedRevision = 0
    for (const [key, text] of [
      ['intro', '认识湿地'], ['packing', '带上纸笔'], ['schedule', '鸟类观察 10:00 至 10:40'],
      ['tasks', '在指定区记录观察结果'], ['safety', '与水边保持距离'],
      ['schedule', '寻找羽毛线索\n鸟类观察 10:00 至 10:40'],
    ]) {
      const result = await call('PATCH', path, { expectedRevision, chapters: { [key]: text } })
      expectedRevision = result.revision
    }
    const before = await call('GET', path)
    assert.equal(before.version, 6)
    assert.equal(Object.keys(before.chapters).length, 5)
    assert.equal(before.keys[2], 'schedule')
    assert.equal(before.chapters.schedule.source, 'user')
    snapshots.set(path, before)
  }
  assert.equal(snapshots.size, 2)
  const content = book => Object.entries(book.chapters).map(([key,c]) => [key, c.content, c.source, c.stale])
  const [a,b] = [...snapshots.values()]
  assert.deepEqual(content(a), content(b))
  for (const [path, book] of snapshots) {
    const refused = await call('PATCH', path, {
      expectedRevision: book.revision, chapters: { schedule: '寻找羽毛线索\n鸟类观察 10:15 至 10:40' },
    }, 409, false)
    assert.equal(refused.error, 'user_edited_section')
  }
  await app.close()
  app = start()
  await pairs.verify()
  for (const [path, book] of snapshots) assert.deepEqual(await call('GET', path), book)
})
