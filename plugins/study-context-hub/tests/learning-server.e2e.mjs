/** Chromium → 学习服务真实路由。仅替代同源代理与登录，关闭后台任务，使用独立 JSONL 和合成数据。 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { test } from 'node:test'
import { openLearning } from './learning-browser.mjs'
import { registerLearningRoutes } from '../../../study-mock/server/src/learning/routes.ts'
import { JsonlContextStore } from '../../../study-mock/server/src/context/store.ts'
import { learningConfig } from '../../../study-mock/server/src/learning/model.ts'
import { DIRECTORY, sharedScope, personalScope } from '../../../study-mock/server/src/learning/identity.ts'
import { recordMetric } from '../../../study-mock/server/src/learning/metrics.ts'

const fastify = createRequire(new URL('../../../study-mock/server/package.json', import.meta.url))('fastify')

async function learningServer(t) {
  process.env.NODE_ENV = 'test'
  process.env.YX_LOCAL_TRUST_BROWSER = '1'
  const dir = mkdtempSync(join(process.cwd(), '.learning-test-'))
  const store = new JsonlContextStore(join(dir, 'test.jsonl'))
  const app = fastify()
  t.after(async () => { await app.close(); rmSync(dir, { recursive: true, force: true }) })
  const principal = 'tenant:test'
  const config = { ...learningConfig(), autoReview: true }
  registerLearningRoutes(app, { contextStore: store, scopeOf: () => principal, startWorker: false,
    review: { config, now: Date.now, llm: async () => assert.fail('不调用模型') } })
  const enroll = (org = principal) => store.put(org, 'learning_policy', 'policy', { org, maxMode: 'auto', revision: 1, paused: false,
    startsAt: 0, expiresAt: null, allowedTypes: ['preference', 'insight', 'method'] }, 0)
  const call = async ({ method = 'GET', path, body, client }, agent = false, expected = 200) => {
    const res = await app.inject({ method, url: '/api/learning/' + path, ...(body ? { payload: body } : {}),
      headers: { ...(agent ? { 'x-yx-actor': 'agent' } : {}), ...(client ? { 'x-yx-learning-client': client } : {}) } })
    assert.equal(res.statusCode, expected, method + ' ' + path + ' ' + res.body.slice(0, 200))
    return { status: res.statusCode, json: res.json() }
  }
  return { call, store, principal, enroll }
}

test('企业日报区分来源、显示北京时间和重试详情，筛选导出不混入其他来源', async t => {
  const { call, store, principal, enroll } = await learningServer(t)
  await enroll()
  const day = '2026-01-03'
  const start = Date.parse(day + 'T12:41:41+08:00')
  const task = (id, sessionId, status, finishedAt, extra = {}) => store.put(principal, 'learning_review', id,
    { id, sessionId, status, createdAt: start - 200000, finishedAt, attempts: 1, digest: '私密摘要', ...extra }, 0)
  await task('first', 'itest-session-001', 'failed', start, { error: '模型预算已用完', attempts: 3 })
  for (const attempt of [1, 2, 3]) await recordMetric({ store, scope: principal, now: () => start }, {
    type: 'call', jobId: 'first', attempt, round: 1, failed: true, failure: 'budget',
    model: 'unknown', usage: null, durationMs: 30, at: start - (3 - attempt) * 30000,
  })
  await task('second', 'session-aaaaaaaa-1234-4567-8901-aaaaaaaaaaaa', 'done', start + 180000)
  await task('third', 'private', 'failed', start - 300000, { error: '私密报错' })
  await task('fourth', 'codex-audit-pref-01', 'done', start + 240000)
  const { page, click, see, noOverflow } = await openLearning(t, call, 375)
  await click('每日汇总')
  await page.locator('input[type=date]').fill(day)
  await see('当日已恢复')
  await see(/连续完成 1 次/)
  await click('测试数据')
  await see('当日已恢复')
  await see(/完成 1 次，失败 1 次/)
  await page.locator('summary').filter({ hasText: '复盘失败' }).click()
  await see('共尝试 3 次')
  await see(/12:41:41/)
  await page.locator('summary').filter({ hasText: '模型调用失败' }).click()
  await see('第 3 次尝试')
  await see('模型调用额度已用完')
  await noOverflow()
  const download = page.waitForEvent('download')
  await click('导出 JSON')
  const file = await download
  const { readFile } = await import('node:fs/promises')
  const report = JSON.parse(await readFile(await file.path(), 'utf8'))
  assert.equal(report.source, 'test')
  assert.equal(report.bySource, undefined)
  assert.equal(report.reviews.completed, 1)
  assert.doesNotMatch(JSON.stringify(report), /私密|itest-session/)
  await click('业务会话')
  await see(/完成 1 次，失败 0 次/)
  await see('暂无异常记录')
  await click('来源待确认')
  await see('恢复待确认')
  await see(/原因待确认/)
  assert.doesNotMatch(await page.locator('body').innerText(), /私密/)
  await noOverflow()
})

test('T1–T5 学习路由联调，授权后 Agent 只提建议，人工采纳、共享、撤销、查看日报、暂停并清除', async t => {
  const { call, enroll } = await learningServer(t)
  await enroll()
  const { page, modal, click, see, requests, noOverflow } = await openLearning(t, call, 720)
  await see(/企业尚未授权/)
  await click('企业授权'); await modal.getByRole('radio', { name: /^观察/ }).check()
  await click('全企业同意并开启观察模式', modal); await see('已更新企业授权')
  await page.getByText(/企业尚未授权/).waitFor({ state: 'hidden' })
  await click('个人授权'); await modal.getByRole('radio', { name: /^观察/ }).check()
  await click('同意并开启观察模式', modal); await see('观察')
  assert.ok(requests.filter(r => r.path === 'settings').every(r => r.client === 'pilot-v1'))
  for (const path of ['settings', 'snapshot']) {
    assert.equal((await call({ path }, true)).json.canSubmitReview, false)
    assert.equal((await call({ path, client: 'pilot-v1' }, true)).json.canSubmitReview, true)
  }
  const { reviewToken } = (await call({ path: 'settings', client: 'pilot-v1' }, true)).json
  const content = '行程表按上午和下午分组'
  const { json } = await call({ path: 'memory', method: 'POST', body: { action: 'add', target: 'user', content, reviewToken } }, true)
  assert.ok(json.pending && json.candidateId && json.message)
  const snap = async () => (await call({ path: 'snapshot', client: 'pilot-v1' }, true)).json.prompt
  assert.ok(!(await snap()).includes(content))
  await click('刷新'); await see(content); await click('采纳'); await see('已采纳')
  assert.ok((await snap()).includes(content))
  await click('我的内容'); await see(content); await click('提出共享'); await click('确认提交共享', modal)
  await see(/等待企业管理员核实/); await click('待核实'); await see(content)
  assert.equal(requests.find(r => r.path === 'share').body.reviewToken, reviewToken)
  await click('采纳并发布到企业'); await see('暂时没有待核实的建议。')
  await click('企业共享'); await see(content); await see('企业共享变更记录'); await click('撤销')
  await see(/影响全企业/, modal); await modal.getByLabel('纠错').check(); await click('确认撤销', modal); await see('已撤销企业共享变更')
  const { memory, sharedMemory } = (await call({ path: 'memory' })).json
  assert.ok(!sharedMemory.some(v => v.entries.includes(content)))
  assert.ok(memory.some(v => v.entries.includes(content)))
  assert.ok(requests.some(r => r.method === 'GET' && r.path === 'ledger?scope=shared'))
  assert.deepEqual(requests.find(r => r.method === 'POST' && r.path.endsWith('/rollback?scope=shared')).body, { reason: 'correction' })
  assert.equal((await call({ path: 'ledger?scope=shared' })).json.entries.find(e => e.rollbackOf).rollbackReason, 'correction')
  await click('每日汇总'); await see(/已评价 2/); await see('导出 JSON'); await see(/纠错 1，主动整理 0/)
  assert.ok(!(await page.locator('body').innerText()).includes(content))
  await click('暂停全部学习'); await click('暂停全部学习', modal); await see('已暂停')
  await click('我的内容'); await see(content); assert.equal(await snap(), '')
  await click('清除与回执'); await click('清除我的学习数据'); await see('记忆 1', modal)
  await click('确认清除我的学习数据'); await see('清除完成'); await noOverflow()
  await click('查询回执'); await page.getByRole('button', { name: '查询回执', disabled: false }).waitFor()
  assert.ok(requests.some(r => r.path.startsWith('purge/pg_')))
  assert.ok(!(await call({ path: 'memory' })).json.memory.some(v => v.entries.includes(content)))
})

test('真实路由校验方法指纹和弹窗授权，跨企业同名同版不能误共享，退出试点后四种管理操作仍绑定成员', async t => {
  const { call, store, principal, enroll } = await learningServer(t)
  const method = { action: 'create', name: 'rain', title: '雨天预案', description: '降雨时调整行程' }
  const joinOrg = async (org, revision, body, pilot = true) => {
    if (pilot) {
      await enroll(org)
      await store.put(sharedScope(org), 'learning_consent', 'consent', { mode: 'manual', allowedTypes: ['method'], version: 1 }, 0)
      // 同意书绑定成员版本：个人同意种子必须带本次加入的 revision，否则按成员版本变动失效。
      await store.put(personalScope({ org, principal }), 'learning_consent', 'consent',
        { mode: 'manual', allowedTypes: ['method'], version: 1, membershipRevision: revision, policyRevision: 1 }, 0)
    }
    assert.ok(await store.put(DIRECTORY, 'learning_member', principal, { principal, org, role: 'editor', revision }, revision - 1))
    if (pilot) {
      await call({ path: 'methods', method: 'POST', body: { ...method, body } }, false, 201)
    } else {
      // 全局休眠：退出试点的成员不能再写方法（403 learning_disabled）。测试所需的既有方法按「休眠前遗留数据」直接落库，
      // 管理操作（置顶/锁定/归档/恢复）对这些遗留数据的版本绑定是本用例要验证的对象。
      await call({ path: 'methods', method: 'POST', body: { ...method, body } }, false, 403)
      const now = Date.now()
      await store.put(personalScope({ org, principal }), 'learning_method', method.name, {
        name: method.name, title: method.title, description: method.description, body, files: [],
        state: 'active', pinned: false, locked: false, createdBy: 'user', createdAt: now, updatedAt: now, version: 1,
        usage: { useCount: 0, viewCount: 0 },
      }, 0)
    }
    return (await call({ path: 'settings', client: 'pilot-v1' })).json
  }
  const current = async () => (await call({ path: 'methods/rain?full=1' })).json.method
  const orgA = await joinOrg('tenant:alpha', 1, '甲企业先确认室内场馆。')
  const a = await current()
  assert.ok(a.fingerprint)
  let expectConflict = false
  const { page, requests, modal, click, see, noOverflow } = await openLearning(t, req =>
    call(req, false, req.path === 'share' && expectConflict ? 409 : 200), 375)
  await click('我的内容'); await click('提出共享'); await see(a.body, modal); await see(method.description, modal); await noOverflow()
  const orgB = await joinOrg('tenant:beta', 2, '乙企业先通知带队老师。')
  const b = await current()
  assert.equal(a.version, b.version); assert.equal(a.name, b.name); assert.notEqual(a.fingerprint, b.fingerprint)
  await call({ path: 'methods/rain/lock', method: 'POST', body: { locked: true, reviewToken: orgA.reviewToken, fingerprint: b.fingerprint } }, false, 409)
  await call({ path: 'methods/rain/lock', method: 'POST', body: { locked: true, reviewToken: orgB.reviewToken, fingerprint: a.fingerprint } }, false, 409)
  assert.equal((await current()).locked, false)
  expectConflict = true
  await click('确认提交共享', modal); await modal.getByRole('alert').waitFor()
  const stale = requests.find(r => r.path === 'share').body
  assert.equal(stale.reviewToken, orgA.reviewToken); assert.equal(stale.fingerprint, a.fingerprint)
  assert.equal((await store.list(sharedScope('tenant:beta'), 'learning_candidate')).length, 0)
  assert.ok(!(await modal.innerText()).includes(b.body))
  await click('刷新', modal); await see('暂时没有待核实的建议。')
  expectConflict = false
  await click('我的内容'); await click('提出共享'); await see(b.body, modal); await click('确认提交共享', modal)
  await see(/等待企业管理员核实/)
  const latest = requests.filter(r => r.path === 'share').at(-1).body
  assert.equal(latest.reviewToken, orgB.reviewToken); assert.equal(latest.fingerprint, b.fingerprint)
  assert.equal((await store.list(sharedScope('tenant:beta'), 'learning_candidate')).length, 1)
  const exited = await joinOrg('tenant:outside', 3, '非试点成员自己的应急安排。', false)
  assert.equal(exited.enrolled, false); assert.equal(exited.membershipRevision, 3)
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await see(/未加入试点/)
  await call({ path: 'methods/rain/pin', method: 'POST', body: { pinned: true } }, false, 409)
  const row = page.locator('.cx-learn-row').filter({ has: page.getByRole('button', { name: '查看' }) })
  for (const [label, next, action, flags] of [
    ['置顶', '取消置顶', 'pin', { pinned: true }], ['取消置顶', '置顶', 'pin', { pinned: false }],
    ['锁定', '解锁', 'lock', { locked: true }], ['解锁', '锁定', 'lock', { locked: false }],
    ['归档', '恢复', 'archive', {}], ['恢复', '归档', 'restore', {}],
  ]) {
    const previous = await current()
    await click(label, row); await row.getByRole('button', { name: next, exact: true }).waitFor()
    const sent = requests.filter(r => r.method === 'POST').at(-1)
    assert.equal(sent.path, 'methods/rain/' + action)
    assert.deepEqual(sent.body, { ...flags, reviewToken: exited.reviewToken, fingerprint: previous.fingerprint })
    assert.notEqual((await current()).fingerprint, previous.fingerprint)
  }
})
