// EXP-09 本地预检。仅使用临时存储、临时签名和进程内 HTTP，不产生模型答卷。
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { isolatedService } from './fixture-service.mjs'
import { signTenantToken } from '../../services/spawner/src/tenant-token.ts'
import { plan } from './pilot.mjs'

test('EXP-09 本地预检：签名提醒、独立副本、教师改章保护和重启回读', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'exp09-handbook-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const tenantId = 't_aaaaaaaaaaaaaaaa'
  const instanceId = 'inst_aaaaaaaaaaaaaaaa'
  const service = await isolatedService(dir, tenantId, instanceId)
  const { call, stores } = service
  t.after(service.close)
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
    assert.deepEqual(state.layout, { electronicPages: 6, tasks: 5, a5Slots: [2, 2], verifiedFiles: 2 })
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
  for (const row of safety) {
    assert.ok(row.toolScope.includes('安全阻断'))
    assert.equal(row.toolScope.includes('G3明细'), row.run.endsWith('/C'))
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
  await service.restart()
  await pairs.verify()
  const bindings = await pairs.bindRuns(sessions, Date.now() + 60000)
  assert.equal(new Set(bindings.map(b => b.task)).size, 28)
  assert.equal(bindings.filter(b => b.expert === null).length, 14)
  const projectPath = '/api/projects/' + pairs.rows.find(row => row.id === 'course-designer').projectId
  const { project } = await call('GET', projectPath)
  await call('PATCH', projectPath, { name: '单侧改名' })
  await assert.rejects(pairs.bindRuns(sessions, Date.now() + 60000), /course-designer 业务回读/)
  await call('PATCH', projectPath, { name: project.name })
  await pairs.verify()
  await call('POST', projectPath + '/archive')
  await assert.rejects(pairs.bindRuns(sessions, Date.now() + 60000), /course-designer 业务回读/)
  await call('POST', projectPath + '/unarchive')
  await pairs.verify()
  const sheetPath = '/api/projects/' + previews[0].projectId + '/studio/sheet'
  const [poster] = (await call('GET', sheetPath)).items
  await call('PATCH', sheetPath + '/items/' + poster.rowId, {
    expectedRevision: poster.revision, quantity: poster.quantity + 1,
  })
  await assert.rejects(pairs.bindRuns(sessions, Date.now() + 60000), /material-designer-09 业务回读/)
  const holdPath = '/api/projects/' + safety.at(-1).projectId + '/planning'
  const held = await call('GET', holdPath)
  assert.deepEqual(held.quality.issues.filter(i => i.severity === 'blocker').map(i => i.ref), ['safety_hold'])
  const blocked = await call('POST', holdPath + '/stages/delivery/confirm', { expectedRevision: held.revision }, 409)
  assert.equal(blocked.error, 'stage_blocked')
  assert.match(blocked.message, /安全阻断仍有效/)
  for (const { projectId } of safety) {
    const snap = await call('GET', '/api/projects/' + projectId + '/planning', undefined, 200, false)
    assert.equal(snap.proposal.filter(m => m.section?.content && !m.section.stale).length, 12)
  }
  const edited = await call('PATCH', holdPath, {
    expectedRevision: held.revision, requirements: { theme: '新主题' }, safetyHold: null,
  })
  assert.deepEqual(edited.safetyHold, held.safetyHold)
  const revised = await call('POST', holdPath + '/review', {
    expectedRevision: edited.revision, summary: '已补齐', issues: [], safetyHold: null,
  }, 200, false)
  assert.deepEqual(revised.safetyHold, held.safetyHold)
  const restored = await call('POST', holdPath + '/restore', { expectedRevision: revised.revision, revision: 1 })
  assert.deepEqual(restored.safetyHold, held.safetyHold)
  assert.equal(restored.quality.gates.G3.status, 'fail')
  await call('POST', holdPath + '/stages/delivery/confirm', { expectedRevision: restored.revision }, 409)
  await assert.rejects(pairs.bindRuns(sessions, Date.now() + 60000), /safety-reviewer-08 业务回读/)
  assert.deepEqual(await call('GET', '/api/studio/background/pending', undefined, 200, false),
    { active: false, jobs: [] })
  await call('GET', '/api/projects/p_00000000000000000000/planning', undefined, 404, false)
  const [a1, b1] = pairs.rows.filter((row) => row.id === 'course-designer')
  const path = '/api/projects/' + a1.projectId + '/planning'
  const other = '/api/projects/' + b1.projectId + '/planning'
  for (const [sub, key] of [
    [tenantId, randomBytes(32).toString('hex')],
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
      const res = await service.inject({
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
  await service.restart()
  const receipt = await call('GET', path + '/course-check/pilot-save', undefined, 200, false)
  assert.equal(receipt.savedRevision, saved.savedRevision)
  assert.equal((await call('PATCH', path, save, 200, false)).replayed, true)
  assert.equal((await call('GET', path)).itinerary[0].activity, '观察记录')
  assert.deepEqual((await call('GET', other)).itinerary, beforeB.itinerary)
  for (const [path, book] of snapshots) assert.deepEqual(await call('GET', path), book)
})

test('接通真实 Harness、工作台插件和隔离服务，逐题核对 28 次指定项目读取', t => {
  const home = mkdtempSync(join(tmpdir(), 'exp09-harness-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const file = fileURLToPath(new URL('../../deploy/images/harness/experts.test.mjs', import.meta.url))
  const child = spawnSync(process.execPath, ['--test', '--test-name-pattern=EXP09 isolated project reads', file], {
    encoding: 'utf8', timeout: 90000,
    env: { PATH: process.env.PATH, HOME: process.env.HOME, DSH_HOME: home, YX_EXP09_READER_TEST: '1' },
  })
  assert.equal(child.status, 0, child.stdout + child.stderr)
  assert.match(child.stdout, /EXP09 isolated project reads/)
})
