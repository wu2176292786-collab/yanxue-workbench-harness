/**
 * 生成后端回归测试：手册 JSON → 章节 → 矢量排版引擎 → 真实 PPTX。
 *
 * 用的是 study-manual 里的真实手册样例（探秘喀斯特 3 日），不是造的假数据：
 * 章节顺序、表格、封面事实都必须来自这份手册，缺数据的地方必须留空而不是填占位。
 */
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { validateManual } from '../../study-manual/src/manual-schema.ts'
import { openDeck, readPartText } from '../src/deck-file.ts'
import { parseSpTreeDirectElements } from '../src/kernel/pptxXmlSurgicalEditor.ts'
import { manualToDeckSource } from '../src/manual-sections.ts'
import { registerDeckStudioTools } from '../src/tools.ts'

const MANUAL_PATH = join(import.meta.dirname, '..', '..', 'study-manual', 'examples', 'karst-geology-3d.json')

async function loadManual(): Promise<unknown> {
  return JSON.parse(await fs.readFile(MANUAL_PATH, 'utf8'))
}

function createTools(root: string) {
  const registered: any[] = []
  const ctx: any = { tools: { register(tool: any) { registered.push(tool) } } }
  registerDeckStudioTools(ctx, {
    deckRoot: root,
    maxSnapshotsPerSlide: 5,
    fontFace: 'PingFang SC',
    fileUrlPrefix: '/study-deck/files',
  })
  const byName = new Map<string, any>(registered.map((tool) => [tool.name, tool]))
  return (name: string, args: Record<string, unknown> = {}) => byName.get(name).execute(args, {})
}

async function slideTexts(deckAbs: string): Promise<string[][]> {
  const open = await openDeck(deckAbs)
  const pages: string[][] = []
  for (const part of open.slides) {
    const xml = await readPartText(open.zip, part.slidePath)
    pages.push(parseSpTreeDirectElements(xml).elements.map((el) => el.text.trim()).filter(Boolean))
  }
  return pages
}

test('章节映射：十章都在，表格节里不混要点，封面事实只来自真实字段', async () => {
  const { manual } = validateManual(await loadManual())
  const source = manualToDeckSource(manual)

  assert.deepEqual(source.sections.map((item) => item.title), [
    '课程简介',
    '研学地点',
    '日程总表',
    '每日详情',
    '任务卡',
    '安全须知',
    '行前准备',
    '自我评价',
    '评价与反思',
    '附录',
  ])

  // 排版引擎遇到表格会把其余要点压到底部小框，所以表格节必须只有表格。
  for (const title of ['日程总表', '自我评价']) {
    const content = source.sections.find((item) => item.title === title)!.content
    assert.ok(content.startsWith('| '), `${title} 应该以表头开头`)
    assert.equal(content.split('\n').filter((line) => line.startsWith('- ')).length, 0, `${title} 里不该混要点`)
  }

  // 要点节里不能有表格。
  const daily = source.sections.find((item) => item.title === '每日详情')!.content
  assert.ok(!daily.includes('| '), '每日详情是要点节，不该出现表格')
  assert.ok(daily.includes('### 第 1 天') || daily.includes('第 1 天'), '每天一个小标题')

  assert.deepEqual(source.coverFacts.map(([label]) => label), ['适用对象', '团组规模', '出行日期', '编制单位'])
  assert.deepEqual(source.coverFacts.map(([, value]) => value), [
    manual.meta.audience,
    manual.meta.headcount,
    manual.meta.dateRange,
    manual.meta.organization,
  ])
  assert.match(source.coverTagline ?? '', /贵州省黔南州荔波县/)
  assert.match(source.coverTagline ?? '', /3 日研学实践/)

  // 整份内容里不允许出现占位假数据。
  const all = source.sections.map((item) => item.content).join('\n')
  assert.ok(!/待定学校|待设置|学生 0 人/.test(all))
  assert.deepEqual(source.warnings, [])
})

