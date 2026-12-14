import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { registerTsx } from './load-tsx.ts'

const hook = registerTsx()
const { DeliveryStage } = await import('../src/client/stages/Delivery.tsx')
hook.deregister()

test('质检页直接列出缺件、给出返回入口，并注明 ZIP 不含手册', () => {
  const gate = { status: 'pass', blockers: 0, warnings: 0 } as const
  const markup = renderToStaticMarkup(createElement(DeliveryStage, {
    ctx: {
      snap: {
        projectId: 'p_example',
        artifacts: [],
        proposal: [],
        stages: [{ key: 'handbook', label: '研学手册' }],
        budget: { unpricedCount: 0 },
        budgetItems: [{}],
        quality: {
          issues: [{ id: 'G1-1', severity: 'blocker', stage: 'handbook', message: '缺当前可交付的教师带队手册' }],
          gates: { G1: { ...gate, status: 'fail', blockers: 1 }, G2: { status: 'not_run' }, G3: gate },
        },
      },
    } as unknown as Parameters<typeof DeliveryStage>[0]['ctx'],
  }))
  assert.match(markup, /需要处理的问题（1）/)
  assert.match(markup, /缺当前可交付的教师带队手册/)
  assert.match(markup, /去研学手册/)
  assert.match(markup, /方案和预算（ZIP）/)
  assert.match(markup, /不是完整交付包/)
})
