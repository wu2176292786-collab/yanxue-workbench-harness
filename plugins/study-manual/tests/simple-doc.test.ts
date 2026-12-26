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

test('嵌套数组按声明解包，单章节和表格保留顺序和类型', () => {
  const source = { meta: valid.meta, sections: { item: { heading: '准备', paragraphs: { item: ['甲', '乙'] },
    lists: { items: { item: '水壶' } }, tables: { rows: { item: [{ item: ['人数', '领队'] }, { item: [18, null] }] }, column_widths_cm: { item: [5, 8] } } } },
    attachment: { title: '回执', signatureLines: { item: '签名' } } }
  const original = structuredClone(source)
  const { doc } = validateSimpleDoc(source)
  assert.deepEqual(source, original)
  assert.deepEqual(doc.sections[0]?.paragraphs, ['甲', '乙'])
  assert.deepEqual(doc.sections[0]?.lists, [{ items: ['水壶'] }])
  assert.deepEqual(doc.sections[0]?.tables, [{ rows: [['人数','领队'],[18,null]], column_widths_cm: [5,8] }])
  assert.deepEqual(validateSimpleDoc(doc).doc, doc)
  assert.throws(() => validateSimpleDoc({ ...source, sections: { item: { paragraphs: { item: '正文' } } } }), /heading/)
})

test('回执区过滤纯下划线，保留签名位置并缩短过长的空格', () => {
  const spec = buildSimpleOfficeSpec({ ...valid, attachment: { title: '回执', paragraphs: ['同意参加\n＿＿＿＿'], signatureLines: ['___', '家长签字：＿＿＿＿＿＿＿＿＿＿＿＿　　　日期：＿＿＿＿年＿＿月＿＿日'] } })
  const text = spec.blocks.flatMap(b => 'text' in b ? [b.text] : [])
  assert.ok(text.includes('同意参加'))
  assert.ok(text.includes('家长签字：＿＿＿　日期：＿＿＿年＿＿月＿＿日'))
  assert.ok(!text.some(line => /[_＿]{4}|^___$/.test(line)))
})

test('政策文件名使用斜体，括号年份与连接词保持正体', async () => {
  const { buildOfficeSpec } = await import('../src/render-spec.ts')
  const spec = buildOfficeSpec({ meta: { title: '测试' }, intro: { policyBasis: '参见《指南》（2017年版）和《规范（试行）》' } })
  const runs = spec.blocks.flatMap(block => 'runs' in block ? block.runs : [])
  assert.deepEqual(runs.filter(run => run.italic).map(run => run.text), ['《指南》', '《规范', '》'])
  assert.equal(runs.filter(run => run.text.includes('2017') || run.text === '（试行）').some(run => run.italic), false)
})

test('数组修复纯函数只处理声明位置，重复执行结果一致', async () => {
  const { documentShape, normalizeArrays } = await import('../src/array-shape.ts')
  const input = { meta: { item: '原样保留' }, sections: { heading: '活动', paragraphs: { item: '出发' } } }
  const normalized = normalizeArrays(input, documentShape)
  assert.deepEqual(normalized, { meta: input.meta, sections: [{ heading: '活动', paragraphs: ['出发'] }] })
  assert.deepEqual(normalizeArrays(normalized, documentShape), normalized)
  assert.deepEqual(input.sections.paragraphs, { item: '出发' })
})

test('章节只替换带顿号的中文序号，独立回执保留原标题', () => {
  const headings = ['　一百、 活动信息', '十二、集合地点', '一馆三展', '知行合一', '活动安排']
  const spec = buildSimpleOfficeSpec({ ...valid, sections: headings.map(heading => ({ heading, paragraphs: ['内容'] })),
    attachment: { title: '一、家长回执' } })
  assert.deepEqual(spec.blocks.flatMap(b => b.type === 'heading' ? [b.text] : []),
    ['一、活动信息', '二、集合地点', '三、一馆三展', '四、知行合一', '五、活动安排', '一、家长回执'])
})

