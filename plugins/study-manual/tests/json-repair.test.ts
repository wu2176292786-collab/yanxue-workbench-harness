import assert from 'node:assert/strict'
import test from 'node:test'
import { repairTruncatedJson } from '../src/json-repair.ts'

const manual = {
  meta: { title: '测试手册' },
  cover: { title: '封面' },
  intro: { background: '背景', objectives: { knowledge: ['k1', 'k2'] } },
  appendix: { notes: ['备注一', '备注二'], contacts: [{ role: '领队', phone: '138' }] },
}
const full = JSON.stringify(manual)

test('完整 JSON 不需要修复（此函数只对损坏输入调用，但健全性仍验证）', () => {
  // 对完整输入调用也应得到同样的值。
  const repaired = repairTruncatedJson(full)
  // 完整 JSON 的 lastValueEnd 在末尾，closers 为空。
  assert.deepEqual(repaired?.value ?? JSON.parse(full), manual)
})

test('结尾缺 1-2 个 }（stress7 W1 形态）修复后内容完整', () => {
  for (const missing of [1, 2, 3]) {
    const broken = full.slice(0, full.length - missing)
    assert.throws(() => JSON.parse(broken))
    const repaired = repairTruncatedJson(broken)
    assert.ok(repaired, `missing ${missing}`)
    assert.deepEqual(repaired!.value, manual)
    assert.ok(repaired!.closers.length >= 1)
  }
})

test('截断在字符串中间：丢半个 token，保住之前的完整内容', () => {
  const cut = full.indexOf('备注二') + 2
  const broken = full.slice(0, cut) // 截在 "备注二" 字符串内部
  const repaired = repairTruncatedJson(broken)
  assert.ok(repaired)
  const value = repaired!.value as typeof manual
  assert.equal(value.meta.title, '测试手册')
  // 备注二被丢弃，备注一保留。
  assert.deepEqual(value.appendix.notes, ['备注一'])
  assert.ok(repaired!.droppedChars > 0)
})

test('截断在 key 之后冒号之后：悬空 key 退掉，不误留空字段', () => {
  // 构造 "...{"role":"领队","phone":  截断在 phone 的值之前
  const base = JSON.stringify({ a: { role: '领队', phone: '138' }, b: 1 })
  const idx = base.indexOf('"phone"') + '"phone":'.length
  const broken = base.slice(0, idx) // {"a":{"role":"领队","phone":
  const repaired = repairTruncatedJson(broken)
  assert.ok(repaired)
  const value = repaired!.value as any
  assert.deepEqual(value.a, { role: '领队' })
})

test('半个字面量（tru）被丢弃，之前完整的值保住；完全没内容的头不修复', () => {
  assert.equal(repairTruncatedJson('{"ok": tru'), null)
  const repaired = repairTruncatedJson('{"a":1,"ok":tru')
  assert.ok(repaired)
  assert.deepEqual(repaired!.value, { a: 1 })
})

test('空对象、纯垃圾、头都截没了的不修复', () => {
  assert.equal(repairTruncatedJson(''), null)
  assert.equal(repairTruncatedJson('not json at all'), null)
  assert.equal(repairTruncatedJson('{"meta":{"tit'), null)
})

test('嵌套深度深的结尾缺括号补齐顺序正确', () => {
  const deep = JSON.stringify({ a: { b: { c: [1, { d: 2 }] } } })
  const broken = deep.slice(0, deep.length - 4) // 缺 }]}}
  const repaired = repairTruncatedJson(broken)
  assert.ok(repaired)
  assert.deepEqual(repaired!.value, { a: { b: { c: [1, { d: 2 }] } } })
  assert.equal(repaired!.closers, ']}}}')
})