test('生成：真实手册产出可打开的 PPTX，章节与表格都在，文字不出画布', async () => {
  const root = await mkdtemp(join(tmpdir(), 'deck-generate-'))
  try {
    const call = createTools(root)
    const result = await call('study_generate_deck', { manual: await loadManual() })
    assert.equal(result.ok, true)
    assert.equal(result.outOfBoundsTextCount, 0)
    assert.deepEqual(result.warnings, [])
    assert.ok(result.slideCount >= 10, `页数 ${result.slideCount} 偏少`)
    assert.match(result.deckPath, /\.pptx$/)
    assert.match(result.url, /^\/study-deck\/files\//)
    assert.match(result.text, /study_planning_record_artifact/)

    const deckAbs = join(root, result.deckPath)
    const open = await openDeck(deckAbs)
    assert.equal(open.slides.length, result.slideCount)
    assert.deepEqual(open.slideSize, { widthIn: 13.3333, heightIn: 7.5 })

    const pages = await slideTexts(deckAbs)
    const flat = pages.flat().join('\n')
    for (const title of result.sections) assert.ok(flat.includes(title), `渲染页里应该有章节「${title}」`)
    assert.ok(flat.includes('探秘喀斯特·地质研学 3 日'), '封面标题')
    assert.ok(flat.includes('安全第一') || flat.includes('应急'), '安全内容')

    // 日程总表必须是原生表格，不是图片。
    let tablePages = 0
    for (const part of open.slides) {
      const xml = await readPartText(open.zip, part.slidePath)
      const elements = parseSpTreeDirectElements(xml).elements
      if (elements.some((el) => el.tag === 'p:graphicFrame')) tablePages += 1
    }
    assert.ok(tablePages >= 1, '日程总表应该是原生表格页')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('生成后可以直接手术精修并撤销（生成 → 看页 → 改页 → 撤销）', async () => {
  const root = await mkdtemp(join(tmpdir(), 'deck-generate-edit-'))
  try {
    const call = createTools(root)
    const generated = await call('study_generate_deck', { manual: await loadManual(), filename: '喀斯特' })
    assert.equal(generated.ok, true)
    const deckPath = generated.deckPath
    const deckAbs = join(root, deckPath)

    const inspected = await call('study_inspect_slide', { deckPath, slideIndex: 1 })
    assert.equal(inspected.ok, true)
    const titleElement = inspected.elements.find((el: any) => el.text.includes('探秘喀斯特'))
    assert.ok(titleElement, '封面上应该找得到手册标题')

    const [before] = await slideTexts(deckAbs)
    const edited = await call('study_edit_slide', {
      deckPath,
      slideIndex: 1,
      patch: {
        changeSummary: '封面标题改成桂林',
        updateTexts: [{ idx: titleElement.idx, newText: '桂林岩溶科考 3 日' }],
      },
    })
    assert.equal(edited.ok, true)
    assert.equal(edited.xmlChanged, true)
    const [after] = await slideTexts(deckAbs)
    assert.ok(after.includes('桂林岩溶科考 3 日'))
    assert.ok(!after.includes('探秘喀斯特·地质研学 3 日'))

    const undone = await call('study_undo_slide', { deckPath, slideIndex: 1 })
    assert.equal(undone.ok, true)
    const [restored] = await slideTexts(deckAbs)
    assert.deepEqual(restored, before, '撤销后封面应回到生成时的样子')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('校验不过或没内容时不写文件', async () => {
  const root = await mkdtemp(join(tmpdir(), 'deck-generate-reject-'))
  try {
    const call = createTools(root)

    const invalid = await call('study_generate_deck', { manual: { intro: { background: '只有简介' } } })
    assert.equal(invalid.ok, false)
    assert.equal(invalid.error, 'invalid_manual')
    assert.match(invalid.text, /meta/)

    // 只有 meta 的手册同样被手册校验器拦下（它比本插件的「空内容」兜底更严格）。
    const empty = await call('study_generate_deck', { manual: { meta: { title: '空手册' } } })
    assert.equal(empty.ok, false)
    assert.equal(empty.error, 'invalid_manual')
    assert.match(empty.text, /任务卡/)
    assert.match(empty.text, /安全须知/)

    assert.deepEqual(await fs.readdir(root), [], '被拒的生成不允许留下任何文件')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('同名文件默认不覆盖，显式覆盖才重做', async () => {
  const root = await mkdtemp(join(tmpdir(), 'deck-generate-overwrite-'))
  try {
    const call = createTools(root)
    const manual = await loadManual()
    const first = await call('study_generate_deck', { manual, filename: '同名' })
    assert.equal(first.ok, true)

    const second = await call('study_generate_deck', { manual, filename: '同名' })
    assert.equal(second.ok, false)
    assert.equal(second.error, 'deck_exists')
    assert.match(second.text, /overwrite/)

    const third = await call('study_generate_deck', { manual, filename: '同名', overwrite: true })
    assert.equal(third.ok, true)
    assert.equal(third.deckPath, first.deckPath)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('竖版 A4：页面尺寸跟着变，目录装不下时如实警告', async () => {
  const root = await mkdtemp(join(tmpdir(), 'deck-generate-portrait-'))
  try {
    const call = createTools(root)
    const result = await call('study_generate_deck', { manual: await loadManual(), layout: 'portrait_a4' })
    assert.equal(result.ok, true)
    assert.equal(result.outOfBoundsTextCount, 0)
    const open = await openDeck(join(root, result.deckPath))
    assert.ok(Math.abs((open.slideSize?.widthIn ?? 0) - 8.27) < 0.01, 'A4 宽 8.27 英寸')
    assert.ok(Math.abs((open.slideSize?.heightIn ?? 0) - 11.69) < 0.01, 'A4 高 11.69 英寸')
    // 10 章 > 竖版目录上限 8 章，必须明说目录不全。
    assert.ok(result.warnings.some((warning: string) => warning.includes('目录只列前 8 章')))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
