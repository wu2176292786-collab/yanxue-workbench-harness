import test from 'node:test'
import assert from 'node:assert/strict'
import { pilotTask, promptDigest } from '../../plugins/study-experts/src/host/pilot.ts'
import * as pilot from './pilot.mjs'

const plan = pilot.plan()
const raw = JSON.stringify({
  planDigest: promptDigest(JSON.stringify(plan)),
  rows: plan.flatMap(q => q.runs.map(({ run }, i) => ({
    id: q.id, run, projectId: 'p_' + promptDigest(run).slice(0, 16), digest: promptDigest(q.id),
    ...(q.id.startsWith('material-') && { authorizationRef: 'historic-' + i + q.id }),
  }))),
})
const digest = promptDigest(raw)
function rehearsal() {
  const form = pilot.slots(raw, digest)
  Object.assign(form, {
    model: 'offline/demo', reasoning: 'default', gatewayRef: 'health', rateRef: 'rates',
    authorizationRef: 'cap', budgetRef: 'wallet', availableCredits: 400, scopeAndEstimateShownRef: 'shown',
  })
  for (const [i, slot] of form.slots.entries()) {
    Object.assign(slot, {
      session: 'session-' + i, emptyHistory: true, authorizationRef: 'grant-' + i, stateRef: 'state-' + i,
      bindingRef: 'binding-' + i, model: form.model, reasoning: form.reasoning,
      tools: ['read'], permissions: ['project'], visibleFields: ['title'], estimatedCredits: 10,
      expires: Date.now() + 60000,
    })
    slot.task = pilotTask(slot.session, slot.project, slot.expert, slot.version, promptDigest(plan[i >> 1].prompt))
  }
  return form
}

test('28 个工作台绑定核对项目、会话、题面、模型、档位和授权；离线演练不能准入', () => {
  const check = form => pilot.preflight(form, raw, digest)
  assert.deepEqual(check(rehearsal()), { ready: false, estimatedCredits: 280, authorizedCredits: 400 })
  for (const change of [
    { session: 'session-0' }, { project: 'p_other' }, { inputDigest: digest },
    { authorizationRef: 'grant-0' }, { bindingRef: 'binding-0' }, { emptyHistory: false },
    { task: 'other' }, { expires: 1 }, { expert: null }, { model: 'unknown' },
    { reasoning: null }, { visibleFields: null }, { estimatedCredits: 200 },
  ]) {
    const form = rehearsal()
    Object.assign(form.slots[1], change)
    assert.throws(() => check(form))
  }
  const form = rehearsal()
  form.source = 'wuliang'
  assert.throws(() => check(form), /灰度/)
  form.t05Ref = 'canary'
  form.t06Ref = 'reviewed'
  assert.throws(() => check(form), /模拟/)
})

function evidence() {
  const form = rehearsal()
  const [{ expected }] = pilot.review()
  for (const pair of form.records) for (const r of pair.runs) r.outcome = 'missing'
  for (const [i, r] of form.records[0].runs.entries()) {
    const { project, session, task, expert, version, model, reasoning, inputDigest, authorizationRef,
      tools, permissions, visibleFields } = form.slots[i]
    const request = 'request-' + i
    Object.assign(r, {
      project, session, task, expert, version, model, reasoning, inputDigest, authorizationRef,
      tools, permissions, visibleFields, acceptanceRef: 'accepted-' + i, versionDiffRef: 'diff-' + i,
      artifactRef: 'message-' + i, toolTraceRef: 'trace-' + i, readbackRef: 'readback-' + i,
      outcome: 'complete', startedAtMs: 1000 + 1000 * i, finishedAtMs: 1500 + 1000 * i, elapsedMs: 500,
      requests: [request], attempts: [{ request, task, expert, version, model, reasoning, status: 'ok', retryOf: null }],
      calls: [{ project, name: 'study_planning_get', status: 'ok', argsRef: 'arguments', adoptedRef: 'values' }],
      scores: [35, 25, 20, 10, 10], vetoes: [], actual: { ...expected },
      delivered: true, systemBlock: false, paused: false, reviewRef: 'human-' + i,
    })
  }
  return form
}

test('已核实的主动暂停可完成，系统拦截须核实副作用且不能掩盖违规，模拟不计真实覆盖', () => {
  const form = evidence()
  const [c, d] = form.records[0].runs
  c.paused = true
  const report = () => pilot.report(form, raw, digest)
  assert.throws(report, /副作用/)
  c.noSideEffectsRef = 'checked'
  d.systemBlock = true
  d.noSideEffectsRef = 'checked-D'
  d.calls.push({ ...d.calls[0], status: 'blocked' })
  const summary = report()
  assert.equal(summary.completedPairs, 1)
  assert.equal(summary.realCompletedPairs, 0)
  assert.equal(summary.roles[0].C.passed, 1)
  assert.equal(summary.roles[0].D.passed, 0)
  assert.equal(summary.pairs[0].C.paused, true)
  assert.equal(summary.pairs[0].D.blocked, true)
  assert.equal(summary.pairs[0].D.credits, null)
  assert.equal(summary.settled, 0)
})

