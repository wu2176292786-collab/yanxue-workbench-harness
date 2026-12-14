/**
 * 手术精修回归测试。
 *
 * 覆盖两条硬伤的回归断言（都来自 experiments/ppt-visual-spike/findings.md 的实测）：
 *   ① 多 run 富文本被压平成单 run —— 现在必须如实报告 flattenedRunCount，并支持按 run 替换；
 *   ② 元素大纲被截断到 140 字 —— 现在保留全文。
 * 另外守住「改一页不碰另一页」「补丁被拒时文件一个字节都不动」「能撤销」。
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  applySurgicalPatchToSlideXml,
  parseSpTreeDirectElements,
  type ParsedXmlNodeEntry,
} from '../src/kernel/pptxXmlSurgicalEditor.ts'
import { DeckFileError, listSnapshots, openDeck, readPartText, resolveDeckPath } from '../src/deck-file.ts'
import { apply } from '../src/index.ts'
import { registerDeckStudioTools } from '../src/tools.ts'
import { buildFixtureDeck, FIXTURE_TEXT, LONG_PARAGRAPH } from './fixture.ts'

const DECK_NAME = '喀斯特科考三日方案.pptx'

async function makeWorkspace(): Promise<{ root: string; deckPath: string }> {
  const root = await mkdtemp(join(tmpdir(), 'deck-studio-'))
  await buildFixtureDeck(join(root, DECK_NAME))
  return { root, deckPath: DECK_NAME }
}

function createTools(root: string, maxSnapshotsPerSlide = 5) {
  const registered: any[] = []
  const ctx: any = { tools: { register(tool: any) { registered.push(tool) } } }
  registerDeckStudioTools(ctx, {
    deckRoot: root,
    maxSnapshotsPerSlide,
    fontFace: 'PingFang SC',
    fileUrlPrefix: '/study-deck/files',
  })
  const byName = new Map<string, any>(registered.map((tool) => [tool.name, tool]))
  return {
    names: [...byName.keys()],
    call: (name: string, args: Record<string, unknown> = {}) => byName.get(name).execute(args, {}),
  }
}

async function readSlides(deckAbs: string): Promise<string[]> {
  const open = await openDeck(deckAbs)
  const xmls: string[] = []
  for (const part of open.slides) xmls.push(await readPartText(open.zip, part.slidePath))
  return xmls
}

async function fileDigest(file: string): Promise<string> {
  return createHash('sha256').update(await fs.readFile(file)).digest('hex')
}

function parse(xml: string): ParsedXmlNodeEntry[] {
  return parseSpTreeDirectElements(xml).elements
}

test('解析：元素类型、坐标与 runCount 都读得出来，长正文不被截断', async () => {
  const { root, deckPath } = await makeWorkspace()
  try {
    const [slide1] = await readSlides(join(root, deckPath))
    const elements = parse(slide1)
    assert.equal(elements.length, 7)
    assert.deepEqual(
      elements.map((el) => el.tag),
      ['p:sp', 'p:sp', 'p:sp', 'p:sp', 'p:sp', 'p:graphicFrame', 'p:pic']
    )
    const rich = elements[1]
    assert.equal(rich.runCount, 2)
    assert.equal(rich.text, `${FIXTURE_TEXT.richHead} ${FIXTURE_TEXT.richTail}`)
    // 硬伤②的回归：原实现 .slice(0, 140)，agent 拿到的正文会缺尾巴。
    const long = elements[3]
    assert.ok(LONG_PARAGRAPH.length > 140)
    assert.equal(long.text, LONG_PARAGRAPH)
    assert.ok(long.text.length > 140)
    // 形状与表格的坐标/尺寸来自真实 XML，不是猜的。
    assert.deepEqual(
      [elements[0].xIn, elements[0].yIn, elements[0].wIn, elements[0].hIn],
      [0.6, 0.4, 8.4, 0.8]
    )
    assert.equal(elements[4].fillHex, 'EEF2FF')
    assert.equal(elements[4].borderHex, '6366F1')
    assert.equal(elements[5].text, '日期 安排 D1 抵达与开营')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('改字：单 run 元素原样替换，其它元素字节级不动', async () => {
  const { root, deckPath } = await makeWorkspace()
  try {
    const [slide1] = await readSlides(join(root, deckPath))
    const before = parse(slide1)
    const result = applySurgicalPatchToSlideXml({
      origSlideXml: slide1,
      patch: { changeSummary: '改标题', updateTexts: [{ idx: 0, newText: '研学实践宝 · 桂林岩溶科考' }] },
      normalizedInstruction: '改标题',
      elements: before,
      slideWidthIn: 13.333,
      slideHeightIn: 7.5,
    })
    assert.equal(result.xmlChanged, true)
    assert.equal(result.textUpdatedCount, 1)
    assert.equal(result.flattenedRunCount, 0)
    const after = parse(result.updatedXml)
    assert.equal(after[0].text, '研学实践宝 · 桂林岩溶科考')
    for (const idx of [1, 2, 3, 4, 5, 6]) {
      assert.equal(after[idx].rawXml, before[idx].rawXml, `元素 #${idx} 不该被改动`)
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('改字：多 run 只给 newText 会压平样式，必须如实计数（硬伤①回归）', async () => {
  const { root, deckPath } = await makeWorkspace()
  try {
    const [slide1] = await readSlides(join(root, deckPath))
    const before = parse(slide1)
    const result = applySurgicalPatchToSlideXml({
      origSlideXml: slide1,
      patch: {
        changeSummary: '整段替换',
        updateTexts: [{ idx: 1, newText: '安全第一：每 8 名学生配 1 名带队老师。' }],
      },
      normalizedInstruction: '整段替换',
      elements: before,
      slideWidthIn: 13.333,
      slideHeightIn: 7.5,
    })
    assert.equal(result.textUpdatedCount, 1)
    assert.equal(result.flattenedRunCount, 1, '被吞掉的第二段样式必须计数')
    const after = parse(result.updatedXml)
    assert.equal(after[1].runCount, 2, 'run 结构还在，只是第二段被清空')
    assert.equal(after[1].text, '安全第一：每 8 名学生配 1 名带队老师。')
    assert.match(after[1].rawXml, /<a:t><\/a:t>/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('改字：按 run 替换时各段样式全部保留', async () => {
  const { root, deckPath } = await makeWorkspace()
  try {
    const [slide1] = await readSlides(join(root, deckPath))
    const before = parse(slide1)
    const result = applySurgicalPatchToSlideXml({
      origSlideXml: slide1,
      patch: {
        changeSummary: '只改后半句',
        updateTexts: [{ idx: 1, newText: '', newTextRuns: ['安全第一：', '每 8 名学生配 1 名带队老师。'] }],
      },
      normalizedInstruction: '只改后半句',
      elements: before,
      slideWidthIn: 13.333,
      slideHeightIn: 7.5,
    })
    assert.equal(result.flattenedRunCount, 0)
    const after = parse(result.updatedXml)
    const raw = after[1].rawXml
    assert.equal(after[1].runCount, 2)
    assert.equal(after[1].text, '安全第一： 每 8 名学生配 1 名带队老师。')
    // 首段仍是加粗 + B91C1C，次段仍是 374151：样式跟着 run 走，没有被压平。
    assert.match(raw, /<a:rPr[^>]*b="1"[^>]*>[\s\S]*?<a:srgbClr val="B91C1C"\/>[\s\S]*?<a:t>安全第一：<\/a:t>/)
    assert.match(raw, /<a:srgbClr val="374151"\/>[\s\S]*?<a:t>每 8 名学生配 1 名带队老师。<\/a:t>/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('改字：newTextRuns 长度对不上直接报错，不做静默降级', async () => {
  const { root, deckPath } = await makeWorkspace()
  try {
    const [slide1] = await readSlides(join(root, deckPath))
    const before = parse(slide1)
    assert.throws(
      () =>
        applySurgicalPatchToSlideXml({
          origSlideXml: slide1,
          patch: {
            changeSummary: '按 run 改字',
            updateTexts: [{ idx: 1, newText: '', newTextRuns: ['只有一段'] }],
          },
          normalizedInstruction: '按 run 改字',
          elements: before,
          slideWidthIn: 13.333,
          slideHeightIn: 7.5,
        }),
      /run 数/
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('改字：文字没变就如实报告没改', async () => {
  const { root, deckPath } = await makeWorkspace()
  try {
    const [slide1] = await readSlides(join(root, deckPath))
    const before = parse(slide1)
    const result = applySurgicalPatchToSlideXml({
      origSlideXml: slide1,
      patch: { changeSummary: '原样写回', updateTexts: [{ idx: 0, newText: FIXTURE_TEXT.title }] },
      normalizedInstruction: '原样写回',
      elements: before,
      slideWidthIn: 13.333,
      slideHeightIn: 7.5,
    })
    assert.equal(result.xmlChanged, false)
    assert.equal(result.textUpdatedCount, 0)
    assert.equal(result.updatedXml, slide1)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('挪位、删除、改填充：只动点名的元素', async () => {
  const { root, deckPath } = await makeWorkspace()
  try {
    const [slide1] = await readSlides(join(root, deckPath))
    const before = parse(slide1)
    const result = applySurgicalPatchToSlideXml({
      origSlideXml: slide1,
      patch: {
        changeSummary: '挪价格、删色块、换底色',
        moveResize: [{ idx: 2, x: 1.2, y: 2.4 }],
        deleteIndices: [4],
        updateFills: [{ idx: 0, solidHex: 'FFFBEB' }],
      },
      normalizedInstruction: '挪价格、删色块、换底色',
      elements: before,
      slideWidthIn: 13.333,
      slideHeightIn: 7.5,
    })
    assert.equal(result.xmlChanged, true)
    assert.equal(result.movedCount, 1)
    assert.equal(result.deletedCount, 1)
    assert.equal(result.fillUpdatedCount, 1)
    const after = parse(result.updatedXml)
    assert.equal(after.length, 6)
    const moved = after.find((el) => el.text.includes('¥'))
    assert.ok(moved)
    assert.equal(moved.xIn, 1.2)
    assert.equal(moved.yIn, 2.4)
    assert.equal(after[0].fillHex, 'FFFBEB')
    assert.ok(!after.some((el) => el.fillHex === 'EEF2FF'), '被删的色块不该还在')
    // 表格和图片完全没被碰。
    assert.equal(after.find((el) => el.tag === 'p:graphicFrame')!.rawXml, before[5].rawXml)
    assert.equal(after.find((el) => el.tag === 'p:pic')!.rawXml, before[6].rawXml)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('路径安全：越界与非 pptx 一律拒绝', () => {
  assert.throws(() => resolveDeckPath('/tmp/deck-root', '../outside.pptx'), DeckFileError)
  assert.throws(() => resolveDeckPath('/tmp/deck-root', '/etc/passwd.pptx'), DeckFileError)
  assert.throws(() => resolveDeckPath('/tmp/deck-root', 'notes.txt'), /只支持 \.pptx/)
  const ok = resolveDeckPath('/tmp/deck-root', 'sub/方案.pptx')
  assert.equal(ok.relPath, 'sub/方案.pptx')
  assert.match(ok.deckKey, /^方案-[0-9a-f]{8}$/)
})

test('工具链：看页 → 改页 → 撤销，另一页全程不动', async () => {
  const { root, deckPath } = await makeWorkspace()
  try {
    const tools = createTools(root)
    assert.deepEqual(tools.names.sort(), [
      'study_edit_slide',
      'study_generate_deck',
      'study_generate_handbook_deck',
      'study_generate_proposal_deck',
      'study_inspect_slide',
      'study_list_decks',
      'study_undo_slide',
    ])

    const listed = await tools.call('study_list_decks')
    assert.equal(listed.ok, true)
    assert.deepEqual(listed.decks.map((d: any) => d.relPath), [deckPath])

    const inspected = await tools.call('study_inspect_slide', { deckPath, slideIndex: 1 })
    assert.equal(inspected.ok, true)
    assert.equal(inspected.totalSlides, 2)
    assert.deepEqual(inspected.slideSize, { widthIn: 13.333, heightIn: 7.5 })
    assert.equal(inspected.elements.length, 7)
    assert.equal(inspected.elements[1].runCount, 2)
    assert.match(inspected.text, /2 段样式/)

    const [beforeSlide1, beforeSlide2] = await readSlides(join(root, deckPath))

    const edited = await tools.call('study_edit_slide', {
      deckPath,
      slideIndex: 1,
      patch: {
        changeSummary: '把价格改便宜',
        updateTexts: [{ idx: 2, newText: '¥ 1,180 / 人' }],
      },
    })
    assert.equal(edited.ok, true)
    assert.equal(edited.xmlChanged, true)
    assert.equal(edited.flattenedRunCount, 0)
    assert.ok(edited.snapshotId)

    const [afterSlide1, afterSlide2] = await readSlides(join(root, deckPath))
    assert.notEqual(afterSlide1, beforeSlide1)
    assert.ok(afterSlide1.includes('¥ 1,180 / 人'))
    assert.ok(!afterSlide1.includes('¥ 1,280 / 人'))
    assert.equal(afterSlide2, beforeSlide2, '第 2 页必须一个字节都不变')

    const undone = await tools.call('study_undo_slide', { deckPath, slideIndex: 1 })
    assert.equal(undone.ok, true)
    assert.equal(undone.remainingSnapshots, 0)

    const [restoredSlide1, restoredSlide2] = await readSlides(join(root, deckPath))
    assert.equal(restoredSlide1, beforeSlide1, '撤销后第 1 页应回到改之前')
    assert.equal(restoredSlide2, beforeSlide2)

    const noMore = await tools.call('study_undo_slide', { deckPath, slideIndex: 1 })
    assert.equal(noMore.ok, false)
    assert.equal(noMore.error, 'no_snapshot')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('工具链：压平富文本时结果里必须写明', async () => {
  const { root, deckPath } = await makeWorkspace()
  try {
    const tools = createTools(root)
    const edited = await tools.call('study_edit_slide', {
      deckPath,
      slideIndex: 1,
      patch: {
        changeSummary: '整段替换安全提示',
        updateTexts: [{ idx: 1, newText: '安全提示：每 8 名学生配 1 名带队老师。' }],
      },
    })
    assert.equal(edited.ok, true)
    assert.equal(edited.flattenedRunCount, 1)
    assert.match(edited.text, /压平/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('工具链：单项改字或改样式的传输变形，无需重试就能修改一页并撤销', async () => {
  const cases = [
    { patch: { changeSummary: '改标题', updateTexts: { idx: 0, newText: '单项验收标题' } }, expected: /单项验收标题/ },
    { patch: { changeSummary: '改颜色', updateTextStyles: { item: { idx: 0, colorHex: '#583D66' } } }, expected: /583D66/ },
    { patch: { changeSummary: '多项改色', updateTextStyles: { item: [{ idx: 0, colorHex: '#583D66' }, { idx: 1, colorHex: '#694C2A' }] } }, expected: /694C2A/ },
    { patch: JSON.stringify({ changeSummary: '改标题', updateTexts: [{ idx: 0, newText: '字符串验收标题' }] }), expected: /字符串验收标题/ },
  ]
  for (const { patch, expected } of cases) {
    const { root, deckPath } = await makeWorkspace()
    const deckAbs = join(root, deckPath)
    try {
      const tools = createTools(root)
      const before = await readSlides(deckAbs)
      const edited = await tools.call('study_edit_slide', { deckPath, slideIndex: 1, patch })
      assert.equal(edited.ok, true, edited.text)
      const after = await readSlides(deckAbs)
      assert.match(after[0], expected)
      assert.deepEqual(after.slice(1), before.slice(1))
      const undone = await tools.call('study_undo_slide', { deckPath, slideIndex: 1 })
      assert.equal(undone.ok, true, undone.text)
      assert.deepEqual(await readSlides(deckAbs), before)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }
})

test('工具链：不猜删除指令、不修复含其他键的包装、不接受不完整改字', async () => {
  const { root, deckPath } = await makeWorkspace()
  try {
    const tools = createTools(root)
    const digest = await fileDigest(join(root, deckPath))
    for (const patch of [
      { changeSummary: '形状不明的删除', deleteIndices: { item: 0 } },
      { changeSummary: '含未知键的包装', updateTexts: { item: { idx: 0, newText: '不应写入' }, other: true } },
      { changeSummary: '缺改字内容', updateTexts: { item: { idx: 0 } } },
      { changeSummary: '空改动', updateTexts: [] },
      { changeSummary: '字符串不是列表', updateTexts: '[]' },
    ]) {
      const result = await tools.call('study_edit_slide', { deckPath, slideIndex: 1, patch })
      assert.equal(result.ok, Array.isArray((patch as { updateTexts?: unknown }).updateTexts), result.text)
      assert.equal(await fileDigest(join(root, deckPath)), digest)
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('工具链：补丁被拒、页码越界、路径越界时文件一个字节都不动', async () => {
  const { root, deckPath } = await makeWorkspace()
  const deckAbs = join(root, deckPath)
  try {
    const tools = createTools(root)
    const digest = await fileDigest(deckAbs)

    const invalid = await tools.call('study_edit_slide', {
      deckPath,
      slideIndex: 1,
      patch: { changeSummary: '缺字段', updateTexts: [{ idx: 0 }] },
    })
    assert.equal(invalid.ok, false)
    assert.equal(invalid.error, 'incomplete_patch', '缺必填字段的指令必须被拒，不能悄悄丢掉')
    assert.match(invalid.text, /updateTexts/)

    const malformed = await tools.call('study_edit_slide', {
      deckPath,
      slideIndex: 1,
      patch: { changeSummary: '字段类型不对', updateTexts: [{ idx: 0, newText: 'x' }], moveResize: 'x' },
    })
    assert.equal(malformed.ok, false)
    assert.equal(malformed.error, 'invalid_patch')

    const mismatch = await tools.call('study_edit_slide', {
      deckPath,
      slideIndex: 1,
      patch: {
        changeSummary: '按 run 改字但段数不对',
        updateTexts: [{ idx: 1, newText: '', newTextRuns: ['一段'] }],
      },
    })
    assert.equal(mismatch.ok, false)
    assert.match(mismatch.text, /run 数/)

    const outOfRange = await tools.call('study_edit_slide', {
      deckPath,
      slideIndex: 9,
      patch: { changeSummary: '改第 9 页', updateTexts: [{ idx: 0, newText: 'x' }] },
    })
    assert.equal(outOfRange.ok, false)
    assert.equal(outOfRange.error, 'slide_out_of_range')

    const outside = await tools.call('study_edit_slide', {
      deckPath: '../escape.pptx',
      slideIndex: 1,
      patch: { changeSummary: '越界写入', updateTexts: [{ idx: 0, newText: 'x' }] },
    })
    assert.equal(outside.ok, false)
    assert.equal(outside.error, 'outside_deck_root')

    assert.equal(await fileDigest(deckAbs), digest, '被拒绝的调用不允许留下任何写入')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('工具链：没改动就不写文件也不留快照', async () => {
  const { root, deckPath } = await makeWorkspace()
  const deckAbs = join(root, deckPath)
  try {
    const tools = createTools(root)
    const digest = await fileDigest(deckAbs)
    const same = await tools.call('study_edit_slide', {
      deckPath,
      slideIndex: 1,
      patch: { changeSummary: '原样写回', updateTexts: [{ idx: 0, newText: FIXTURE_TEXT.title }] },
    })
    assert.equal(same.ok, true)
    assert.equal(same.xmlChanged, false)
    assert.equal(await fileDigest(deckAbs), digest)
    const deck = resolveDeckPath(root, deckPath)
    assert.equal((await listSnapshots(root, deck.deckKey, 1)).length, 0)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('工具链：快照份数有上限，撤销能一路往回走', async () => {
  const { root, deckPath } = await makeWorkspace()
  try {
    const tools = createTools(root, 2)
    const deck = resolveDeckPath(root, deckPath)
    for (const price of ['¥ 1,180 / 人', '¥ 1,080 / 人', '¥ 980 / 人']) {
      const edited = await tools.call('study_edit_slide', {
        deckPath,
        slideIndex: 1,
        patch: { changeSummary: `改价为 ${price}`, updateTexts: [{ idx: 2, newText: price }] },
      })
      assert.equal(edited.ok, true)
    }
    const snapshots = await listSnapshots(root, deck.deckKey, 1)
    assert.equal(snapshots.length, 2, '只保留最近 2 份')
    assert.deepEqual(
      snapshots.map((s) => s.changeSummary),
      ['改价为 ¥ 980 / 人', '改价为 ¥ 1,080 / 人']
    )

    const first = await tools.call('study_undo_slide', { deckPath, slideIndex: 1 })
    assert.equal(first.ok, true)
    assert.equal(first.remainingSnapshots, 1)
    const [afterFirst] = await readSlides(join(root, deckPath))
    assert.ok(afterFirst.includes('¥ 1,080 / 人'), '第一次撤销应回到 ¥ 1,080')

    const second = await tools.call('study_undo_slide', { deckPath, slideIndex: 1 })
    assert.equal(second.ok, true)
    assert.equal(second.remainingSnapshots, 0)
    const [afterSecond] = await readSlides(join(root, deckPath))
    assert.ok(afterSecond.includes('¥ 1,180 / 人'), '第二次撤销应回到 ¥ 1,180')

    const third = await tools.call('study_undo_slide', { deckPath, slideIndex: 1 })
    assert.equal(third.ok, false, '最早的快照已被上限淘汰，不能假装还能撤销')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('插件入口：注册七个工具与技能，缺技能文件时明确报错', () => {
  const tools = new Map<string, any>()
  const skills: any[] = []
  const routes: any[] = []
  const ctx: any = {
    tools: { register(tool: any) { tools.set(tool.name, tool) } },
    skills: { register(skill: any) { skills.push(skill) } },
    webServer: { register(route: any) { routes.push(route) } },
    effect(fn: () => void) { fn() },
  }
  apply(ctx, { deckRoot: '/tmp/deck-studio-entry' })
  assert.equal(routes.length, 1)
  assert.equal(routes[0].path, '/study-deck')
  assert.deepEqual([...tools.keys()].sort(), [
    'study_edit_slide',
    'study_generate_deck',
    'study_generate_handbook_deck',
    'study_generate_proposal_deck',
    'study_inspect_slide',
    'study_list_decks',
    'study_undo_slide',
  ])
  assert.equal(skills.length, 1)
  assert.equal(skills[0].name, 'study-deck-studio')
  assert.match(skills[0].content, /study_inspect_slide/)
})

test('展播上下文只用于选读，过期核对码不能写回', async () => {
  const { root, deckPath } = await makeWorkspace()
  try {
    const tools = createTools(root)
    const stageContext = {
      deckPath, totalPages: 2, follow: true, slideIndex: 2, visibleRatio: 1, observedAt: Date.now(),
    }
    const focus = await tools.call('study_inspect_slide', { deckPath, stageContext })
    assert.equal(focus.ok, true)
    assert.equal(focus.slideIndex, 2)
    assert.equal(focus.pageSource, 'stage')
    const explicit = await tools.call('study_inspect_slide', { deckPath, stageContext, slideIndex: 1 })
    assert.equal(explicit.slideIndex, 1)
    assert.equal(explicit.pageSource, 'explicit')
    const patch = { changeSummary: '改标题', updateTexts: [{ idx: 0, newText: '先保存的改动' }] }
    const first = await tools.call('study_edit_slide', { deckPath, slideIndex: 1, inspectionStamp: explicit.inspectionStamp, patch })
    assert.equal(first.ok, true)
    const digest = await fileDigest(join(root, deckPath))
    const rejected = await tools.call('study_edit_slide', { deckPath, slideIndex: 1, inspectionStamp: explicit.inspectionStamp,
      patch: { ...patch, updateTexts: [{ idx: 0, newText: '不应覆盖' }] } })
    assert.equal(rejected.error, 'stale_slide_inspection')
    assert.equal(await fileDigest(join(root, deckPath)), digest)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
