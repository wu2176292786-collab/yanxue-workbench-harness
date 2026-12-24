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
