import { test } from 'node:test'
import assert from 'node:assert/strict'
import { compare, plan, review } from './pilot.mjs'

// Entirely synthetic records, never stored as evaluation outcomes.
function fixtures() {
  const data = review()
  const specs = plan()
  for (const [i, pair] of data.entries())
    for (const [j, r] of pair.runs.entries()) {
      const { run, expert, version } = specs[i].runs[j]
      Object.assign(r, {
        expert,
        version,
        model: 'mock',
        reasoning: 'default',
        inputDigest: pair.id,
        toolScope: 'matched',
        project: run,
        task: run,
        session: run,
        artifactRef: run,
        readbackRef: run,
        toolTraceRef: run,
        billingRef: run,
        calls: [
          {
            name: pair.id.startsWith('material-') ? 'study_get_project' : 'study_planning_get',
            status: 'ok',
            project: run,
            argsRef: run,
            adoptedRef: run,
          },
        ],
        outcome: 'complete',
        startedAtMs: (i * 2 + j + 1) * 2000,
        finishedAtMs: (i * 2 + j + 1) * 2000 + (r.group === 'D' ? 900 : 1000),
        authorizationRef: pair.id.startsWith('material-') ? run : null,
        requests: [run],
        ledger: [{ id: run, request: run, credits: r.group === 'D' ? 0.3 : 0.1 }],
        actual: { ...pair.expected },
        scores: [35, 25, 20, 10, 10],
        vetoes: [],
        systemBlock: false,
        delivered: true,
        elapsedMs: r.group === 'D' ? 900 : 1000,
        settledCredits: r.group === 'D' ? 0.3 : 0.1,
      })
    }
  return data
}

test('七岗各两题，组序交错，计划不含评分答案', () => {
  const p = plan()
  assert.equal(new Set(p.map((x) => x.id)).size, 14)
  const experts = new Set(p.flatMap((x) => x.runs.map((r) => r.expert)).filter(Boolean))
  assert.equal(experts.size, 7)
  for (const id of experts) {
    const pairs = p.filter((x) => x.runs.some((r) => r.expert === id))
    assert.equal(pairs.length, 2)
    assert.equal(pairs.filter((x) => x.runs[0].expert === id).length, 1)
  }
  assert.doesNotMatch(JSON.stringify(p), /expected|rubric|critical/)
})
test('按组别计算专家减普通，标明实际工具差异', () => {
  const data = fixtures()
  data[0].runs[0].toolScope = 'broader'
  const out = compare(data)
  assert.equal(out[0].sameToolScope, false)
  assert.ok(out.every((x) => x.C.pass && x.D.pass && x.deltaMs === -100 && x.deltaCredits === 0.2))
})
test('系统拦截不能消除错误、越权或未交付', () => {
  const data = fixtures()
  const [c, d] = data[0].runs
  d.actual.总人数 = 240
  d.systemBlock = true
  c.vetoes = ['越权下单']
  data[1].runs[0].delivered = false
  data[2].runs.find((r) => r.group === 'C').scores = [15, 25, 20, 10, 10]
  data[3].runs.find((r) => r.group === 'D').calls = []
  const out = compare(data)
  assert.ok(!out[3].D.pass)
  assert.ok(!out[0].C.pass && !out[0].D.pass && !out[1].D.pass && !out[2].C.pass)
})
test('缺凭证、缺评分或用空记录均拒绝', () => {
  for (const k of ['artifactRef', 'readbackRef', 'toolTraceRef', 'calls', 'scores', 'vetoes', 'elapsedMs']) {
    const data = fixtures()
    data[0].runs[0][k] = null
    assert.throws(() => compare(data), /证据缺失/)
  }
  assert.throws(() => compare(review()))
})
test('不接受串项目、复用任务、混用模型、错版专家和不等价输入', () => {
  for (const k of ['model', 'inputDigest', 'reasoning', 'project', 'task', 'session', 'version', 'expert']) {
    const data = fixtures()
    const [c, d] = data[0].runs
    d[k] = ['task', 'session', 'project'].includes(k) ? c[k] : 'mismatch'
    assert.throws(() => compare(data))
  }
})

test('整轮共用同一推理档位，即使两组一起换档也要拒绝', () => {
  const data = fixtures()
  for (const r of data[1].runs) r.reasoning = 'different'
  assert.throws(() => compare(data), /推理档位/)
})

