/**
 * 「策划数据 → 方案 PPT」映射回归测试。
 *
 * 快照不是手搓的：用 study-mock 后端真实的写入函数（seedDoc / applyPatch / registerArtifact /
 * recordReview）和真实的快照函数 snapshotOf 造出来，金额、过期标记、质检结论都由后端算，
 * 这里只验证「PPT 里写的和策划数据里的一样，没写的没有被编出来」。
 */
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  ARTIFACT_LABEL as BACKEND_ARTIFACT_LABEL,
  CATEGORY_LABEL as BACKEND_CATEGORY_LABEL,
  PRICE_SOURCE_LABEL as BACKEND_PRICE_SOURCE_LABEL,
} from '../../../study-mock/server/src/planning/model.ts'
import { quantityText as backendQuantityText, yuan as backendYuan } from '../../../study-mock/server/src/planning/budget.ts'
import { NOW, PROJECT_NAME, buildSnapshot } from './proposal-fixture.ts'
import { openDeck, readPartText } from '../src/deck-file.ts'
import { generateProposalDeck } from '../src/deck-generate.ts'
import { quantityText, yuan } from '../src/deck-source.ts'
import { parseSpTreeDirectElements } from '../src/kernel/pptxXmlSurgicalEditor.ts'
import {
  ARTIFACT_LABEL,
  CATEGORY_LABEL,
  PRICE_SOURCE_LABEL,
  parsePlanningSnapshot,
  proposalToDeckSource,
} from '../src/proposal-sections.ts'
import { registerDeckStudioTools } from '../src/tools.ts'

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

test('本地口径与后端一致：类别、价格来源、成果类型、金额与数量格式化', () => {
  assert.deepEqual(CATEGORY_LABEL, BACKEND_CATEGORY_LABEL)
  assert.deepEqual(PRICE_SOURCE_LABEL, BACKEND_PRICE_SOURCE_LABEL)
  assert.deepEqual(ARTIFACT_LABEL, BACKEND_ARTIFACT_LABEL)
  for (const minor of [0, 1, 99, 100, 123_456, 216_000, 99_999_999, -12_345]) {
    assert.equal(yuan(minor), backendYuan(minor), `yuan(${minor})`)
  }
  for (const milli of [1, 10, 100, 1000, 1500, 120_000, 1_234_567]) {
    assert.equal(quantityText(milli), backendQuantityText(milli), `quantityText(${milli})`)
  }
})

test('章节映射：数据章节顺序固定，表格节不混要点，封面只写真实字段', () => {
  const snapshot = parsePlanningSnapshot(buildSnapshot({ agentPending: false }))
  const source = proposalToDeckSource(snapshot, NOW)
  const titles = source.sections.map((item) => item.title)

  assert.deepEqual(titles.slice(0, 7), [
    '项目概况',
    '课程行程',
    '行程执行要点',
    '资源配置',
    '成本明细',
    '成本备注',
    '预算概览',
  ])
  assert.equal(titles.at(-1), '质检与交付')
  // 12 个模块各一节；m06 同时有正文和表格，拆成两节。
  assert.ok(titles.includes('六、课程安排'))
  assert.ok(titles.includes('六、课程安排 · 表格'))
  assert.equal(source.sections.length, 7 + 12 + 1 + 1)

  // 表格节必须只有表格，要点节里不能有表格（引擎遇到表格会把其余要点压到底部小框）。
  for (const item of source.sections) {
    const hasTable = item.content.includes('| ---')
    const hasBullet = item.content.split('\n').some((line) => line.startsWith('- '))
    assert.ok(!(hasTable && hasBullet), `「${item.title}」不该同时有表格和要点`)
  }

  assert.deepEqual(source.coverFacts.map(([label]) => label), ['学校', '年级', '参加人数', '活动日期', '方案状态'])
  assert.deepEqual(source.coverFacts.map(([, value]) => value), [
    '贵阳实验小学',
    '小学 · 五年级',
    '学生 120 人，带队教师 8 人',
    '2026-06-01 至 2026-06-03',
    '已写 12/12 个模块',
  ])
  assert.match(source.coverTagline ?? '', /贵州荔波小七孔/)
  assert.match(source.coverTagline ?? '', /3 日研学实践/)
  assert.equal(source.orgName, undefined, '策划数据里没有编制单位，不该编一个')
  assert.equal(source.contactPhone, undefined, '策划数据里没有应急电话，不该编一个')
  assert.equal(source.draft, false)
  assert.ok(!source.warnings.some((warning) => warning.includes('模块')), '12 个模块齐全且都不过期时不该有模块相关的提醒')
  assert.equal(source.inputRevision, snapshot.revision)
})

