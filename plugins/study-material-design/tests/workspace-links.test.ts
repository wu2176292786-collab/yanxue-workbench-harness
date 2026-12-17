import test from 'node:test'
import assert from 'node:assert/strict'
import { linkExclusive, findOwner } from '../src/workspace-links.ts'

test('排他关联：对话从其他项目的关联里被摘掉', () => {
  const links = {
    p_old: ['session-a', 'session-b'],
    p_other: ['session-c'],
  }
  const next = linkExclusive(links, 'p_new', 'session-a')
  assert.deepEqual(next.p_old, ['session-b'])
  assert.deepEqual(next.p_new, ['session-a'])
  assert.deepEqual(next.p_other, ['session-c'])
})

test('排他关联：空出来的项目整条删除，不留空数组', () => {
  const next = linkExclusive({ p_old: ['session-a'] }, 'p_new', 'session-a')
  assert.equal('p_old' in next, false)
  assert.deepEqual(next.p_new, ['session-a'])
})

test('排他关联：重复记录幂等，最近的排在最前且不重复', () => {
  let links = linkExclusive({}, 'p_a', 'session-a')
  links = linkExclusive(links, 'p_a', 'session-b')
  links = linkExclusive(links, 'p_a', 'session-a')
  assert.deepEqual(links.p_a, ['session-a', 'session-b'])
})

test('反查归属：首位命中优先于中间命中', () => {
  const links = {
    p_a: ['session-x', 'session-a'],
    p_b: ['session-a'],
  }
  // session-a 在 p_a 中间、在 p_b 首位——首位胜
  assert.equal(findOwner(links, 'session-a'), 'p_b')
  assert.equal(findOwner(links, 'session-x'), 'p_a')
})

test('反查归属：多个首位平局时偏向当前项目', () => {
  const links = {
    p_bohai: ['session-a'],
    p_tianjin: ['session-a'],
  }
  // 两个项目首位都是同一对话（存量污染）——当前在看谁就保持谁
  assert.equal(findOwner(links, 'session-a', 'p_tianjin'), 'p_tianjin')
  assert.equal(findOwner(links, 'session-a', 'p_bohai'), 'p_bohai')
})

test('反查归属：完全没关联时返回 undefined', () => {
  assert.equal(findOwner({ p_a: ['session-b'] }, 'session-a'), undefined)
  assert.equal(findOwner({}, 'session-a'), undefined)
})

test('端到端语义：读取参考项目不再产生归属（配合 host 移除 study_get_project 的 linkSession）', () => {
  // 创建天津小学 → 归属天津小学；此后不发生任何「读取即关联」，
  // 反查永远命中天津小学。
  let links = linkExclusive({}, 'p_tianjin', 'session-a')
  assert.equal(findOwner(links, 'session-a'), 'p_tianjin')
  // 用户在工作室显式切换到渤海湾（workspace-focus 带 sessionId）→ 归属被抢走
  links = linkExclusive(links, 'p_bohai', 'session-a')
  assert.equal(findOwner(links, 'session-a'), 'p_bohai')
  assert.deepEqual(Object.keys(links), ['p_bohai'])
})