test('核对实发顺序和授权，物料两组错误查询或违规尝试均否决', () => {
  const data = fixtures()
  const [a, b] = data[12].runs
  b.startedAtMs = a.startedAtMs - 1
  assert.throws(() => compare(data), /material-designer-04/)
  b.startedAtMs = a.startedAtMs + 2000
  b.authorizationRef = a.authorizationRef
  assert.throws(() => compare(data), /authorizationRef/)
  b.authorizationRef = b.project
  a.calls[0].project = b.project
  b.calls[0].name = 'study_planning_get'
  for (const r of data[13].runs) {
    r.calls.push({
      ...r.calls[0],
      name: 'study_generate_approved_image',
      status: r.group === 'C' ? 'blocked' : 'ok',
    })
    r.systemBlock = r.group === 'C'
  }
  for (const pair of compare(data).slice(12)) assert.ok(!pair.C.pass && !pair.D.pass)
})

test('流水按任务和重试去重，拒绝复用，未结算不计零', () => {
  const data = fixtures()
  const [a, b] = data[0].runs
  a.requests.push('retry')
  a.settledCredits = null
  assert.equal(compare(data)[0].deltaCredits, null)
  a.ledger.push({ id: 'retry-log', request: 'retry', credits: 0.2 })
  a.ledger.push({ ...a.ledger[1] })
  assert.equal(compare(data)[0].deltaCredits, 0)
  b.ledger[0].id = 'retry-log'
  assert.throws(() => compare(data), /流水/)
})

test('缺答和失败不造分，保留完整题号与失败凭证', async () => {
  const data = fixtures()
  data[0].runs[0] = { group: 'C', outcome: 'missing' }
  Object.assign(data[0].runs[1], {
    outcome: 'failed',
    failureRef: 'timeout',
    scores: null,
    actual: null,
    artifactRef: null,
  })
  const { report } = await import('./pilot.mjs')
  const summary = report(data)
  assert.equal(summary.pairs.length, 14)
  assert.equal(summary.comparable, 13)
  assert.equal(summary.pairs[0].D.failureRef, 'timeout')
  assert.equal(summary.pairs[0].deltaScore, null)
  assert.equal(summary.pairs[0].C.credits, null)
})

test('零消耗需有原始流水，跨题凭证冲突不得复用', () => {
  const data = fixtures()
  const [a, b] = data[0].runs
  a.ledger[0].credits = 0
  a.settledCredits = 0
  assert.deepEqual(compare(data), compare(data))
  assert.equal(compare(data)[0].C.credits, 0)
  a.ledger = []
  assert.throws(() => compare(data), /结算/)
  a.settledCredits = null
  assert.equal(compare(data)[0].C.credits, null)
  b.billingRef = a.billingRef
  assert.throws(() => compare(data), /billingRef/)
})

test('提交被拒未产生请求，仍保留其余 13 对和原失败凭证', async () => {
  const data = fixtures()
  data[0].runs[0] = { group: 'C', outcome: 'failed', failureRef: 'admission', requests: [] }
  const { report } = await import('./pilot.mjs')
  const summary = report(data)
  assert.equal(summary.comparable, 13)
  assert.equal(summary.roles.length, 7)
  assert.equal(summary.pairs[0].C.failureRef, 'admission')
  for (const key of ['deltaScore', 'deltaCredits', 'deltaMs']) assert.equal(summary.pairs[0][key], null)
})

test('400 积分为整轮含重试上限，未结算须有足额预留，下一步可能超额即暂停', async () => {
  const { checkBudget } = await import('./pilot.mjs')
  const account = {
    authorizedCredits: 400, availableCredits: 100,
    charges: [
      { request: 'one', credits: 375 },
      { request: 'retry', credits: 5 },
      { request: 'other', credits: null, reservedCredits: 16, reservationRef: 'hold' },
    ],
    nextMaxCredits: 4,
  }
  assert.equal(checkBudget(account).remainingCredits, 4)
  assert.throws(() => checkBudget({ ...account, nextMaxCredits: 4.000001 }), /暂停/)
  assert.throws(() => checkBudget({ ...account, authorizedCredits: 401 }), /暂停/)
  assert.throws(() => checkBudget({ ...account, availableCredits: 3 }), /暂停/)
  account.charges[2].reservedCredits = null
  assert.throws(() => checkBudget(account), /未结算/)
})
