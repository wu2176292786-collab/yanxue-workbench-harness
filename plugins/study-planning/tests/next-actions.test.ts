import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { StudioCtx } from '../src/client/Studio.tsx'
import type { LayerReport, NextAction } from '../src/client/api.ts'
import { registerTsx } from './load-tsx.ts'

const ctx = {
  snap: {},
  isCurrent: () => true,
  busy: false,
  patch: async () => true,
  post: async () => true,
  patchArtifact: async () => true,
  refreshSnapshot: () => {},
  askAgent: () => 'draft',
  goto: () => {},
  issuesFor: () => [],
  lastFailure: () => null,
} as unknown as StudioCtx

const actions: NextAction[] = [
  {
    id: 'a1', severity: 'blocker', category: 'requirements',
    title: '距报价还缺 3 项信息：人数、目的地、收费口径', detail: '补齐后才能确认报价。',
    target: { stage: 'requirements', field: 'students' }, impacts: ['报价', '预算'], strong: false,
  },
  {
    id: 'a2', severity: 'warning', category: 'stale',
    title: '方案「课程目标」已过期', detail: '旧版本不会被自动覆盖。',
    target: { stage: 'proposal', artifactId: 'af_1' }, impacts: ['方案', '手册'], strong: true,
  },
  {
    id: 'a3', severity: 'ready', category: 'export',
    title: '研学方案已可导出', detail: '方案模块齐全且没有过期项。',
    target: { stage: 'proposal', file: 'proposal.docx' }, strong: false,
  },
]

const layers: LayerReport[] = [
  { key: 'quote', label: '报价前必填', note: '', done: 2, pending: 1, missing: 3, total: 9, complete: false,
    items: [
      { ref: 'students', label: '学生人数', status: 'missing', detail: '「学生人数」还没填' },
      { ref: 'contact', label: '项目联系人', status: 'done', detail: '「项目联系人」已确认' },
    ] },
  { key: 'resource', label: '资源确认前必填', note: '', done: 1, pending: 0, missing: 2, total: 7, complete: false,
    items: [] },
  { key: 'execution', label: '执行前必填', note: '', done: 0, pending: 2, missing: 0, total: 5, complete: false,
    items: [] },
]

test('行动中心：阻断项排最前，每条带「去处理」直达，强提醒可见', async () => {
  const hook = registerTsx()
  const { NextActions } = await import('../src/client/NextActions.tsx')
  hook.deregister()
  const html = renderToStaticMarkup(createElement(NextActions, { ctx, actions, layers }))
  assert.ok(html.includes('距报价还缺 3 项信息'))
  assert.ok(html.includes('方案「课程目标」已过期'))
  assert.ok(html.includes('研学方案已可导出'))
  assert.equal((html.match(/去处理/g) ?? []).length, 3)
  assert.ok(html.includes('已锁定/已确认，不自动覆盖'))
  assert.ok(html.includes('报价'))
  assert.ok(html.includes('手册'))
  const blockerFirst = html.indexOf('阻断')
  const readyFirst = html.indexOf('可导出')
  assert.ok(blockerFirst >= 0 && readyFirst > blockerFirst)
})

test('分层完成度：缺项与待确认分别显示', async () => {
  const hook = registerTsx()
  const { NextActions } = await import('../src/client/NextActions.tsx')
  hook.deregister()
  const html = renderToStaticMarkup(createElement(NextActions, { ctx, actions: [], layers }))
  assert.ok(html.includes('报价前必填'))
  assert.ok(html.includes('缺 3 项'))
  assert.ok(html.includes('学生人数'))
  assert.ok(html.includes('2/9 已确认'))
})

test('没有动作时不渲染行动中心', async () => {
  const hook = registerTsx()
  const { NextActions } = await import('../src/client/NextActions.tsx')
  hook.deregister()
  const html = renderToStaticMarkup(createElement(NextActions, { ctx, actions: [], layers: [] }))
  assert.equal(html, '')
})
