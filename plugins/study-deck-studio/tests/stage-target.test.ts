import assert from 'node:assert/strict'
import { test } from 'node:test'
import { resolveStageTarget } from '../src/stage-target.ts'
const base = { deckPath:'湿地观察.pptx', totalPages:44, nowMs:100_000 }
const stage = { ...base, follow:true, slideIndex:37, observedAt:99_000, visibleRatio:.72 }

test('明确页码优先，超过 30 页的文件不失去定位', () => {
  assert.deepEqual(resolveStageTarget({...base, stage, explicitPage:43}), {slideIndex:43, source:'explicit'})
  assert.deepEqual(resolveStageTarget({...base, stage}), {slideIndex:37, source:'stage'})
})
test('缺少、暂停、过期、置信不足或另一文稿的视口都不拿来猜页', () => {
  for (const hint of [undefined, {...stage,follow:false}, {...stage,observedAt:10_000}, {...stage,observedAt:101_000}, {...stage,visibleRatio:.24}, {...stage,deckPath:'另一份.pptx'}, {...stage,totalPages:45}]) {
    assert.throws(() => resolveStageTarget({...base,stage:hint}), {code:'stage_page_required'})
  }
})
test('明确但错误的页码不回落到视口，也不夹到末页', () => {
  for (const explicitPage of [0, 1.2, 45, NaN]) assert.throws(() => resolveStageTarget({...base,stage,explicitPage}), {code:'stage_page_out_of_range'})
  assert.throws(() => resolveStageTarget({...base,stage:{...stage,slideIndex:45}}), {code:'stage_page_out_of_range'})
})
