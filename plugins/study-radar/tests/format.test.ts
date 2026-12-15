import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fmtBudget, fmtDateTime } from '../src/client/format.ts'

test('万元只清理小数尾零，保留到分', () => {
  for (const [value, formatted] of [
    [1000000, '100 万元'], [1000100, '100.01 万元'], [1099800, '109.98 万元'],
    [1999000, '199.9 万元'], [2000000.01, '200.000001 万元'], [0, '0 元'],
  ] as const) assert.equal(fmtBudget(value), formatted)
})
test('跨 UTC 日期仍按北京时间显示', () => {
  assert.match(fmtDateTime('2026-12-07T17:30:00Z'), /12.*8.*01:30/)
})
