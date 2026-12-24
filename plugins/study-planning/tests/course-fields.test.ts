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