test('无序条目按正文缩进，有序条目保留编号及顺序', () => {
  const spec = buildSimpleOfficeSpec({ ...valid, sections: [{ heading: '准备事项', lists: [
    { items: ['带水壶'] }, { ordered: false, items: ['穿运动鞋', '带雨具'] }, { ordered: true, items: ['签到', '集合'] },
  ] }] })
  const start = spec.blocks.findIndex(block => block.type === 'heading') + 1
  assert.deepEqual(spec.blocks.slice(start, start + 4), [
    ...['带水壶', '穿运动鞋', '带雨具'].map(text => ({ type: 'paragraph', text, indent_chars: 2 })),
    { type: 'list', ordered: true, items: ['签到', '集合'] },
  ])
})

test('页数上限在真实工具入口执行，超页和页数未知时清理本次产物', async t => {
  const { mkdtemp, readdir, rm, writeFile } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { apply } = await import('../src/index.ts')
  const { OfficeRuntime } = await import('../src/office-runtime.ts')
  const outputDir = await mkdtemp(join(tmpdir(), 'document-cap-'))
  t.after(() => rm(outputDir, { recursive: true, force: true }))
  const tools = new Map()
  apply({ tools: { register(tool: any) { tools.set(tool.name, tool) } }, effect() {} } as any, { outputDir })
  const execute = tools.get('study_generate_document').execute
  const document = { meta: {title:'简报'}, sections:[{heading:'活动', paragraphs:['学'.repeat(300)]}] }
  const create = t.mock.method(OfficeRuntime.prototype, 'createDocument', async ({ projectRoot, outputName }) => {
    await writeFile(join(projectRoot, outputName), 'mock')
    return { relativePath:outputName }
  })
  let pageCount: number | undefined = 3
  t.mock.method(OfficeRuntime.prototype, 'convertToPdf', async () => ({ok:true, relativePath:'简报.pdf', absolutePath:'简报.pdf', pageCount}))
  t.mock.method(OfficeRuntime.prototype, 'inspectPdfFonts', async () => ({ok:true, usable:true}))
  await assert.rejects(execute({document:{document}}), /多嵌套了一层/)
  await assert.rejects(execute({document,maxPages:1.5}), /must be an integer/)
  for (const maxPages of [-1, 0]) await assert.rejects(execute({document,maxPages}), /正整数/)
  assert.equal(create.mock.callCount(), 0)
  const accepted = await execute({document,maxPages:3})
  assert.equal(accepted.pageCount, 3)
  await assert.rejects(execute({document,maxPages:2}), /3 页，超过要求的 2 页。本次正文约 300 字，按这个结构 2 页最多约 200 字/)
  pageCount = undefined
  await assert.rejects(execute({document,maxPages:1}), /未能核实/)
  assert.deepEqual(await readdir(outputDir), [accepted.id])
})

test('截断或放错层级时提示如何修正', () => {
  assert.throws(() => validateSimpleDoc('{"meta":'), /参数被截断或不是合法 JSON，这次调用没有执行。.*精简.*重新提交一次完整的工具调用.*不要拆成多次调用，每次调用都会生成一份独立文件/)
  assert.match(validateSimpleDoc({...valid, paragraphs:['x']}).warnings.join(' '), /sections\[\]\.paragraphs/)
})

test('报价文档生成中断后不重复启动排版', async t => {
  const { mkdtemp, readFile, rm, writeFile } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { apply } = await import('../src/index.ts')
  const outputDir = await mkdtemp(join(tmpdir(), 'estimate-document-'))
  t.after(() => rm(outputDir, { recursive: true, force: true }))
  const pythonPath = join(outputDir, 'offline-renderer')
  await writeFile(pythonPath, '#!/bin/sh\necho start >> "$(dirname "$0")/calls"\nexit 1\n', { mode: 0o700 })
  const tools = new Map()
  apply({ tools: { register(tool: any) { tools.set(tool.name, tool) } }, effect() {} } as any, { outputDir, pythonPath })
  const document = { meta: { title: '报价草稿' }, sections: [{ heading: '费用', paragraphs: ['车费待核对'] }] }
  await assert.rejects(tools.get('study_generate_document').execute({ document }))
  assert.equal(await readFile(join(outputDir, 'calls'), 'utf8'), 'start\n')
})
