import { test } from 'node:test'
import assert from 'node:assert/strict'
import { validateSimpleDoc, SimpleDocValidationError, chineseOrdinal } from '../src/simple-doc-schema.ts'
import { buildSimpleOfficeSpec } from '../src/simple-doc-render.ts'
import { CONTENT_WIDTH_CM } from '../src/render-spec.ts'

const valid = {
  meta: { title: '「青铜文明」一日研学行前通知', organization: '合肥市南门小学', date: '2027 年 5 月 8 日' },
  sections: [
    { heading: '活动安排', paragraphs: ['我校定于 2027 年 5 月 15 日组织研学活动。'] },
    { heading: '需携带物品', lists: [{ items: ['水壶', '书包'] }] },
    { heading: '费用说明', tables: [{ rows: [['项目', '内容'], ['费用', '260 元']] }] },
  ],
  signoff: ['合肥市南门小学', '2027 年 5 月 8 日'],
  attachment: { title: '行前通知回执', signatureLines: ['签名：＿＿＿'] },
}

test('合法文档通过校验', () => {
  const { doc, warnings } = validateSimpleDoc(valid)
  assert.equal(doc.meta.title, valid.meta.title)
  assert.deepEqual(warnings, [])
})

test('包一层 document 自动解开并警告', () => {
  const { warnings } = validateSimpleDoc({ document: valid })
  assert.equal(warnings.length, 1)
  assert.match(warnings[0]!, /多包了一层/)
})

test('字符串化两次被拒绝', () => {
  assert.throws(() => validateSimpleDoc('not json'), SimpleDocValidationError)
})

test('缺 meta.title 打回', () => {
  assert.throws(() => validateSimpleDoc({ meta: {}, sections: valid.sections }), (error: any) => {
    assert.ok(error instanceof SimpleDocValidationError)
    assert.match(error.message, /meta\.title/)
    return true
  })
})

test('章节无内容打回', () => {
  assert.throws(() => validateSimpleDoc({ meta: valid.meta, sections: [{ heading: '空章节' }] }), /没有任何内容/)
})

test('表格列宽合计超限打回', () => {
  const bad = {
    meta: valid.meta,
    sections: [{ heading: 'x', tables: [{ rows: [['a', 'b'], ['1', '2']], column_widths_cm: [10, 10] }] }],
  }
  assert.throws(() => validateSimpleDoc(bad), /超出正文宽度/)
})

test('表格列数不一致打回', () => {
  const bad = {
    meta: valid.meta,
    sections: [{ heading: 'x', tables: [{ rows: [['a', 'b'], ['1']] }] }],
  }
  assert.throws(() => validateSimpleDoc(bad), /单元格数与第一行不一致/)
})

test('章节自动编号一二三', () => {
  assert.equal(chineseOrdinal(1), '一')
  assert.equal(chineseOrdinal(3), '三')
  assert.equal(chineseOrdinal(10), '十')
  assert.equal(chineseOrdinal(12), '十二')
})

test('排版 spec 是公文参数', () => {
  const { doc } = validateSimpleDoc(valid)
  const spec = buildSimpleOfficeSpec(doc)
  assert.equal(spec.defaults.heading_color, '000000')
  assert.equal(spec.defaults.font_size_pt, 14)
  assert.equal(spec.defaults.line_spacing_pt, 28)
  assert.equal(spec.page.margins_cm.left, 2.8)
  assert.equal(spec.page_numbers, true)
})

test('章节标题自动加编号', () => {
  const { doc } = validateSimpleDoc(valid)
  const spec = buildSimpleOfficeSpec(doc)
  const headings = spec.blocks.filter((b: any) => b.type === 'heading' && b.level === 2).map((b: any) => b.text)
  assert.deepEqual(headings, ['一、活动安排', '二、需携带物品', '三、费用说明'])
})

test('正文段落带首行缩进', () => {
  const { doc } = validateSimpleDoc(valid)
  const spec = buildSimpleOfficeSpec(doc)
  const paragraph = spec.blocks.find((b: any) => b.type === 'paragraph' && b.text?.includes('我校定于'))
  assert.equal((paragraph as any).indent_chars, 2)
})

test('表格缺省列宽按内容区均分且合计不超宽', () => {
  const { doc } = validateSimpleDoc(valid)
  const spec = buildSimpleOfficeSpec(doc)
  const table = spec.blocks.find((b: any) => b.type === 'table')
  const total = (table as any).column_widths_cm.reduce((a: number, b: number) => a + b, 0)
  assert.ok(total <= CONTENT_WIDTH_CM + 0.2, `total ${total} within content width`)
})

test('落款右对齐、回执另起一页附裁剪线', () => {
  const { doc } = validateSimpleDoc(valid)
  const spec = buildSimpleOfficeSpec(doc)
  const signoff = spec.blocks.find((b: any) => b.type === 'paragraph' && b.text === '合肥市南门小学')
  assert.equal((signoff as any).alignment, 'right')
  const cropIndex = spec.blocks.findIndex((b: any) => b.type === 'paragraph' && b.runs?.[0]?.text?.includes('沿此线裁剪'))
  const breakIndex = spec.blocks.findIndex((b: any) => b.type === 'page_break')
  assert.ok(cropIndex > breakIndex && breakIndex > 0)
})

test('手册 spec 用公文排版参数', async () => {
  const { buildOfficeSpec, FONT } = await import('../src/render-spec.ts')
  assert.equal(FONT.headingColor, '000000')
  const minimal: any = { meta: { title: '测试手册' } }
  const spec = buildOfficeSpec(minimal)
  assert.equal(spec.defaults.line_spacing_pt, 26)
  assert.equal(spec.page.margins_cm.left, 2.8)
  assert.ok(spec.header_text?.includes('测试手册'))
})
