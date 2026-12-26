import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { StudioCtx } from '../src/client/Studio.tsx'
import { registerTsx } from './load-tsx.ts'

const hooks = registerTsx()
const { CurriculumStage } = await import('../src/client/stages/Curriculum.tsx')
hooks.deregister()

test('课程卡区分草稿来源和人工保护，旧字段也显示需确认的原因', () => {
  const ctx = { issuesFor: () => [], snap: {
    requirements: {}, quality: { issues: [] }, tripDays: 1,
    itinerary: [{ day: 1, itemId: 'it_1', kind: 'course', source: 'agent', title: '观鸟',
      startAt: '09:00', endAt: '10:00', objective: '认识候鸟', activity: '画鸟', assessment: '分组分享',
      fieldSources: { startAt: 'user', activity: 'user', objective: 'agent' } }],
  } } as unknown as StudioCtx
  const html = renderToStaticMarkup(createElement(CurriculumStage, { ctx }))
  assert.match(html, /人工修改.*开始.*教学活动/)
  assert.match(html, /来源不明.*学习评价/)
  assert.doesNotMatch(html, /待采纳|人工修改[^<]*学习目标/)
})

test('转场依据按条目展示，核实不足时阻断，留足时间只解除该项', () => {
  for (const [reason, minutes, expected] of [['原依据已失效', 30, '转场待核实'], [null, 30, '转场阻断'], [null, 20, '转场时间充足']]) {
    const ctx = { issuesFor: () => [], snap: {
      requirements: {}, quality: { issues: [] }, tripDays: 1,
      itinerary: [{ day: 1, itemId: 'it_b', kind: 'course', title: '辨鸟', startAt: '11:20', endAt: '12:00' }],
      transfers: [{ fromId: 'it_a', toId: 'it_b', origin: '甲馆', destination: '乙馆', available: 20, reason,
        evidence: { basis: '车队踏勘', validUntil: '2099-12-31', minutes } }],
    } } as unknown as StudioCtx
    const html = renderToStaticMarkup(createElement(CurriculumStage, { ctx }))
    assert.match(html, new RegExp(String(expected)))
    assert.match(html, /甲馆.*乙馆.*20 分钟.*车队踏勘.*核对车程/)
    assert.doesNotMatch(html, /可正式交付/)
  }
})

test('同场地已留缓冲的步行和茶歇显示为场内步行，不索要依据；无缓冲步行仍提示核对转场', () => {
  const render = (leg: object) => renderToStaticMarkup(createElement(CurriculumStage, { ctx: { issuesFor: () => [], snap: {
    requirements: {}, quality: { issues: [] }, tripDays: 1,
    itinerary: [{ day: 1, itemId: 'it_b', kind: 'course', title: '课间茶歇', startAt: '10:35', endAt: '10:50' }],
    transfers: [{ fromId: 'it_a', toId: 'it_b', origin: '基地·古桥观察区', destination: '基地·休息区', available: 5,
      mode: 'walk', byVehicle: false, localBuffered: true, reason: null, ...leg }],
  } } as unknown as StudioCtx }))
  const buffered = render({})
  assert.match(buffered, /场内步行 · 已留缓冲/)
  assert.match(buffered, /同场地内步行.*已预留 5 分钟.*无需车队证明/)
  assert.doesNotMatch(buffered, /转场待核实|转场阻断|转场时间充足|核对转场|核对车程|请核实后再正式交付/)
  const gap = render({ available: 0, localBuffered: false, reason: '缺少转场依据，场内步行可用实走时间和带队人核实记录' })
  assert.match(gap, /转场待核实/)
  assert.match(gap, /可用 0 分钟.*场内步行.*请核实后再正式交付/)
  assert.match(gap, /核对转场/)
  assert.doesNotMatch(gap, /核对车程|场内步行 · 已留缓冲|转场阻断/)
})

test('课程卡显示待处理申请与操作记录，按服务端授权提供处理按钮', () => {
  const show = (canUnlock: boolean, status: string) => renderToStaticMarkup(createElement(CurriculumStage, { ctx: {
    issuesFor: () => [], snap: { requirements: {}, quality: { issues: [] }, tripDays: 1,
      itinerary: [{ day: 1, itemId: 'it_1', kind: 'course', title: '观鸟' }],
      courseLocks: { it_1: { status, canUnlock, history: [{ actor: 'agent', by: 'user:abc', at: 1777000000000, action: 'request' }] } },
    },
  } as unknown as StudioCtx }))
  assert.match(show(true, 'pending'), /解锁申请待处理.*同意解锁.*拒绝申请.*锁定记录.*专家.*user:abc.*申请解锁/)
  assert.doesNotMatch(show(false, 'pending'), /同意解锁|拒绝申请/)
  assert.match(show(true, 'rejected'), /申请已拒绝/)
  assert.match(show(false, 'unlocked'), /整课已解锁/)
})

test('课程卡显示场馆同场人数、实际容量、独立档期及核实入口', () => {
  for (const [capacity, availability, expected, conflictingLimits] of [
    [null, 'unknown', '容量待核实'], [80, 'confirmed', '容量不足'], [120, 'pending', '容量满足'],
    [120, 'confirmed', '容量依据不一致', true], [80, 'confirmed', '容量不足', true],
  ]) {
    const ctx = { issuesFor: () => [], snap: { requirements: {}, quality: { issues: [] }, tripDays: 1,
      itinerary: [{ day: 1, itemId: 'it_b', kind: 'course', title: '辨鸟', startAt: '11:20', endAt: '12:00',
        groupId: '甲', groupEvidence: '轮转表', groupSize: 60 }],
      venues: [{ itemId: 'it_b', name: '候鸟馆', date: '2027-04-12', attending: 120, capacity, availability, conflictingLimits }],
    } } as unknown as StudioCtx
    const html = renderToStaticMarkup(createElement(CurriculumStage, { ctx }))
    assert.match(html, /甲.*60 人.*候鸟馆.*120 人/)
    assert.ok(html.includes(String(expected)))
    assert.ok(html.includes(availability === 'confirmed' ? '档期已确认' : '档期待核实'))
    assert.match(html, /核对场馆/)
    assert.doesNotMatch(html, /可正式交付/)
  }
})
