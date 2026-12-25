import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { registerTsx } from './load-tsx.ts'

test('课程恢复入口默认收起改动，展开显示原值和未完成的目标', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 604800099 })
  const hook = registerTsx()
  const { DraftCard } = await import('../src/client/stages/Curriculum.tsx')
  hook.deregister()
  const draft = { taskId: 'task', version: '1', baseRevision: 2, editedAt: 100, expiresAt: 604800100,
    day: 1, itemId: 'it_a', original: { objective: '观察鸟类' }, values: { objective: '记录三种候鸟' } }
  const render = (expanded: boolean) => renderToStaticMarkup(createElement(DraftCard, {
    draft, expanded, busy: false, onAction: () => {},
  }))
  assert.doesNotMatch(render(false), /记录三种候鸟/)
  for (const label of ['继续处理', '放弃草稿', '查看差异', '七天']) assert.ok(render(false).includes(label))
  assert.match(render(true), /学习目标.*观察鸟类.*记录三种候鸟/)
  t.mock.timers.tick(1)
  assert.equal(render(true), '', '恰好到期时旧入口与已展开的对比同时失效')
})

test('旧版课程先对照三个值，同字段冲突时不可继续，无关修改可以核对后合并', async () => {
  const hook = registerTsx()
  const { DraftCard } = await import('../src/client/stages/Curriculum.tsx')
  hook.deregister()
  const draft = { taskId: 'task', version: '1', baseRevision: 2, editedAt: Date.now(), expiresAt: Date.now() + 600000,
    day: 1, itemId: 'it_a', original: { objective: '原目标', location: '甲地' }, values: { objective: '私有目标', location: '甲地' } }
  const render = (objective: string) => renderToStaticMarkup(createElement(DraftCard, {
    draft, expanded: true, busy: false, onAction: () => {}, revision: 3,
    item: { itemId: 'it_a', day: 1, kind: 'course', objective, location: '乙地' } as any,
  }))
  assert.match(render('同事目标'), /原目标.*同事目标.*私有目标/)
  assert.doesNotMatch(render('同事目标'), /继续处理|确认合并/)
  assert.match(render('原目标'), /乙地.*确认合并/)
})
