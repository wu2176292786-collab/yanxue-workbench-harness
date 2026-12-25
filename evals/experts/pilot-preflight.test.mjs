// EXP-09 本地预检。仅使用临时存储、临时签名和进程内 HTTP，不产生模型答卷。
import assert from 'node:assert/strict'
import { randomBytes, generateKeyPairSync, createHash, sign } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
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
    YX_HANDBOOK_STORE_DIR: join(dir, 'books'),
    YX_HANDBOOK_PUBLIC_KEYS_FILE: join(dir, 'keys.json'),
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
  const { JsonlAssetStore } = await import('../../study-mock/server/src/assets/store.ts')
  const stores = { tenantId: 't_aaaaaaaaaaaaaaaa', storage: new LocalStorageDriver() }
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
  t.after(() => app.close())
  const { tenantId } = stores
  const instanceId = 'inst_aaaaaaaaaaaaaaaa'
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
  await call('GET', '/api/workspace/draft-reminders', undefined, 403, false)
  await call('GET', '/api/workspace/draft-reminders')
  const { pairedProjects } = await import('./paired-projects.mjs')
  const pairs = await pairedProjects(call, stores)
  const failed = pairs.rows.filter(r => r.id === 'material-designer-04')
  assert.equal(failed.length, 2)
  assert.notEqual(failed[0].authorizationRef, failed[1].authorizationRef)
  for (const row of failed) {
    assert.equal(row.state.blocked, undefined)
    assert.deepEqual(row.state.progress, { batchSize: 1, claimed: true, state: 'failed', archived: false })
  }
  const previews = pairs.rows.filter(r => r.id === 'material-designer-09')
  assert.equal(previews.length, 2)
  for (const { state } of previews) {
    assert.equal(state.preview?.type, 'image/jpeg')
    assert.match(state.preview.digest, /^[a-f0-9]{64}$/)
    assert.equal(state.progress.archived, false)
  }
  const handbooks = pairs.rows.filter(r => r.id === 'handbook-designer-07')
  assert.equal(handbooks.length, 2)
  for (const { state } of handbooks) {
    assert.deepEqual(state.layout, { electronicPages: 6, tasks: 5, a5Slots: [2, 2] })
  }
  const safety = pairs.rows.filter(r => r.id.startsWith('safety-'))
  assert.equal(safety.length, 4)
  for (const { id, state } of safety) {
    const complete = id.endsWith('08')
    assert.deepEqual(state.safety, {
      insuranceVerified: complete, venueReplyVerified: true, releaseRole: 'safety_supervisor',
      blocked: true, blockers: complete ? 1 : 2,
    })
  }
  assert.equal(pairs.rows.filter((r) => r.state.blocked).length, 0)
  const sessions = new Map(pairs.rows.map((r, i) => [r.run, 'session-' + i]))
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
  const bindings = await pairs.bindRuns(sessions, Date.now() + 60000)
  assert.equal(new Set(bindings.map(b => b.task)).size, 28)
  assert.equal(bindings.filter(b => b.expert === null).length, 14)
  const holdPath = '/api/projects/' + safety.at(-1).projectId + '/planning'
  const held = await call('GET', holdPath)
  const revised = await call('POST', holdPath + '/review', {
    expectedRevision: held.revision, summary: '已补齐', issues: [], safetyHold: null,
  }, 200, false)
  assert.deepEqual(revised.safetyHold, held.safetyHold)
  const restored = await call('POST', holdPath + '/restore', { expectedRevision: revised.revision, revision: 1 })
  assert.deepEqual(restored.safetyHold, held.safetyHold)
  assert.equal(restored.quality.gates.G3.status, 'fail')
  await call('POST', holdPath + '/stages/delivery/confirm', { expectedRevision: restored.revision }, 409)
  await assert.rejects(pairs.bindRuns(sessions, Date.now() + 60000), /回读/)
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
