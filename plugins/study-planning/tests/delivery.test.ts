import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { Snapshot, StageView } from '../src/client/api.ts'
import type { StudioCtx } from '../src/client/Studio.tsx'
import { registerTsx } from './load-tsx.ts'

const hook = registerTsx()
const { DeliveryStage, deliveryReason } = await import('../src/client/stages/Delivery.tsx')
hook.deregister()

function fixture() {
  const stage: StageView = { key: 'delivery', label: '质检交付', status: 'awaiting_confirm', confirmedRevision: null, note: null }
  const snap = {
    projectId: 'p_example', budget: { unpricedCount: 0 }, revision: 8, stages: [stage], artifacts: [], proposal: [], budgetItems: [], review: null,
    quality: { checkedRevision: 8, hardPass: true, issues: [], gates: {
      G1: { status: 'pass', blockers: 0, warnings: 0 }, G3: { status: 'pass', blockers: 0, warnings: 0 },
      G2: { status: 'not_run', errors: 0, warnings: 0, suggestions: 0, note: '' },
    } },
  } as unknown as Snapshot
  const reason = () => deliveryReason(snap, stage)
  const html = () => renderToStaticMarkup(createElement(DeliveryStage, { ctx: { snap } as StudioCtx, reason: reason() }))
  return { stage, snap, reason, html }
}

test('过期教学意见不计入系统结果，未执行不显示零条必须改', () => {
  const { snap, html, reason } = fixture()
  assert.match(html(), /未执行/)
  assert.match(html(), /暂无已登记的当前版本/)
  snap.quality.gates.G2.status = 'stale'
  snap.review = { inputRevision: 6, by: 'agent', summary: '请核对目标', issues: [], stale: true, at: 0 }
  assert.match(html(), /教学审查 · 第 6 版/)
  assert.match(html(), /需重新审查/)
  assert.equal(reason(), '')
})

test('系统版本错位、无成果与阻断均有明确原因，安全阻断优先展开', () => {
  const { stage, snap, html, reason } = fixture()
  stage.status = 'not_started'
  assert.match(reason(), /登记/)
  stage.status = 'awaiting_confirm'
  snap.quality.checkedRevision = 7
  assert.match(reason(), /过期/)
  snap.quality.checkedRevision = 8
  snap.quality.hardPass = false
  snap.quality.gates.G3 = { status: 'fail', blockers: 1, warnings: 0 }
  snap.quality.issues.push({ id: 'i', gate: 'G3', severity: 'blocker', stage: 'resources', message: '请核实保险', ref: null })
  assert.match(reason(), /1 个阻断项/)
  assert.match(html(), /data-gate="G3".*?aria-expanded="true".*?请核实保险.*?data-gate="G1"/s)
})

test('沿用正式后端的双手册阻断并明确 ZIP 不含手册', () => {
  const { snap, html, reason } = fixture()
  snap.stages.push({ key: 'handbook', label: '研学手册', status: 'in_progress', confirmedRevision: null, note: null })
  snap.budgetItems = [{}] as Snapshot['budgetItems']
  snap.quality.hardPass = false
  snap.quality.gates.G1 = { status: 'fail', blockers: 2, warnings: 0 }
  snap.quality.issues = ['学生手册', '教师带队手册'].map((label, i) => ({
    id: String(i), gate: 'G1', severity: 'blocker', stage: 'handbook', ref: null, message: '缺当前可交付的' + label,
  }))
  assert.equal(reason(), '请先处理 2 个阻断项')
  const markup = html()
  assert.match(markup, /缺当前可交付的学生手册/)
  assert.match(markup, /缺当前可交付的教师带队手册/)
  assert.match(markup, /去研学手册/)
  assert.match(markup, /方案和预算（ZIP）/)
  assert.match(markup, /不是完整交付包/)
})


test('交付文件包开关关闭时不渲染入口，开启时显示整包下载入口', () => {
  const off = fixture()
  off.snap.deliveryPack = false
  assert.doesNotMatch(off.html(), /交付文件包/)
  assert.doesNotMatch(off.html(), /整包下载/)

  const on = fixture()
  on.snap.deliveryPack = true
  const markup = on.html()
  assert.match(markup, /交付文件包/)
  assert.match(markup, /整包下载（ZIP）/)
  assert.match(markup, /家长版材料不含内部成本/)
})

test('导出入口保留下载，待确认和质检未通过时标注草案，确认后恢复常规名称', () => {
  const { snap, stage, html } = fixture()
  snap.budgetItems = [{}] as Snapshot['budgetItems']
  snap.proposal = [{ section: { stale: false } }] as Snapshot['proposal']
  const draft = html()
  assert.match(draft, /方案和预算（ZIP）.*草案/)
  assert.match(draft, /Word 草案/)
  assert.match(draft, /Excel 草案/)
  assert.match(draft, /CSV 草案/)
  assert.match(draft, /尚未确认交付/)
  stage.status = 'done'
  assert.doesNotMatch(html(), /草案/)
  snap.quality.hardPass = false
  assert.match(html(), /系统检查未通过/)
  snap.quality.hardPass = true
  snap.quality.checkedRevision = snap.revision - 1
  assert.match(html(), /草案/)
})