test('诚实口径：待确认、未核算、过期、缺模块都如实写出来', () => {
  const snapshot = parsePlanningSnapshot(buildSnapshot({ missingModule: true, stale: true }))
  const source = proposalToDeckSource(snapshot, NOW)
  const all = source.sections.map((item) => item.content).join('\n')

  // Agent 写的需求是待确认，PPT 必须标出来。
  assert.match(all, /交通偏好｜全程大巴，中途服务区休息两次（待确认）/)
  // 没有单价的成本项写「未核算」，不能写成 0。
  assert.match(all, /意外险[\s\S]{0,80}未核算/)
  const costTable = source.sections.find((item) => item.title === '成本明细')!.content
  assert.ok(costTable.includes('| 保险 | 意外险 | 128 人 | 未核算 | 未核算 |'))
  // 行程日期按开始日期推算，是真实日期。
  assert.ok(source.sections.find((item) => item.title === '课程行程')!.content.includes('第 1 天（2026-06-01）'))
  assert.ok(source.sections.find((item) => item.title === '课程行程')!.content.includes('第 3 天（2026-06-03）'))
  // 过期模块在章节开头标出来；缺模块不排章节。
  const m01 = source.sections.find((item) => item.title === '一、课程背景')!
  assert.match(m01.content, /^- 【已过期】/)
  assert.ok(!source.sections.some((item) => item.title.includes('十二、附件')))
  // 正文里重复的模块大标题不排第二遍；二级标题降成小标题而不是被引擎丢掉。
  assert.ok(!m01.content.includes('### 课程背景'))
  assert.ok(source.sections.find((item) => item.title === '三、课程主题')!.content.includes('### 主题说明'))

  assert.equal(source.draft, true)
  assert.deepEqual(source.coverFacts.at(-1), ['方案状态', '已写 11/12 个模块 · 草案'])
  assert.equal(source.writtenModules, 11)
  assert.equal(source.totalModules, 12)
  assert.ok(source.warnings.some((warning) => warning.includes('方案还缺 1 个模块')))
  assert.ok(source.warnings.some((warning) => warning.includes('已过期')))
  assert.ok(source.warnings.some((warning) => warning.includes('待确认')))
  assert.ok(source.warnings.some((warning) => warning.includes('未核算')))
  assert.ok(source.warnings.some((warning) => warning.includes('阻断问题')))

  // 金额与后端算的一致，不在 PPT 里自己算钱。
  const budgetText = source.sections.find((item) => item.title === '预算概览')!.content
  assert.ok(budgetText.includes(`已核算成本合计：${yuan(snapshot.budget.costMinor)} 元（不含 ${snapshot.budget.unpricedCount} 个未核算项）`))
  assert.ok(budgetText.includes(`项目预算：${yuan(snapshot.budget.budgetMinor!)} 元`))
  assert.ok(budgetText.includes('本表是成本测算，不是对外报价'))

  // 质检结论原样转述：阻断项、提醒、审查意见、已登记成果。
  const quality = source.sections.find((item) => item.title === '质检与交付')!.content
  for (const issue of snapshot.quality.issues.filter((item) => item.severity === 'blocker')) {
    assert.ok(quality.includes(issue.message), `阻断项要写进 PPT：${issue.message}`)
  }
  assert.match(quality, /必须改 0 条，建议改 1 条/)
  assert.match(quality, /没有写明随队医护的联系方式/)
  assert.match(quality, /预算表「成本预算表」｜第 1 版/)
  assert.match(quality, new RegExp(`依据策划数据第 ${snapshot.revision} 版生成`))
})

