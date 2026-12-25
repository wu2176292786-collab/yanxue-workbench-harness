import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { registerTsx } from './load-tsx.ts'

test('课程修改卡区分保护与随批暂停的字段，原值、建议、理由和缩小范围操作同时可见', async () => {
  const hook = registerTsx()
  const { SuggestionCard } = await import('../src/client/stages/CourseSuggestions.tsx')
  hook.deregister()
  const draft = { taskId: 'task', version: '1', baseRevision: 2, reviewRevision: 2, expiresAt: Date.now() + 10000, reason: '增加观察时间',
    changes: [
      { id: '1', title: '观鸟', label: '结束时间', restriction: 'manual' as const, original: '10:00', proposed: '10:20' },
      { id: '2', title: '观鸟', label: '学习目标', original: null, proposed: '记录三种候鸟' },
    ] }
  const html = renderToStaticMarkup(createElement(SuggestionCard, { draft, projectId: 'p_1', busy: false, onDecision: () => {} }))
  assert.match(html, /观鸟.*结束时间.*人工修改.*10:00.*10:20/)
  assert.match(html, /学习目标.*未受限.*记录三种候鸟/)
  for (const text of ['增加观察时间', '采纳所选', '全部采纳', '拒绝整批']) assert.ok(html.includes(text))
})

test('冲突卡同时显示三值，禁止直接全部采纳，可退出核对', async () => {
  const hook = registerTsx()
  const { SuggestionCard } = await import('../src/client/stages/CourseSuggestions.tsx')
  hook.deregister()
  const draft = { taskId: 'task', version: '1', baseRevision: 2, reviewRevision: 4,
    expiresAt: Date.now() + 10000, reason: '错峰',
    changes: [{ id: '2', title: '观鸟', label: '开始时间', original: '09:00', proposed: '09:30', current: '10:00', conflict: true }] }
  const html = renderToStaticMarkup(createElement(SuggestionCard, { draft, projectId: 'p_1', busy: false, onDecision: () => {} }))
  assert.match(html, /第 4 版.*原内容.*09:00.*当前值.*10:00.*专家建议.*09:30/)
  assert.match(html, /重新核对/)
  assert.match(html, /退出核对/)
  assert.match(html, /<button[^>]*disabled[^>]*>全部采纳/)
})

test('锁定课程不能全部采纳，改选可处理项和整表试算需用户主动操作', async () => {
  const hook = registerTsx()
  const { SuggestionCard } = await import('../src/client/stages/CourseSuggestions.tsx')
  hook.deregister()
  const draft = { taskId: 'task', version: '1', baseRevision: 5, reviewRevision: 5,
    expiresAt: Date.now() + 10000, reason: '记录物候',
    changes: Array.from({ length: 10 }, (_, i) => ({ id: String(i), itemId: 'it_' + i, title: '观察课' + i,
      label: '学习目标', restriction: i >= 8 ? 'locked' as const : undefined, original: null, proposed: '记录叶片' })) }
  const html = renderToStaticMarkup(createElement(SuggestionCard, { draft, projectId: 'p_1', busy: false, onDecision: () => {} }))
  assert.match(html, /观察课8.*整课已锁定.*观察课9.*整课已锁定/)
  assert.match(html, /改选未锁定课程（8 节）/)
  assert.match(html, /<button[^>]*disabled[^>]*>试算所选/)
  assert.match(html, /<button[^>]*disabled[^>]*>全部采纳/)
  assert.doesNotMatch(html, /checked=""/)
})

test('共享专家建议只展示理由、原值与改动，接收方没有采纳或转分享操作', async () => {
  const hook = registerTsx()
  const { SharedSuggestionDiff } = await import('../src/client/stages/DraftSharing.tsx')
  hook.deregister()
  const draft = { taskId: 't', reason: '留出观察时间', expiresAt: Date.now() + 60000, changes: [
    { title: '观鸟', label: '结束时间', original: '10:00', proposed: '10:30' },
  ] }
  const html = renderToStaticMarkup(createElement(SharedSuggestionDiff, { draft }))
  assert.match(html, /留出观察时间.*观鸟.*结束时间.*10:00.*10:30/)
  assert.doesNotMatch(html, /button|input|采纳|拒绝|分享草稿/)
})
