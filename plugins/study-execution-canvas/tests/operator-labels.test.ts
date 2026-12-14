import assert from 'node:assert/strict'
import { test } from 'node:test'
import { toolMeta } from '../src/shared/catalog.ts'

test('手册和方案操作显示中文用途，未知操作不显示内部标识', () => {
  assert.equal(toolMeta('study_generate_handbook_deck').label, '导出项目手册演示文稿')
  assert.equal(toolMeta('study_generate_proposal_deck').label, '导出方案演示文稿')
  assert.equal(toolMeta('study_inspect_slide').verb, '检查文字和排版')
  assert.equal(toolMeta('some_internal_tool').label, '其他操作')
  assert.doesNotMatch(toolMeta('some_internal_tool').verb, /some_internal_tool/)
})

test('候选核对与项目手册排版显示在正确阶段，避免误报已记账或通过审核', () => {
  const suggestion = toolMeta('study_planning_suggest')
  assert.equal(suggestion.label, '提请核对需求和报价')
  assert.equal(suggestion.stage, 'plan')
  assert.match(suggestion.verb, /不直接改表/)
  const document = toolMeta('study_make_handbook_document')
  assert.equal(document.label, '制作项目手册文档')
  assert.equal(document.stage, 'generate')
  assert.match(document.verb, /Word 或 PDF/)
})
