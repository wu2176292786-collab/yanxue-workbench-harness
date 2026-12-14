/** 门槛判定本身的测试：不调模型。 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { baselineFrom, gate, markdown } from './gate.mjs'

const item = (over = {}) => ({ task: 't', runs: 3, skipped: 0, checks: { 硬: 3, 软: 2 }, must: ['硬'], ...over })
const base = { tasks: { t: { 软: 0.33 } } }

test('硬规则少过一次就算退步；软指标不低于基线就过', () => {
  assert.equal(gate([item()], base).ok, true)
  const hard = gate([item({ checks: { 硬: 2, 软: 3 } })], base)
  assert.equal(hard.ok, false)
  assert.match(hard.problems[0], /硬规则「硬」只过了 2\/3 次/)
  const soft = gate([item({ checks: { 硬: 3, 软: 0 } })], base)
  assert.match(soft.problems[0], /「软」通过率 0\/3，低于基线 33%/)
  assert.equal(gate([item({ checks: { 硬: 3, 软: 1 } })], base).ok, true, '1/3 和基线 0.33 算相等')
})

test('没跑成的不算 Agent 的错，但太多或一次都没跑成，这次评测不可信', () => {
  assert.equal(gate([item({ runs: 2, skipped: 1, checks: { 硬: 2, 软: 2 } })], base).ok, true)
  assert.match(gate([item({ runs: 1, skipped: 2, checks: { 硬: 1, 软: 1 } })], base).problems[0], /2\/3 次没跑成/)
  assert.match(gate([item({ runs: 0, skipped: 3, checks: {} })], base).problems.join(), /一次都没跑成/)
})

test('没有基线的新检查只提示不拦；基线里多出来的也提示', () => {
  const verdict = gate([item({ checks: { 硬: 3, 新: 1 } })], base)
  assert.equal(verdict.ok, true)
  assert.deepEqual(verdict.notes, ['t：「新」还没有基线（这次 1/3）', 't：基线里的「软」这次没有出现（检查项改名或删除后请更新基线）'])
})

test('生成基线：比这次多允许失败一次，硬规则不进基线', () => {
  const made = baselineFrom([item({ checks: { 硬: 3, 软: 3, 弱: 1 } })], { model: 'm', runs: 3 })
  assert.deepEqual(made.tasks, { t: { 软: 0.66, 弱: 0 } })
  assert.equal(gate([item({ checks: { 硬: 3, 软: 2, 弱: 0 } })], made).ok, true)
  assert.equal(gate([item({ checks: { 硬: 3, 软: 1, 弱: 0 } })], made).ok, false)
})

test('结果表写清楚哪条没全过、是不是硬规则', () => {
  const summary = [item({ checks: { 硬: 2, 软: 2 } })]
  const text = markdown(summary, gate(summary, base), { model: 'm', runs: 3 })
  assert.match(text, /结果：有退步/)
  assert.match(text, /\| t \| 3 \| 0 \| 硬（2\/3，硬规则）；软（2\/3） \|/)
})