test('生成：真实策划数据产出可打开的 PPTX，表格是原生表格，目录如实说明还有几章', async () => {
  const root = await mkdtemp(join(tmpdir(), 'deck-proposal-'))
  try {
    const call = createTools(root)
    const snapshot = buildSnapshot({ missingModule: true, stale: true })
    const result = await call('study_generate_proposal_deck', { planning: snapshot, filename: '荔波方案' })
    assert.equal(result.ok, true)
    assert.equal(result.outOfBoundsTextCount, 0, `越界：${JSON.stringify(result.warnings)}`)
    assert.equal(result.draft, true)
    assert.equal(result.inputRevision, snapshot.revision)
    assert.match(result.deckPath, /^荔波方案\.pptx$/)
    assert.match(result.url, /^\/study-deck\/files\//)
    assert.match(result.text, /study_planning_record_artifact/)
    assert.match(result.text, new RegExp(`inputRevision 填 ${snapshot.revision}`))

    const deckAbs = join(root, result.deckPath)
    const open = await openDeck(deckAbs)
    assert.equal(open.slides.length, result.slideCount)
    const pages = await slideTexts(deckAbs)
    const flat = pages.flat().join('\n')
    for (const title of result.sections) assert.ok(flat.includes(title), `渲染页里应该有章节「${title}」`)
    assert.ok(flat.includes('研 学 方 案'), '封面主标签')
    assert.ok(flat.includes(PROJECT_NAME), '封面项目名')
    assert.ok(flat.includes('未核算'), '没有单价的成本项')
    assert.ok(flat.includes('草案'), '封面草案标记')
    assert.ok(flat.includes('另有'), '目录要说明还有几章没列')

    let tablePages = 0
    for (const part of open.slides) {
      const xml = await readPartText(open.zip, part.slidePath)
      if (parseSpTreeDirectElements(xml).elements.some((el) => el.tag === 'p:graphicFrame')) tablePages += 1
    }
    assert.ok(tablePages >= 3, `行程、资源、成本三张表都应该是原生表格，实际 ${tablePages} 页`)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('横版行程按天排，标题和活动是原生大字；竖版保留打印表格', async () => {
  const root = await mkdtemp(join(tmpdir(), 'yx-proposal-present-'))
  try {
    const overview = await generateProposalDeck({ deckRoot: root, planning: buildSnapshot(), filename: '投屏', fontFace: 'Noto Sans CJK SC' })
    const portrait = await generateProposalDeck({ deckRoot: root, planning: buildSnapshot(), filename: '打印', layout: 'portrait_a4', fontFace: 'Noto Sans CJK SC' })
    const wide = await openDeck(join(root,overview.deckPath))
    const print = await openDeck(join(root,portrait.deckPath))
    const widePages = await Promise.all(wide.slides.map(slide => readPartText(wide.zip,slide.slidePath)))
    const printPages = await Promise.all(print.slides.map(slide => readPartText(print.zip,slide.slidePath)))
    const itinerary = widePages.filter(x=>x.includes('课程行程 · 第'))
    assert.equal(itinerary.length,3)
    assert.ok(itinerary.every(x=>!x.includes('<a:tbl>') && /sz="3000"/.test(x) && /sz="2300"/.test(x)))
    assert.ok(itinerary[2].includes('成果汇报与答辩') && itinerary[2].includes('返程'))
    assert.ok(printPages.some(x=>x.includes('课程行程') && x.includes('<a:tbl>')))
    assert.equal(overview.outOfBoundsTextCount,0)
  } finally { await rm(root,{recursive:true,force:true}) }
})

test('生成后可以直接手术精修并撤销（改字不需要重做整份文件）', async () => {
  const root = await mkdtemp(join(tmpdir(), 'deck-proposal-edit-'))
  try {
    const call = createTools(root)
    const generated = await call('study_generate_proposal_deck', { planning: buildSnapshot(), filename: '方案精修' })
    assert.equal(generated.ok, true)
    const deckPath = generated.deckPath
    const deckAbs = join(root, deckPath)

    const inspected = await call('study_inspect_slide', { deckPath, slideIndex: 1 })
    assert.equal(inspected.ok, true)
    const titleElement = inspected.elements.find((el: any) => el.text.includes(PROJECT_NAME))
    assert.ok(titleElement, '封面上应该找得到项目名')

    const [before] = await slideTexts(deckAbs)
    const edited = await call('study_edit_slide', {
      deckPath,
      slideIndex: 1,
      patch: { changeSummary: '封面项目名改一个词', updateTexts: [{ idx: titleElement.idx, newText: '贵阳实验小学喀斯特科考研学' }] },
    })
    assert.equal(edited.ok, true)
    assert.equal(edited.xmlChanged, true)
    const [after] = await slideTexts(deckAbs)
    assert.ok(after.includes('贵阳实验小学喀斯特科考研学'))

    const undone = await call('study_undo_slide', { deckPath, slideIndex: 1 })
    assert.equal(undone.ok, true)
    const [restored] = await slideTexts(deckAbs)
    assert.deepEqual(restored, before)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('拒收：缺版本号、传成手册、字段不全时都不写文件', async () => {
  const root = await mkdtemp(join(tmpdir(), 'deck-proposal-reject-'))
  try {
    const call = createTools(root)

    const noRevision = await call('study_generate_proposal_deck', { planning: { projectName: '某项目', requirements: {} } })
    assert.equal(noRevision.ok, false)
    assert.equal(noRevision.error, 'invalid_planning')
    assert.match(noRevision.text, /版本号/)

    const manual = await call('study_generate_proposal_deck', {
      planning: { meta: { title: '手册' }, intro: { background: '背景' }, daily: [] },
    })
    assert.equal(manual.ok, false)
    assert.match(manual.text, /study_generate_deck/)

    const snapshot = buildSnapshot()
    const trimmed: Record<string, unknown> = { ...snapshot }
    delete trimmed.proposal
    const incomplete = await call('study_generate_proposal_deck', { planning: trimmed })
    assert.equal(incomplete.ok, false)
    assert.match(incomplete.text, /includeProposal/)

    assert.deepEqual(await fs.readdir(root), [], '被拒的生成不允许留下任何文件')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('projectId 模式：工具自己去后端读快照，不经过模型的手', async () => {
  const root = await mkdtemp(join(tmpdir(), 'deck-proposal-projectid-'))
  try {
    const snapshot = buildSnapshot({ missingModule: true, stale: true })
    const calls: string[] = []
    const makeTool = (fetchImpl: typeof fetch) => {
      const registered: any[] = []
      const ctx: any = { tools: { register(tool: any) { registered.push(tool) } } }
      registerDeckStudioTools(ctx, {
        deckRoot: root,
        maxSnapshotsPerSlide: 5,
        fontFace: 'PingFang SC',
        fileUrlPrefix: '/study-deck/files',
        studyApiBase: 'http://127.0.0.1:9999',
        fetchImpl,
      })
      return registered.find((item) => item.name === 'study_generate_proposal_deck')
    }

    const okTool = makeTool((async (url: any) => {
      calls.push(String(url))
      return new Response(JSON.stringify(snapshot), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch)
    const result = await okTool.execute({ projectId: 'p_test', filename: '按项目编号' }, {})
    assert.equal(result.ok, true)
    assert.equal(result.inputRevision, snapshot.revision)
    assert.deepEqual(calls, ['http://127.0.0.1:9999/api/projects/p_test/planning'])

    // 后端报错时如实回报，不写文件。
    const badTool = makeTool((async () => new Response(JSON.stringify({ message: '项目不存在' }), { status: 404 })) as unknown as typeof fetch)
    const bad = await badTool.execute({ projectId: 'p_nope', filename: '读不到' }, {})
    assert.equal(bad.ok, false)
    assert.match(bad.text, /项目不存在/)
    assert.ok(!(await fs.readdir(root)).includes('读不到.pptx'))

    // 既没有 projectId 也没有 planning：直接拒收。
    const none = await okTool.execute({ filename: '什么都没有' }, {})
    assert.equal(none.ok, false)
    assert.equal(none.error, 'missing_project')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('拒收「自己拼出来的」策划数据：字段没 label、金额不是整数分、全空快照', async () => {
  const root = await mkdtemp(join(tmpdir(), 'deck-proposal-fake-'))
  try {
    const call = createTools(root)
    const real = buildSnapshot()

    // 真实用户测试里 Agent 重建的那类对象：fields 里没有 label。
    const noLabels = { ...real, fields: { school: { type: 'text' }, grade: { type: 'text' } } }
    const a = await call('study_generate_proposal_deck', { planning: noLabels, filename: '假1' })
    assert.equal(a.ok, false)
    assert.match(a.text, /label/)
    assert.match(a.text, /projectId/)

    // 成本项用的是「元」和自造字段名。
    const fakeItems = {
      ...real,
      budgetItems: [{ id: 'bi_1', name: '大巴', category: 'transport', quantity: 12, unit: '辆天', unitPrice: 800, priceSource: 'estimate' }],
    }
    const b = await call('study_generate_proposal_deck', { planning: fakeItems, filename: '假2' })
    assert.equal(b.ok, false)
    assert.match(b.text, /quantityMilli/)
    assert.match(b.text, /unitPriceMinor/)

    // 方案模块传成了「键 → 正文」的映射而不是数组。
    const fakeProposal = { ...real, proposal: { m01: '课程背景' } }
    const c = await call('study_generate_proposal_deck', { planning: fakeProposal, filename: '假3' })
    assert.equal(c.ok, false)
    assert.match(c.text, /方案模块|proposal/)

    // 全空的快照：宁可拒收，也不要生成一份每页都写「尚未填写」的 PPT。
    const empty = {
      ...real,
      requirements: {},
      itinerary: [],
      resources: [],
      budgetItems: [],
      proposal: real.proposal.map((entry: any) => ({ ...entry, section: null })),
      budget: { ...real.budget, subtotals: {}, costMinor: 0, unpricedCount: 0, complete: true, byCategory: [] },
    }
    const d = await call('study_generate_proposal_deck', { planning: empty, filename: '假4' })
    assert.equal(d.ok, false)
    assert.match(d.text, /没有任何内容/)

    assert.deepEqual(await fs.readdir(root), [], '被拒的生成不允许留下任何文件')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('同名文件默认不覆盖，显式覆盖才重做', async () => {
  const root = await mkdtemp(join(tmpdir(), 'deck-proposal-overwrite-'))
  try {
    const call = createTools(root)
    const planning = buildSnapshot()
    const first = await call('study_generate_proposal_deck', { planning, filename: '同名方案' })
    assert.equal(first.ok, true)
    const second = await call('study_generate_proposal_deck', { planning, filename: '同名方案' })
    assert.equal(second.ok, false)
    assert.equal(second.error, 'deck_exists')
    const third = await call('study_generate_proposal_deck', { planning, filename: '同名方案', overwrite: true })
    assert.equal(third.ok, true)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('展播精修和撤销：只返回实际页的回执，不覆盖两份原文件', async () => {
  const root = await mkdtemp(join(tmpdir(), 'deck-feedback-'))
  try {
    const projectId = 'p_feedback'
    const snapshot = buildSnapshot()
    const artifacts: any[] = []
    const call = (() => {
      const registered: any[] = []
      const ctx: any = { tools: { register(tool: any) { registered.push(tool) } } }
      registerDeckStudioTools(ctx, { deckRoot: root, studyApiBase: 'http://fake.local', maxSnapshotsPerSlide: 5, fontFace: 'PingFang SC', fileUrlPrefix: '/study-deck/files',
        fetchImpl: (async () => Response.json({ ...snapshot, projectId, artifacts })) as typeof fetch })
      return (name: string, args: any) => registered.find(x => x.name === name).execute(args, {})
    })()
    const before = await call('study_generate_proposal_deck', { projectId })
    assert.equal(before.ok, true, before.text)
    artifacts.push({ artifactId: 'original', url: before.url, type: 'proposal', inputRevision: 1, title: '校方稿', reviewStatus: 'draft' })
    const deckPath = before.deckPath
    const slideIndex = 2
    const base = await openDeck(join(root, deckPath))
    const seen = await call('study_inspect_slide', { deckPath, slideIndex })
    assert.equal(seen.ok, true)
    const element = seen.elements.find((x: any) => x.text && x.runCount === 1)
    assert.ok(element)
    const token = '74db52c4-249e-4e81-8827-fc85f6a8ee22'
    const edited = await call('study_edit_slide', { deckPath, slideIndex, projectId, artifactId: 'original',
      stageVersion: base.version, inspectionStamp: seen.inspectionStamp, feedbackRequestId: token,
      patch: { changeSummary: '精修指定字', updateTexts: [{ idx: element.idx, newText: '精修后的标题' }] } })
    assert.equal(edited.ok, true, edited.text)
    assert.equal(edited.registrationNote, 'deck-feedback:v1:' + token + ':original:edit:2')
    assert.notEqual(edited.deckPath, deckPath)
    assert.equal((await openDeck(join(root, deckPath))).version, base.version)
    artifacts.push({ artifactId: 'second', url: edited.url, type: 'proposal', inputRevision: 1, title: '新稿', reviewStatus: 'draft' })
    const after = await openDeck(join(root, edited.deckPath))
    const noSnapshot = await call('study_undo_slide', { deckPath: edited.deckPath, slideIndex: 1, projectId,
      artifactId: 'second', stageVersion: after.version, feedbackRequestId: token })
    assert.equal(noSnapshot.error, 'no_snapshot')
    assert.equal(noSnapshot.registrationNote, undefined)
    const undone = await call('study_undo_slide', { deckPath: edited.deckPath, slideIndex, projectId,
      artifactId: 'second', stageVersion: after.version, feedbackRequestId: token })
    assert.equal(undone.ok, true, undone.text)
    assert.equal(undone.registrationNote, 'deck-feedback:v1:' + token + ':second:undo:2')
    assert.deepEqual(await slideTexts(join(root, undone.deckPath)), await slideTexts(join(root, deckPath)))
    assert.equal((await openDeck(join(root, edited.deckPath))).version, after.version)
  } finally { await rm(root, { recursive: true, force: true }) }
})
