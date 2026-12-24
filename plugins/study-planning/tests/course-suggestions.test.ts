import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { registerTsx } from './load-tsx.ts'

test('课程修改卡区分保护与随批暂停的字段，原值、建议、理由和缩小范围操作同时可见', async () => {
  const hook = registerTsx()
  const { SuggestionCard } = await import('../src/client/stages/CourseSuggestions.tsx')
  hook.deregister()
  const draft = { taskId: 'task', version: '1', baseRevision: 2, expiresAt: Date.now() + 10000, reason: '增加观察时间',
    changes: [
      { id: '1', title: '观鸟', label: '结束时间', restriction: 'manual' as const, original: '10:00', proposed: '10:20' },
      { id: '2', title: '观鸟', label: '学习目标', original: null, proposed: '记录三种候鸟' },
    ] }
  const html = renderToStaticMarkup(createElement(SuggestionCard, { draft, busy: false, onDecision: () => {} }))
  assert.match(html, /观鸟.*结束时间.*人工修改.*10:00.*10:20/)
  assert.match(html, /学习目标.*未受限.*记录三种候鸟/)
  for (const text of ['增加观察时间', '采纳所选', '全部采纳', '拒绝整批']) assert.ok(html.includes(text))
})