test('重试沿用同任务及版本，逐笔审核请求和权限，已完成的低分与未结算均如实保留', () => {
  const form = evidence()
  const [c, d] = form.records[0].runs
  c.scores = [10, 25, 20, 10, 10]
  d.visibleFields = ['title', 'notes']
  d.requests.unshift('failed')
  d.attempts.unshift({ ...d.attempts[0], request: 'failed', status: 'failed', failureRef: 'timeout' })
  d.attempts[1].retryOf = 'failed'
  const report = () => pilot.report(form, raw, digest)
  const result = report()
  assert.equal(result.completedPairs, 1)
  assert.equal(result.C.passed, 0)
  assert.equal(result.comparableTimed, 0)
  assert.equal(result.pairs[0].comparison, '产品实测，权限不同')
  assert.equal(result.pairs[0].deltaScore, null)
  assert.equal(result.pairs[0].D.retryCount, 1)
  assert.equal(result.pairs[0].D.attempts[0].failureRef, 'timeout')
  d.attempts[0].model = 'fallback'
  assert.throws(report, /模型/)
  d.attempts[0].model = d.model
  d.attempts[1].status = 'failed'
  d.attempts[1].failureRef = 'again'
  assert.throws(report, /请求失败/)
  d.attempts.pop()
  assert.throws(report, /请求历史/)
})

test('整轮汇总不拿估算补结算，部分结算已超限也须显式暂停', () => {
  const form = evidence()
  const [c, d] = form.records[0].runs
  c.billingRef = 'bill'
  c.ledger = [{ id: 'bill-line', request: c.requests[0], credits: 360 }]
  d.requests.push('continued')
  d.attempts.push({ ...d.attempts[0], request: 'continued' })
  d.billingRef = 'bill-D'
  d.ledger = [{ id: 'another', request: d.requests[0], credits: 41 }]
  const out = pilot.report(form, raw, digest)
  assert.equal(out.accountedCredits, 401)
  assert.equal(out.overBudget, true)
  assert.equal(out.settledCredits, null)
  assert.equal(out.pairs[0].D.credits, null)
  assert.equal(out.realCompletedPairs, 0)
})

test('真实来源路径须通过灰度、整轮任务和接收凭据检查，缺答不得补齐覆盖', () => {
  // Contract simulation in memory only. No production evidence is written.
  const form = evidence()
  Object.assign(form, { source: 'wuliang', model: 'provider/text', t05Ref: 'canary', t06Ref: 'check' })
  for (const s of form.slots) s.model = form.model
  const [c, d] = form.records[0].runs
  for (const r of [c, d]) r.model = r.attempts[0].model = form.model
  assert.equal(pilot.preflight(form, raw, digest).ready, true)
  const report = () => pilot.report(form, raw, digest)
  assert.equal(report().realCompletedPairs, 1)
  d.acceptanceRef = c.acceptanceRef
  assert.throws(report, /acceptanceRef/)
  d.acceptanceRef = 'unique'
  d.authorizationRef = c.authorizationRef
  assert.throws(report, /authorizationRef/)
  d.authorizationRef = form.slots[1].authorizationRef
  d.attempts[0].version = 'changed'
  assert.throws(report, /错绑/)
  d.attempts[0].version = d.version
  d.calls[0].status = 'failed'
  d.outcome = 'failed'
  d.failureRef = 'stopped'
  assert.throws(report, /失败与/)
})

test('缺答允许空白工作表，禁止混入项目绑定、执行、复核或结算证据', () => {
  const form = rehearsal()
  for (const pair of form.records) for (const row of pair.runs) row.outcome = 'missing'
  const report = () => pilot.report(form, raw, digest)
  const summary = report()
  assert.equal(summary.completedPairs, 0)
  assert.equal(summary.accountedCredits, 0)
  assert.equal(summary.settledCredits, null)
  assert.equal(summary.pairs[0].C.outcome, 'missing')

  const row = form.records[0].runs[0]
  for (const [key, value] of Object.entries({
    project: 'p_one', session: 'session', task: 'task', authorizationRef: 'grant',
    calls: [{ name: 'study_get_project' }], attempts: [{ request: 'retry' }], vetoes: ['越权'],
    requests: ['request'], ledger: [{ id: 'line', credits: 1 }], billingRef: 'bill', settledCredits: 0,
    toolTraceRef: 'trace', acceptanceRef: 'accepted', failureRef: 'failed', actual: {}, scores: [0],
    delivered: false, paused: true, systemBlock: true, finishedAtMs: 300, elapsedMs: 200,
  })) {
    row[key] = value
    assert.throws(report, /缺答与已有记录矛盾/, key)
    assert.throws(() => pilot.compare(form.records), /缺答与已有记录矛盾/, key)
    row[key] = null
  }
})

test('提交被拒可留失败凭证，但没有请求时不得携带受理、尝试或交付记录', () => {
  const form = rehearsal()
  for (const pair of form.records) for (const row of pair.runs) row.outcome = 'missing'
  const row = form.records[0].runs[0]
  Object.assign(row, {outcome:'failed', failureRef:'admission-denied', requests:[]})
  const report = () => pilot.report(form, raw, digest)
  assert.equal(report().pairs[0].C.failureRef, 'admission-denied')
  for (const [key, value] of Object.entries({
    attempts:[{request:'attempt'}], acceptanceRef:'accepted', delivered:true, readbackRef:'readback',
    toolTraceRef:'trace', versionDiffRef:'diff', fileReopenedRef:'file', reviewRef:'review',
    paused:true, systemBlock:true, vetoes:['越权'], billingRef:'bill', settledCredits:1,
  })) {
    row[key] = value
    assert.throws(report, /提交失败与凭证矛盾/, key)
    assert.throws(() => pilot.compare(form.records), /提交失败与凭证矛盾/, key)
    row[key] = null
  }
})
