/** 界面侧纯函数：导入行的有效处理方式、提交前汇总计数、默认标签与入口动作。 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { decisionOptions, effectiveDecision, takeEntry } from '../src/client/format.ts'

const row = (over: any = {}) => ({ duplicate: null, issues: [] as { level: string }[], ...over })
const plan = (rows: any[], chosen: Record<string, any> = {}) => rows.reduce((acc, r) => { acc[effectiveDecision(r, chosen[String(r.rowNo)] ?? r.decision)]++; return acc }, { create: 0, update: 0, skip: 0 } as Record<string, number>)

test('有错误的行只能跳过，即使后端默认给的是新增', () => {
  const bad = row({ issues: [{ level: 'error' }, { level: 'warning' }], decision: 'create' })
  assert.deepEqual(decisionOptions(bad), ['skip'])
  assert.equal(effectiveDecision(bad, 'create'), 'skip')
  assert.equal(effectiveDecision(bad, undefined), 'skip')
})

test('没有重复的行默认新增，可改成跳过；重复的行默认跳过，可改成更新', () => {
  const fresh = row({ decision: 'create' })
  assert.equal(effectiveDecision(fresh, undefined), 'create')
  assert.equal(effectiveDecision(fresh, 'skip'), 'skip')
  assert.equal(effectiveDecision(fresh, 'update'), 'create', '不允许的方式回落到第一项')
  const dup = row({ duplicate: { kind: 'quote' }, decision: 'skip' })
  assert.equal(effectiveDecision(dup, undefined), 'skip', '重复的行没选时保持默认跳过，不会变成更新')
  assert.equal(effectiveDecision(dup, null), 'skip')
  assert.equal(effectiveDecision(dup, 'update'), 'update')
  const wrongDefault = row({ duplicate: { kind: 'supplier' }, decision: 'create' })
  assert.equal(effectiveDecision(wrongDefault, undefined), 'update', '默认方式不允许时回落到允许的第一项')
})

test('提交前的汇总：新增 3 行、跳过 2 行（1 行重复、1 行有错误）', () => {
  const rows = [
    row({ rowNo: 2, decision: 'create' }),
    row({ rowNo: 3, decision: 'create' }),
    row({ rowNo: 4, duplicate: { kind: 'quote' }, decision: 'skip' }),
    row({ rowNo: 5, issues: [{ level: 'error' }], decision: 'create' }),
    row({ rowNo: 6, issues: [{ level: 'warning' }], decision: 'create' }),
  ]
  assert.deepEqual(plan(rows), { create: 3, update: 0, skip: 2 })
  assert.deepEqual(plan(rows, { 4: 'update' }), { create: 3, update: 1, skip: 1 })
})

test('入口卡片写下的默认标签和动作，读后删除；值不对时回落', () => {
  const data = new Map<string, string>([['yx:context-tab', 'profile'], ['yx:context-action', 'upload-reference']])
  const storage = { getItem: (k: string) => data.get(k) ?? null, removeItem: (k: string) => { data.delete(k) } } as any
  // 有动作时以动作对应的标签为准（上传参考方案 → 参考库）。
  assert.deepEqual(takeEntry(storage), { tab: 'references', action: 'upload-reference' })
  assert.equal(data.size, 0)
  assert.deepEqual(takeEntry(storage), { tab: 'suppliers', action: null })
  data.set('yx:context-tab', 'profile')
  assert.deepEqual(takeEntry(storage), { tab: 'profile', action: null })
  data.set('yx:context-tab', '不存在的标签')
  assert.deepEqual(takeEntry(storage), { tab: 'suppliers', action: null })
  assert.deepEqual(takeEntry(null), { tab: 'suppliers', action: null })
})
