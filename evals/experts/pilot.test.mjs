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
        calls: [{ name: 'study_planning_get', status: 'ok' }],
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
test('缺凭证、未结算、缺评分或用空记录均拒绝', () => {
  for (const k of [
    'artifactRef',
    'readbackRef',
    'toolTraceRef',
    'calls',
    'scores',
    'vetoes',
    'elapsedMs',
    'settledCredits',
    'billingRef',
  ]) {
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
