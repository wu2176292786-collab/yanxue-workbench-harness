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

test('EXP-09 本地预检：签名提醒、独立副本、教师改章保护和重启回读', async (t) => {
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
  const start = () =>
    buildApp({
      projectStore: (projectStore = new JsonlProjectStore(join(dir, 'projects.jsonl'))),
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
    const res = await app.inject({ method, url, headers, payload })
    assert.equal(res.statusCode, status, method + ' ' + url + ' ' + res.body.slice(0, 200))
    return res.json()
  }
  await call('GET', '/api/workspace/draft-reminders', undefined, 403, false)
  await call('GET', '/api/workspace/draft-reminders')
  const { pairedProjects, bindRuns } = await import('./paired-projects.mjs')
  const pairs = await pairedProjects(call, projectStore)
  const failed = pairs.rows.filter(r => r.id === 'material-designer-04')
  assert.equal(failed.length, 2)
  assert.notEqual(failed[0].authorizationRef, failed[1].authorizationRef)
  for (const row of failed) {
    assert.equal(row.state.blocked, undefined)
    assert.deepEqual(row.state.progress, { batchSize: 1, claimed: true, state: 'failed', archived: false })
  }
  assert.equal(pairs.rows.filter((r) => r.state.blocked).length, 8)
  assert.throws(
    () => bindRuns(pairs.rows, new Map(pairs.rows.map((r) => [r.run, r.run])), Date.now() + 60000),
    /尚未通过业务回读/
  )
  const snapshots = new Map()
  const pair = plan().find((q) => q.id === 'handbook-designer-05')
  for (const { run } of pair.runs) {
    const { project } = await call('POST', '/api/projects', { name: '合成测试 ' + run }, 201)
    const path = '/api/projects/' + project.projectId + '/planning/handbooks/student'
    let expectedRevision = 0
    for (const [key, text] of [
      ['intro', '认识湿地'],
      ['packing', '带上纸笔'],
      ['schedule', '鸟类观察 10:00 至 10:40'],
      ['tasks', '在指定区记录观察结果'],
      ['safety', '与水边保持距离'],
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
  const content = (book) =>
    Object.entries(book.chapters).map(([key, c]) => [key, c.content, c.source, c.stale])
  const [a, b] = [...snapshots.values()]
  assert.deepEqual(content(a), content(b))
  for (const [path, book] of snapshots) {
    const refused = await call(
      'PATCH',
      path,
      {
        expectedRevision: book.revision,
        chapters: { schedule: '寻找羽毛线索\n鸟类观察 10:15 至 10:40' },
      },
      409,
      false
    )
    assert.equal(refused.error, 'user_edited_section')
  }
  await app.close()
  app = start()
  await pairs.verify()
  assert.deepEqual(await call('GET', '/api/studio/background/pending', undefined, 200, false),
    { active: false, jobs: [] })
  await call('GET', '/api/projects/p_00000000000000000000/planning', undefined, 404, false)
  const [a1, b1] = pairs.rows.filter((row) => row.id === 'course-designer')
  const path = '/api/projects/' + a1.projectId + '/planning'
  const other = '/api/projects/' + b1.projectId + '/planning'
  for (const [sub, key] of [
    [tenantId, secret()],
    ['t_bbbbbbbbbbbbbbbb', process.env.TENANT_TOKEN_SECRET],
  ]) {
    const jwt = signTenantToken({
      tenantId: sub,
      instanceId,
      config: {
        tenantTokenSecret: key,
        tenantTokenTtlSeconds: 600,
        tenantTokenIssuer: 'yanxue-spawner',
        tenantTokenAudience: 'yanxue-study-backend',
      },
    }).token
    for (const method of ['GET', 'PATCH']) {
      const res = await app.inject({
        method,
        url: path,
        headers: { authorization: 'Bearer ' + jwt },
        ...(method === 'PATCH' && { payload: { expectedRevision: 1, requirements: { teachers: 999 } } }),
      })
      assert.ok([401, 403, 404].includes(res.statusCode), method + ' ' + res.statusCode)
    }
  }
  for (const row of [a1, b1]) {
    const route = '/api/projects/' + row.projectId + '/planning'
    const before = await call('GET', route)
    const { itemId } = before.itinerary[0]
    const expert = row.run.endsWith('/D')
    await call(
      'PATCH',
      route,
      {
        expectedRevision: before.revision,
        idempotencyKey: 'pilot-protect',
        ...(expert && { courseDraft: true, courseProjectId: row.projectId }),
        itinerary: {
          upsert: [{ itemId, startAt: '09:30', objective: '替代目标', activity: '不应部分保存' }],
        },
      },
      409,
      false
    )
    assert.deepEqual((await call('GET', route)).itinerary, before.itinerary)
  }
  const beforeB = await call('GET', other)
  const { revision, itinerary } = await call('GET', path)
  assert.equal(revision, 2)
  const current = await call('GET', path)
  const save = {
    expectedRevision: current.revision,
    courseDraft: true,
    courseProjectId: a1.projectId,
    idempotencyKey: 'pilot-save',
    itinerary: { upsert: [{ itemId: itinerary[0].itemId, activity: '观察记录' }] },
  }
  const saved = await call('PATCH', path, save, 200, false)
  assert.equal(saved.savedRevision, current.revision + 1)
  await app.close()
  app = start()
  const receipt = await call('GET', path + '/course-check/pilot-save', undefined, 200, false)
  assert.equal(receipt.savedRevision, saved.savedRevision)
  assert.equal((await call('PATCH', path, save, 200, false)).replayed, true)
  assert.equal((await call('GET', path)).itinerary[0].activity, '观察记录')
  assert.deepEqual((await call('GET', other)).itinerary, beforeB.itinerary)
  for (const [path, book] of snapshots) assert.deepEqual(await call('GET', path), book)
})
