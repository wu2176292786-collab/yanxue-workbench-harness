import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { TripDocumentError, readTripDocument, tripMarkdownToSimpleDoc } from '../src/trip-markdown.ts'
import { validateSimpleDoc } from '../src/simple-doc-schema.ts'

const NOTICE = `# 研学活动行前通知与物品清单

天津市南开翔宇学校五年级研学活动行前通知，请家长仔细阅读。

## 一、活动基本信息

| 项目 | 内容 |
|---|---|
| 学校 | 天津市南开翔宇学校 |
| 出发日期 | 2027-04-15 |

## 2. 请为孩子准备以下物品

- [ ] 水杯 **必带**
- [ ] 雨衣

1. 铅笔 2 支
2. 黑色签字笔

### 禁带物品

不要带零食和电子产品。

## 行前通知回执

学生姓名：＿＿＿　班级：＿＿＿
家长签字：＿＿＿　联系电话：＿＿＿

回执回收截止：2027 年 4 月 13 日。
`

test('团单 Markdown 转公文结构：标题、章节、表格、列表、回执一一对应，且能通过排版校验', () => {
  const doc = tripMarkdownToSimpleDoc(NOTICE)
  assert.equal(doc.meta.title, '研学活动行前通知与物品清单')
  assert.deepEqual(doc.sections.map(s => s.heading), ['说明', '活动基本信息', '请为孩子准备以下物品'])
  assert.equal(doc.sections[1]!.tables![0]!.rows.length, 3)
  assert.deepEqual(doc.sections[2]!.lists![0]!.items, ['水杯 必带', '雨衣'])
  assert.equal(doc.sections[2]!.lists![1]!.ordered, true)
  assert.ok(doc.sections[2]!.paragraphs!.some(p => p.includes('禁带物品')))
  assert.equal(doc.attachment!.title, '行前通知回执')
  assert.equal(doc.attachment!.signatureLines!.length, 2)
  assert.ok(doc.attachment!.paragraphs!.some(p => p.includes('回执回收截止')))
  assert.doesNotThrow(() => validateSimpleDoc(doc))
})

test('章节标题里的中文序号与阿拉伯序号被剥掉，避免排版再编一次造成二重编号', () => {
  const doc = tripMarkdownToSimpleDoc(NOTICE)
  for (const s of doc.sections) assert.doesNotMatch(s.heading, /^[一二三四五六七八九十\d]+[、.．]/)
})

test('正文一字不改：段落文字与原 Markdown 逐字一致（只去掉加粗与反引号标记）', () => {
  const doc = tripMarkdownToSimpleDoc(NOTICE)
  assert.equal(doc.sections[0]!.paragraphs![0], '天津市南开翔宇学校五年级研学活动行前通知，请家长仔细阅读。')
  assert.equal(doc.sections[1]!.tables![0]!.rows[2]![1], '2027-04-15')
})

test('没有回执章节就没有回执页，不凭空添加', () => {
  const doc = tripMarkdownToSimpleDoc('# 标题\n\n## 一、背景\n\n正文。\n')
  assert.equal(doc.attachment, undefined)
})

test('缺一级标题或缺章节时给出能看懂的报错，不生成空文档', () => {
  assert.throws(() => tripMarkdownToSimpleDoc('## 一、背景\n\n正文'), TripDocumentError)
  assert.throws(() => tripMarkdownToSimpleDoc('# 只有标题'), /二级标题/)
  assert.equal(tripMarkdownToSimpleDoc('# 标题\n\n只有一段话，没有章节。').sections[0]!.heading, '说明')
})

test('完全空的章节被略过，不补编文字', () => {
  const doc = tripMarkdownToSimpleDoc('# 标题\n\n## 一、有内容\n\n正文。\n\n## 二、空章节\n')
  assert.deepEqual(doc.sections.map(s => s.heading), ['有内容'])
})

test('读取团单文件：编号带路径符号一律拒绝；文件不存在时提示先提交', () => {
  const dir = mkdtempSync(join(tmpdir(), 'trips-'))
  mkdirSync(join(dir, 'trip-1', 'docs'), { recursive: true })
  writeFileSync(join(dir, 'trip-1', 'docs', 'pre-trip-notice.md'), NOTICE)
  assert.equal(readTripDocument('trip-1', 'pre-trip-notice', dir), NOTICE)
  assert.throws(() => readTripDocument('../etc', 'passwd', dir), /不合法/)
  assert.throws(() => readTripDocument('trip-1', '../trip', dir), /不合法/)
  assert.throws(() => readTripDocument('trip-1', 'safety-plan', dir), /study_trip_submit_document/)
})
