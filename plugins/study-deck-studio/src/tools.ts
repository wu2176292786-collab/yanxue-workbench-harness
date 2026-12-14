/**
 * 演示文稿手术精修的三个工具：看一页 / 改一页 / 撤销一页。
 *
 * 设计原则（对应 AGENTS.md 的「诚实优先」）：
 *  - 补丁被内核拒绝时，文件一个字节都不动，并如实说明原因；
 *  - 内核报告 xmlChanged=false 时不写文件、不留快照，也不许诺「已改好」；
 *  - 多 run 富文本被压平时必须明说，不能用「改字成功」盖过去。
 */
import { randomUUID, createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { getStageArtifact } from './stage-preview.ts'
import { replaceEmbeddedPng } from './kernel/stage-image.ts'
import { stageDiagnostics } from './stage-diagnostics.ts'
import { resolveStageTarget } from './stage-target.ts'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { Context } from '@deepseek-ai/cordis'
import {
  applySurgicalPatchToSlideXml,
  autoCompleteMissingAdditionPatch,
  parseSpTreeDirectElements,
  sanitizeSurgicalPatchInput,
  SurgicalPatchSchema,
  type ParsedXmlNodeEntry,
} from './kernel/pptxXmlSurgicalEditor.ts'
import {
  consumeSnapshot,
  DeckFileError,
  listDecks,
  listSnapshots,
  openDeck,
  pickSlide,
  readPartText,
  readSnapshot,
  resolveDeckPath,
  saveDeck,
  writeSnapshot,
} from './deck-file.ts'
import { handbookPrefix, generateDeckFromManual, generateProposalDeck } from './deck-generate.ts'
import { SCHOOL_PAGE_GUIDE } from './showcase-policy.ts'
import { generateStoredHandbook } from './stored-handbook.ts'
import { fetchPlanningSnapshot } from './planning-client.ts'
import type { PageLayoutMode } from './kernel/pageLayout.ts'

export interface DeckStudioConfig {
  /** 演示文稿根目录：工具只能读写这里的 .pptx，快照也存在这里。 */
  deckRoot: string
  /** 每页保留多少份撤销快照。 */
  maxSnapshotsPerSlide: number
  /** 生成 PPT 用的字体；必须是目标机器上装了的字体，否则渲染会替换成别的字形。 */
  fontFace: string
  /** 下载链接前缀，缺省 /study-deck/files。 */
  fileUrlPrefix: string
  /** 研学数据后端地址；缺省读 YX_STUDY_API_BASE，再不行本机 8896。 */
  studyApiBase?: string
  /** 注入用（测试）；缺省全局 fetch。 */
  fetchImpl?: typeof fetch
  readStageImage?: (attachment: string, project: string, artifact: string, version: string) => Buffer
}

/** 单个元素文字在清单里的上限；超出的部分不藏起来，会明说被截断。 */
const OUTLINE_TEXT_LIMIT = 500

function slideStamp(part: string, xml: string, rels: string): string {
  return createHash('sha256').update(JSON.stringify([part, xml, rels])).digest('hex')
}

function round2(value: number): number {
  return Math.round(value * 100) / 100
}

function describeElement(el: ParsedXmlNodeEntry): string {
  const geo = el.hasCoords
    ? `x=${round2(el.xIn)} y=${round2(el.yIn)} w=${round2(el.wIn)} h=${round2(el.hIn)}（英寸）`
    : '无坐标'
  const deco: string[] = []
  if (el.fillHex) deco.push(`填充 ${el.fillHex}`)
  if (el.borderHex) deco.push(`描边 ${el.borderHex}/${el.borderWidthPt}pt`)
  if (el.dash) deco.push(`虚线 ${el.dash}`)
  const text = el.text.trim()
  const shown =
    text.length > OUTLINE_TEXT_LIMIT ? `${text.slice(0, OUTLINE_TEXT_LIMIT)}…（共 ${text.length} 字，已截断）` : text
  const runNote = el.runCount > 1 ? ` ｜ ${el.runCount} 段样式，改字要传 newTextRuns` : ''
  return `#${el.idx} ${el.tag} ${geo}${deco.length ? ` ｜ ${deco.join(' ')}` : ''}${runNote} ｜ 文字「${shown}」`
}

function errorResult(error: unknown): { ok: false; error: string; text: string } {
  if (error instanceof DeckFileError) {
    return { ok: false, error: error.code, text: error.message }
  }
  const message = error instanceof Error ? error.message : String(error)
  return { ok: false, error: 'failed', text: `操作失败，文件未改动：${message}` }
}

// Some model adapters serialize one list entry as an object (or add an XML-style
// item wrapper). Recover only the two text-edit fields observed in the rollout;
// never coerce destructive operations or bypass the surgical schema.
function normalizeTextPatchTransport(raw: unknown): unknown {
  if (typeof raw === 'string') {
    try { raw = JSON.parse(raw) } catch { return raw }
  }
  const isRecord = (value: unknown): value is Record<string, unknown> =>
    !!value && typeof value === 'object' && !Array.isArray(value)
  if (!isRecord(raw)) return raw
  const patch = { ...raw }
  for (const [key, itemKeys] of [
    ['updateTexts', ['idx', 'newText', 'newTextRuns']],
    ['updateTextStyles', ['idx', 'fontFamily', 'fontSizePt', 'colorHex', 'bold', 'italic', 'underline', 'align']],
  ] as const) {
    const outer = patch[key]
    if (!isRecord(outer)) continue
    const candidate = Object.keys(outer).length === 1 && Object.hasOwn(outer, 'item') ? outer.item : outer
    const records = Array.isArray(candidate) ? candidate : [candidate]
    const allowed = new Set<string>(itemKeys)
    if (records.every(item => isRecord(item) && Object.hasOwn(item, 'idx') &&
        Object.keys(item).every(k => allowed.has(k)))) {
      patch[key] = records
    }
  }
  return patch
}

const PATCH_ARRAY_KEYS = [
  'deleteIndices',
  'updateTexts',
  'updateTextStyles',
  'moveResize',
  'updateFills',
  'addGradientRects',
  'duplicateElements',
  'addPrimitiveElements',
  'shiftBands',
]

/**
 * 清洗函数会丢掉「缺必填字段」的条目（原实现是为了容忍大模型的脏 JSON）。
 * 在 harness 里不能悄悄丢：用户要改的那一处没执行，工具却报成功。
 * 所以这里把被丢掉的条目数出来，由工具明确拒收，让 agent 补齐后重发。
 */
function findDroppedPatchItems(raw: unknown, sanitized: unknown): string[] {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return []
  if (!sanitized || typeof sanitized !== 'object' || Array.isArray(sanitized)) return []
  const before = raw as Record<string, unknown>
  const after = sanitized as Record<string, unknown>
  const notes: string[] = []
  for (const key of PATCH_ARRAY_KEYS) {
    if (!Array.isArray(before[key])) continue
    const kept = Array.isArray(after[key]) ? (after[key] as unknown[]).length : 0
    const dropped = (before[key] as unknown[]).length - kept
    if (dropped > 0) notes.push(`${key} 有 ${dropped} 条缺必填字段`)
  }
  if (
    before.swapVerticalBands &&
    typeof before.swapVerticalBands === 'object' &&
    !Array.isArray(before.swapVerticalBands) &&
    after.swapVerticalBands === null
  ) {
    notes.push('swapVerticalBands 缺必填字段')
  }
  return notes
}

export function registerDeckStudioTools(ctx: Context, config: DeckStudioConfig): void {
  const { deckRoot } = config
  const keep = config.maxSnapshotsPerSlide
  const downloadUrl = (relPath: string) =>
    `${config.fileUrlPrefix.replace(/\/+$/, '')}/${relPath.split('/').map(encodeURIComponent).join('/')}`

  function feedbackNote(token: string | undefined, artifactId: string | undefined, kind: 'edit' | 'undo', page: number) {
    return token && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(token) &&
      artifactId && /^[\w-]{1,100}$/.test(artifactId) && page >= 1 && page <= 180
      ? `deck-feedback:v1:${token}:${artifactId}:${kind}:${page}` : undefined
  }

  ctx.tools.register(
    defineTool({
      name: 'study_generate_handbook_deck',
      description: '从项目已保存的最新手册制作可编辑演示文稿。学生版和教师版分别制作；缺章或过期时先补正。生成不代表已登记或审核。',
      parameters: {
        projectId: { type: 'string', required: true, description: '项目编号' },
        audience: { type: 'string', required: true, enum: ['student', 'teacher'], description: '学生或带队教师' },
        expectedRevision: { type: 'number', required: true, description: '当前策划版本' },
        handbookVersion: { type: 'number', required: true, description: '该手册当前版本' },
      },
      output: { schema: { type: 'object', additionalProperties: true }, render: (_args, value: any) => [{ type: 'text', text: value.text }] },
      async execute(args: Parameters<typeof generateStoredHandbook>[0]): Promise<any> {
        try {
          const result = await generateStoredHandbook(args, config)
          const url = result.url
          return { ...result, url, ok: true, text: `《${result.title}》已生成，共 ${result.slideCount} 页。下载：${url}。依据策划第 ${result.inputRevision} 版、手册第 ${result.handbookVersion} 版。尚未登记或审核。${result.warnings.join(' ')}` }
        } catch (error) { return errorResult(error) }
      },
    })
  )

  ctx.tools.register(
    defineTool({
      name: 'study_generate_proposal_deck',
      description:
        '把一个研学项目的策划数据生成真正的方案 PPTX（横版 16:9 或竖版 A4/A5）：封面、项目概况、课程行程表、资源配置表、成本明细表、预算概览、已写好的方案模块、质检与交付。文字、表格、图形都是可编辑的原生元素，没有整页截图。' +
        '传 projectId（p_ 开头的项目编号）和当前 expectedRevision：工具自己读策划数据，不要自己拼 planning 对象。' +
        `默认 full 是含成本、联系方式的内部全稿。面向学校或后续制作放映版，请另选 edition=brief（从方案提炼课程、评价与安全等重点，横版，${SCHOOL_PAGE_GUIDE}，独立存稿）。` +
        'PPT 只翻译策划数据里真实存在的内容：没写的方案模块不排章节，没确认的需求标「待确认」，没有单价的成本项写「未核算」，缺模块或有过期模块时封面写「草案」。' +
        '生成完返回 inputRevision，用它调用 study_planning_record_artifact（type 选 proposal）登记成果。',
      parameters: {
        projectId: {
          type: 'string',
          description: '研学项目编号（p_ 开头）。强烈建议用它：工具自己读最新策划数据，不会出现「你重建了一份空壳数据」的问题。不知道编号就先调 study_list_projects。',
        },
        expectedRevision: { type: 'number', description: '策划工作台显示的版本。指定后，版本不一致则停止生成。' },
        edition: { type: 'string', enum: ['full', 'brief'], description: 'full：内部方案全稿（默认，可能超过放映页数）；brief：另做校方汇报精简版（横版，发送前须核对）。' },
        planning: {
          type: 'json',
          description:
            '【不推荐】直接给一份策划快照。只在拿不到 projectId 时用，而且必须是后端返回的原始结构（金额是整数分、数量是整数千分之一、fields 里每个字段带 label）。自己拼的会被拒收。',
        },
        filename: { type: 'string', description: '文件名（不含扩展名）；缺省用项目名称。' },
        layout: {
          type: 'string',
          enum: ['landscape_16_9', 'portrait_a4', 'portrait_a5'],
          description: '横版 16:9（汇报用，缺省）/ 竖版 A4（打印装订）/ 竖版 A5（口袋本）。',
        },
        overwrite: {
          type: 'boolean',
          description: '同名文件已存在时是否覆盖。默认不覆盖——那份可能已经被精修过。确认要重做才带 true。',
        },
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: (_args, value: any) => [{ type: 'text', text: value.text }],
      },
      async execute(args: {
        projectId?: string
        planning?: unknown
        edition?: 'brief' | 'full'
        expectedRevision?: number
        filename?: string
        layout?: string
        overwrite?: boolean
      }): Promise<any> {
        try {
          let planning = args.planning
          if (typeof args.projectId === 'string' && args.projectId.trim()) {
            planning = await fetchPlanningSnapshot(args.projectId.trim(), {
              base: config.studyApiBase,
              fetchImpl: config.fetchImpl,
            })
          } else if (planning === undefined || planning === null) {
            throw new DeckFileError('missing_project', '要生成方案 PPT 就要给 projectId（p_ 开头的项目编号）；工具自己去后端读策划数据。')
          }
          if (args.expectedRevision !== undefined && (!Number.isSafeInteger(args.expectedRevision) ||
              (planning as { revision?: number })?.revision !== args.expectedRevision)) {
            throw new DeckFileError('planning_revision_conflict', '策划版本已变化，请刷新策划工作台后重新制作。')
          }
          if (args.edition === 'brief' && (!args.projectId?.trim() || (planning as {projectId?:string})?.projectId !== args.projectId.trim())) {
            throw new DeckFileError('brief_project', '请指定当前项目编号，从工作台保存的策划数据制作校方汇报精简版。')
          }
          const managed = args.edition === 'brief' || (!!args.projectId && args.expectedRevision !== undefined)
          if (!managed && /^proposal-(?:edit|source)-/i.test(String(args.filename ?? '').trim())) {
            throw new DeckFileError('reserved_filename', '请选择其他文件名。')
          }
          const result = await generateProposalDeck({
            deckRoot,
            planning,
            edition: args.edition,
            filename: managed ? 'proposal-source-' + randomUUID() : typeof args.filename === 'string' ? args.filename : undefined,
            layout: (args.layout as PageLayoutMode | undefined) ?? 'landscape_16_9',
            fontFace: config.fontFace,
            overwrite: !managed && args.overwrite === true,
          })
          const url = downloadUrl(result.deckPath)
          const warningText = result.warnings.length ? `\n注意：${result.warnings.join(' ')}` : ''
          const status = result.edition === 'brief'
            ? '校方沟通草案，只摘录要点，非完整执行稿'
            : result.draft
            ? `草案（方案已写 ${result.writtenModules}/${result.totalModules} 个模块，或有过期模块）`
            : `方案 12 个模块齐全（${result.writtenModules}/${result.totalModules}）`
          return {
            ok: true,
            deckPath: result.deckPath,
            url,
            title: result.title,
            slideCount: result.slideCount,
            sections: result.sectionTitles,
            edition: result.edition,
            showcasePageLimit: result.showcasePageLimit,
            withinShowcasePageLimit: result.withinShowcasePageLimit,
            inputRevision: result.inputRevision,
            draft: result.draft,
            writtenModules: result.writtenModules,
            totalModules: result.totalModules,
            outOfBoundsTextCount: result.outOfBoundsTextCount,
            warnings: result.warnings,
            text:
              `《${result.title}》方案 PPT 已生成：${result.slideCount} 页，${status}。\n` +
              `文件：${result.deckPath}\n下载链接：${url}\n依据策划数据第 ${result.inputRevision} 版。` +
              warningText +
              (result.edition === 'full' ? '\n这是内部全稿，可能含成本、联系方式，请勿直接转发校方。' : '') +
              '\n下一步：用户要改哪一处就用 study_inspect_slide 看那一页、再用 study_edit_slide 精修（改字改数都不需要重做整份文件）；' +
              `要把这份成果登记到策划工作台，就调用 study_planning_record_artifact（type 选 proposal，url 填上面的下载链接，inputRevision 填 ${result.inputRevision}）。` +
              '你没有打开过这个文件，不要凭印象描述页面长什么样。',
          }
        } catch (error) {
          return errorResult(error)
        }
      },
    })
  )

  ctx.tools.register(
    defineTool({
      name: 'study_generate_deck',
      description:
        '仅用于研学手册；不是校方方案汇报。用户要给校方时用 study_generate_proposal_deck 的 edition=brief，不得以手册替代。' +
        '把一份结构化研学手册 JSON 生成真正的 PPTX（横版 16:9 或竖版 A4/A5）：封面、目录、课程简介、地点、日程总表、每日详情、任务卡、安全须知、行前准备、评价、附录，文字、表格、图形都是可编辑的原生元素，没有整页截图。手册 JSON 的结构和 study_generate_manual 完全一样（顶层就是 meta 与各章节）。生成完会自检页数与文字是否越界，并返回下载链接；之后可以用 study_inspect_slide / study_edit_slide 对某一页做手术式精修。',
      parameters: {
        manual: {
          type: 'json',
          required: true,
          description:
            '完整手册 JSON，顶层直接是 meta 与各章节：{"meta":{"title":"…"},"cover":{…},"intro":{…},"destinations":[…],"schedule":[…],"daily":[…],"tasks":[…],"safety":{…},"packing":{…},"evaluation":{…},"appendix":{…}}。不要在外层再包 manual。',
        },
        filename: { type: 'string', description: '文件名（不含扩展名）；缺省用 meta.title。' },
        layout: {
          type: 'string',
          enum: ['landscape_16_9', 'portrait_a4', 'portrait_a5'],
          description: '横版 16:9（汇报用，缺省）/ 竖版 A4（打印装订）/ 竖版 A5（口袋手册）。',
        },
        overwrite: {
          type: 'boolean',
          description: '同名文件已存在时是否覆盖。默认不覆盖——那份可能已经被精修过。确认要重做才带 true。',
        },
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: (_args, value: any) => [{ type: 'text', text: value.text }],
      },
      async execute(args: {
        manual: unknown
        filename?: string
        layout?: string
        overwrite?: boolean
      }): Promise<any> {
        try {
          if (/^proposal-(?:edit|source)-/i.test(String(args.filename ?? '').trim())) {
            throw new DeckFileError('reserved_filename', '请选择其他文件名。')
          }
          const result = await generateDeckFromManual({
            deckRoot,
            manual: args.manual,
            filename: typeof args.filename === 'string' ? args.filename : undefined,
            layout: (args.layout as PageLayoutMode | undefined) ?? 'landscape_16_9',
            fontFace: config.fontFace,
            overwrite: args.overwrite === true,
          })
          const url = downloadUrl(result.deckPath)
          const warningText = result.warnings.length ? `\n注意：${result.warnings.join(' ')}` : ''
          return {
            ok: true,
            deckPath: result.deckPath,
            url,
            title: result.title,
            slideCount: result.slideCount,
            sections: result.sectionTitles,
            outOfBoundsTextCount: result.outOfBoundsTextCount,
            warnings: result.warnings,
            text:
              `《${result.title}》PPT 已生成：${result.slideCount} 页，章节：${result.sectionTitles.join('、')}。\n` +
              `文件：${result.deckPath}\n下载链接：${url}` +
              warningText +
              '\n下一步：用户要改哪一处就用 study_inspect_slide 看那一页、再用 study_edit_slide 精修；' +
              '要把这份成果登记到策划工作台，就调用 study_planning_record_artifact（type 选 student_handbook，url 填上面的下载链接）。' +
              '你没有打开过这个文件，不要凭印象描述页面长什么样。',
          }
        } catch (error) {
          if (error instanceof DeckFileError) return errorResult(error)
          // 手册校验失败是 agent 最常见的错：把校验器给的逐条原因原样回给它。
          return {
            ok: false,
            error: (error as any)?.code ?? 'generate_failed',
            text: `PPT 没有生成：${error instanceof Error ? error.message : String(error)}`,
          }
        }
      },
    })
  )

  ctx.tools.register(
    defineTool({
      name: 'study_list_decks',
      description:
        '列出「演示文稿目录」里现有的 .pptx 文件（按最近修改排序）。要动某份 PPT 之前先调它确认 deckPath，不要凭空猜文件名。',
      parameters: {},
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: (_args, value: any) => [{ type: 'text', text: value.text }],
      },
      async execute(): Promise<any> {
        const decks = await listDecks(deckRoot)
        const text = decks.length
          ? `演示文稿目录里有 ${decks.length} 份 PPT：\n${decks
              .map((d) => `· ${d.relPath}（${Math.max(1, Math.round(d.sizeBytes / 1024))} KB，改于 ${d.modifiedAt}）`)
              .join('\n')}`
          : '演示文稿目录里还没有 PPT。'
        return { ok: true, decks, text }
      },
    })
  )

  ctx.tools.register(
    defineTool({
      name: 'study_inspect_slide',
      description:
        '读取一份 PPT 里某一页的真实元素清单：每个形状/文本框/表格/图片的编号 idx、类型、坐标尺寸（英寸）、填充描边、文字，以及该元素有几段样式（runCount）。改页之前必须先调它——补丁里的 idx 全靠这里给的编号，runCount>1 的元素改字必须按 run 传 newTextRuns 才不会丢样式。',
      parameters: {
        deckPath: { type: 'string', required: true, description: '演示文稿路径（相对演示文稿目录），例如「开营第一课.pptx」。' },
        slideIndex: { type: 'number', description: '用户明确指定的页码，从 1 开始，按真实放映顺序；有明确页码时优先使用。' },
        stageContext: { type: 'json', description: '可选：宿主提供的当前展播页，只能原样使用，不能猜填。没有有效展播信息时询问页码。' },
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: (_args, value: any) => [{ type: 'text', text: value.text }],
      },
      async execute(args: { deckPath: string; slideIndex?: number; stageContext?: unknown }): Promise<any> {
        try {
          const deck = resolveDeckPath(deckRoot, args.deckPath)
          const open = await openDeck(deck.absPath)
          const target = resolveStageTarget({
            deckPath: deck.relPath, totalPages: open.slides.length,
            explicitPage: args.slideIndex, stage: args.stageContext, documentVersion: open.version,
          })
          const part = pickSlide(open.slides, target.slideIndex)
          const slideXml = await readPartText(open.zip, part.slidePath)
          const inspectionStamp = slideStamp(part.slidePath, slideXml, await readPartText(open.zip, part.relsPath))
          const parsed = parseSpTreeDirectElements(slideXml)
          const truncated = parsed.elements.filter((el) => el.text.trim().length > OUTLINE_TEXT_LIMIT).length
          const header =
            `《${deck.relPath}》第 ${part.displayIndex} 页（共 ${open.slides.length} 页）` +
            (open.slideSize
              ? `，页面尺寸 ${round2(open.slideSize.widthIn)}×${round2(open.slideSize.heightIn)} 英寸`
              : '，页面尺寸读不到') +
            `，共 ${parsed.elements.length} 个元素。`
          const diagnostics = stageDiagnostics(parsed.elements, open.slideSize)
          const layoutHints = new Map(diagnostics.map(item => [item.idx, item.hints]))
          const body = parsed.elements.map((el) => {
            const hints = layoutHints.get(el.idx)
            return describeElement(el) + (hints ? ` ｜ 版面提示：${hints.join('、')}` : '')
          }).join('\n')
          const footer = truncated
            ? `\n注意：有 ${truncated} 个元素的文字超过 ${OUTLINE_TEXT_LIMIT} 字，清单里只给了开头。要改它们请分段处理。`
            : ''
          return {
            ok: true,
            deckPath: deck.relPath,
            slideIndex: part.displayIndex,
            pageSource: target.source,
            inspectionStamp,
            diagnostics,
            totalSlides: open.slides.length,
            slideSize: open.slideSize,
            elements: parsed.elements.map((el) => ({
              idx: el.idx,
              tag: el.tag,
              xIn: el.xIn,
              yIn: el.yIn,
              wIn: el.wIn,
              hIn: el.hIn,
              hasCoords: el.hasCoords,
              fillHex: el.fillHex,
              borderHex: el.borderHex,
              borderWidthPt: el.borderWidthPt,
              dash: el.dash,
              text: el.text,
              runCount: el.runCount,
            })),
            text: `${header}\n定位：${target.source === 'stage' ? '展播厅当前页' : '明确页码'}；本页核对码：${inspectionStamp}。精修时请原样传回。\n${body || '（这一页没有任何可编辑元素）'}${footer}`,
          }
        } catch (error) {
          return errorResult(error)
        }
      },
    })
  )

  ctx.tools.register(
    defineTool({
      name: 'study_edit_slide',
      description:
        '对一份 PPT 的某一页做手术式精修：只改补丁点名的元素，其余元素（插画、表格、字体、配色、坐标）原样保留；改之前自动存一份该页快照，可撤销。补丁是结构化的 JSON：{changeSummary, updateTexts:[{idx,newText,newTextRuns?}], moveResize:[{idx,x,y,deltaX,deltaY,w,h,align}], deleteIndices:[idx], updateTextStyles:[{idx,fontSizePt,colorHex,bold,align}], updateFills:[{idx,solidHex,gradient,removeBorder,borderHex,borderWidthPt}], addGradientRects, duplicateElements, addPrimitiveElements, swapVerticalBands, shiftBands}。坐标单位是英寸。改字前先 study_inspect_slide 拿 idx 与 runCount；runCount>1 时必须传 newTextRuns（长度等于 runCount），否则会报错而不是悄悄把样式压平。补丁被拒绝时文件不会改动。',
      parameters: {
        deckPath: { type: 'string', required: true, description: '演示文稿路径（相对演示文稿目录）。' },
        slideIndex: { type: 'number', required: true, description: '从查看结果取得的具体页码；编辑时不重新跟随展播。' },
        projectId: { type: 'string', description: '从策划工作台展播发出的请求必须原样传回项目编号。三项项目、成果、文稿版本同时传入；创建新稿，原文件保留。' },
        artifactId: { type: 'string', description: '展播绑定的成果编号。' },
        stageVersion: { type: 'string', description: '展播绑定的文件版本。' },
        feedbackRequestId: { type: 'string', description: '展播厅提供的请求编号，原样传回。成功后的 registrationNote 用于登记。' },
        replacementImage: { type: 'json', description: '仅用于用户上传后要求原位换图：{idx,attachment}，idx 是已有图片编号，attachment 原样使用展播提供的一次性临时编号；不可猜或生成。与文字补丁分开执行。' },
        inspectionStamp: { type: 'string', description: '查看该页时返回的核对码。原样传回，若页面有变化则要求重新查看。' },
        patch: { type: 'json', required: true, description: '结构化手术补丁 JSON，字段见工具说明。changeSummary 必填。' },
        autoCompleteAdditions: {
          type: 'boolean',
          description:
            '默认 false。只有当你声明要新增内容却没给出可执行的新增指令时，置 true 让系统按现有样式补一个原生元素；置 true 时结果里会写明系统补了什么。',
        },
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: (_args, value: any) => [{ type: 'text', text: value.text }],
      },
      async execute(args: {
        deckPath: string
        slideIndex: number
        inspectionStamp?: string
        patch: unknown
        projectId?: string
        artifactId?: string
        stageVersion?: string
        feedbackRequestId?: string
        replacementImage?: unknown
        autoCompleteAdditions?: boolean
      }): Promise<any> {
        try {
          const deck = resolveDeckPath(deckRoot, args.deckPath)
          if (handbookPrefix.test(deck.fileName)) throw new DeckFileError('handbook_readonly', '项目手册请先更新正文，再生成新版本，原文件保留。')
          const open = await openDeck(deck.absPath)
          const part = pickSlide(open.slides, Number(args.slideIndex))
          const origXml = await readPartText(open.zip, part.slidePath)
          const origRels = await readPartText(open.zip, part.relsPath)
          if (args.inspectionStamp !== undefined && args.inspectionStamp !== slideStamp(part.slidePath, origXml, origRels)) {
            throw new DeckFileError('stale_slide_inspection', '这一页在查看后发生了变化，文件没改。请重新查看这一页再精修。')
          }
          const stageEdit = [args.projectId, args.artifactId, args.stageVersion].some(v => v !== undefined)
          let source = null
          if (!stageEdit && /^proposal-(?:edit|source)-/i.test(deck.relPath)) throw new DeckFileError('missing_artifact_scope', '请从原项目的展播厅继续修改这份稿件。')
          if (stageEdit) {
            if (!args.projectId || !args.artifactId || args.stageVersion !== open.version || !args.inspectionStamp) {
              throw new DeckFileError('stale_stage', '演示文稿版本已变化或缺少核对信息。请刷新展播、重新查看后再修改。')
            }
            source = await getStageArtifact(args.projectId, args.artifactId, { base: config.studyApiBase, fetchImpl: config.fetchImpl })
            if (source.deckPath !== deck.relPath || source.entry.type !== 'proposal' || source.entry.stale || source.entry.reviewStatus === 'approved' ||
                !Number.isInteger(source.entry.inputRevision) || !Number.isInteger(source.revision)) {
              throw new DeckFileError('read_only_artifact', '只允许对当前项目未审核、有完整版本信息的方案另做新稿。')
            }
          }
          const parsed = parseSpTreeDirectElements(origXml)
          let imageChange = null
          if (args.replacementImage !== undefined) {
            const replacement = args.replacementImage as { idx?: unknown; attachment?: unknown } | null
            if (!source || !config.readStageImage || !replacement || !Number.isSafeInteger(replacement.idx) || typeof replacement.attachment !== 'string') {
              throw new DeckFileError('missing_attachment', '请选择展播中的已上传图片，并查看要替换的元素。')
            }
            const bytes = config.readStageImage(replacement.attachment, args.projectId!, args.artifactId!, args.stageVersion!)
            imageChange = await replaceEmbeddedPng(open.zip, origXml, origRels, Number(replacement.idx), bytes)
          }

          const normalized = normalizeTextPatchTransport(args.patch)
          const sanitized = sanitizeSurgicalPatchInput(normalized)
          const dropped = findDroppedPatchItems(normalized, sanitized)
          if (dropped.length > 0) {
            return {
              ok: false,
              error: 'incomplete_patch',
              text:
                `补丁里有指令不完整，文件未改动：${dropped.join('；')}。` +
                '这些指令没有执行，请补齐必填字段后整份重发（updateTexts 需要 idx 和 newText；按 run 改字时 newText 仍要填，可填空字符串）。',
            }
          }
          const checked = SurgicalPatchSchema.safeParse(sanitized)
          if (!checked.success) {
            const detail = checked.error.issues
              .slice(0, 6)
              .map((issue) => `${issue.path.join('.') || '(根)'}: ${issue.message}`)
              .join('；')
            return {
              ok: false,
              error: 'invalid_patch',
              text: `补丁格式不对，文件未改动：${detail}`,
            }
          }
          const patch = checked.data
          if (args.replacementImage !== undefined && (args.autoCompleteAdditions ||
              Object.entries(patch).some(([key, value]) => key !== 'changeSummary' && (Array.isArray(value) ? value.length : value != null)))) {
            throw new DeckFileError('mixed_image_patch', '换图与其他精修请分别处理，避免改到别的元素。')
          }

          const maxRight = parsed.elements.reduce(
            (max, el) => (el.hasCoords ? Math.max(max, el.xIn + el.wIn) : max),
            0
          )
          const maxBottom = parsed.elements.reduce(
            (max, el) => (el.hasCoords ? Math.max(max, el.yIn + el.hIn) : max),
            0
          )
          const slideWidthIn = open.slideSize?.widthIn ?? (maxRight > 1 ? maxRight : 13.333)
          const slideHeightIn = open.slideSize?.heightIn ?? (maxBottom > 1 ? maxBottom : 7.5)

          let autoCompletion: { autoCompleted: boolean; strategy: string | null } | null = null
          if (args.autoCompleteAdditions) {
            autoCompletion = autoCompleteMissingAdditionPatch({
              patch,
              elements: parsed.elements,
              normalizedInstruction: patch.changeSummary,
              slideWidthIn,
              slideHeightIn,
            })
          }

          const result = applySurgicalPatchToSlideXml({
            origSlideXml: origXml,
            patch,
            normalizedInstruction: patch.changeSummary,
            elements: parsed.elements,
            slideWidthIn,
            slideHeightIn,
          })

          if (!result.xmlChanged && !imageChange) {
            return {
              ok: true,
              xmlChanged: false,
              deckPath: deck.relPath,
              slideIndex: part.displayIndex,
              changeSummary: patch.changeSummary,
              text:
                `《${deck.relPath}》第 ${part.displayIndex} 页没有发生任何改动，文件未写入，也没有产生撤销快照。` +
                '如果确实要改，请核对 idx 与文字是否和 study_inspect_slide 看到的一致。',
            }
          }

          const target = source ? resolveDeckPath(deckRoot, 'proposal-edit-' + randomUUID() + '.pptx') : deck
          const snapshot = await writeSnapshot({
            deckRoot,
            deck: target,
            slideIndex: part.displayIndex,
            slidePath: part.slidePath,
            afterStamp: slideStamp(part.slidePath, imageChange?.slideXml ?? result.updatedXml, imageChange?.relsXml ?? origRels),
            slideXml: origXml,
            relsXml: origRels,
            changeSummary: patch.changeSummary,
            keep,
          })
          open.zip.file(part.slidePath, imageChange ? imageChange.slideXml : result.updatedXml)
          if (imageChange) {
            open.zip.file(part.relsPath, imageChange.relsXml)
            open.zip.file(imageChange.media, imageChange.png)
            open.zip.file('[Content_Types].xml', imageChange.updatedTypes)
          }
          if (source) await fs.writeFile(target.absPath, await open.zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }), { flag: 'wx', mode: 0o600 })
          else await saveDeck(target.absPath, open.zip)

          const registrationNote = source ? feedbackNote(args.feedbackRequestId, args.artifactId, 'edit', part.displayIndex) : undefined
          const counts = [
            `改字 ${result.textUpdatedCount}`,
            `改样式 ${result.textStyleUpdatedCount}`,
            `移动/缩放 ${result.movedCount}`,
            `删除 ${result.deletedCount}`,
            `改填充 ${result.fillUpdatedCount}`,
            `新增渐变 ${result.gradientAddedCount}`,
            `复制元素 ${result.duplicatedCount}`,
            `新增原生元素 ${result.primitiveAddedCount}`,
          ].join('，')
          const flattenWarning = result.flattenedRunCount
            ? `\n注意：有 ${result.flattenedRunCount} 段富文本样式被压平成了首段样式（因为只传了 newText）。` +
              '如果这些文字原本有不同字号/颜色，请撤销后改用 newTextRuns 逐段替换。'
            : ''
          const autoNote = autoCompletion?.autoCompleted
            ? `\n系统自动补全了新增内容（策略：${autoCompletion.strategy}），这不是你补丁里写的，请核对效果。`
            : ''
          return {
            ok: true,
            xmlChanged: true,
            deckPath: target.relPath,
            imageReplaced: !!imageChange,
            ...(registrationNote ? { registrationNote } : {}),
            ...(source ? { url: downloadUrl(target.relPath), projectId: args.projectId, title: source.entry.title + '（精修稿）',
              inputRevision: source.entry.inputRevision, expectedRevision: source.revision } : {}),
            slideIndex: part.displayIndex,
            totalSlides: open.slides.length,
            changeSummary: patch.changeSummary,
            snapshotId: snapshot.id,
            snapshotSavedAt: snapshot.savedAt,
            deletedCount: result.deletedCount,
            movedCount: result.movedCount,
            textUpdatedCount: result.textUpdatedCount,
            textStyleUpdatedCount: result.textStyleUpdatedCount,
            fillUpdatedCount: result.fillUpdatedCount,
            gradientAddedCount: result.gradientAddedCount,
            duplicatedCount: result.duplicatedCount,
            primitiveAddedCount: result.primitiveAddedCount,
            flattenedRunCount: result.flattenedRunCount,
            autoCompletion,
            text:
              `《${target.relPath}》第 ${part.displayIndex} 页已改：${counts}${imageChange ? '，替换图片 1' : ''}。` +
              (source ? `\n原件未改。新文件：${downloadUrl(target.relPath)}。请用 study_planning_record_artifact 登记为 proposal 草稿，projectId=${args.projectId}、expectedRevision=${source.revision}、inputRevision=${source.entry.inputRevision}，标题「${source.entry.title}（精修稿）」。不要代替用户审核。` : '') +
              (registrationNote ? `\n登记成果时请将 note 原样填写为 ${registrationNote}，以便回到第 ${part.displayIndex} 页。` : '') +
              `\n改动说明：${patch.changeSummary}` +
              `\n已存撤销快照（${snapshot.savedAt}），要回退用 study_undo_slide。` +
              flattenWarning +
              autoNote,
          }
        } catch (error) {
          return errorResult(error)
        }
      },
    })
  )

  ctx.tools.register(
    defineTool({
      name: 'study_undo_slide',
      description:
        '把一份 PPT 的某一页撤销回上一次修改之前的样子（只回滚这一页，其它页不动）。每页最多保留最近几次快照；要撤销更早的改动可以连续调用。',
      parameters: {
        deckPath: { type: 'string', required: true, description: '演示文稿路径（相对演示文稿目录）。' },
        slideIndex: { type: 'number', required: true, description: '第几页，从 1 开始。' },
        projectId: { type: 'string', description: '展播中的项目编号；和成果、稿件版本一起传，另存撤销稿。' },
        artifactId: { type: 'string', description: '展播中的成果编号。' },
        stageVersion: { type: 'string', description: '展播显示的稿件版本。' },
        feedbackRequestId: { type: 'string', description: '展播厅提供的请求编号，原样传回。成功后的 registrationNote 用于登记。' },
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: (_args, value: any) => [{ type: 'text', text: value.text }],
      },
      async execute(args: { deckPath: string; slideIndex: number; projectId?: string; artifactId?: string; stageVersion?: string; feedbackRequestId?: string }): Promise<any> {
        try {
          const deck = resolveDeckPath(deckRoot, args.deckPath)
          if (handbookPrefix.test(deck.fileName)) throw new DeckFileError('handbook_readonly', '项目手册请先更新正文，再生成新版本，原文件保留。')
          const slideIndex = Number(args.slideIndex)
          const snapshots = await listSnapshots(deckRoot, deck.deckKey, slideIndex)
          if (snapshots.length === 0) {
            return {
              ok: false,
              error: 'no_snapshot',
              text: `《${deck.relPath}》第 ${slideIndex} 页没有可撤销的快照，文件未改动。`,
            }
          }
          const latest = snapshots[0]
          const snap = await readSnapshot(deckRoot, deck.deckKey, slideIndex, latest.id)
          const open = await openDeck(deck.absPath)
          const part = pickSlide(open.slides, slideIndex)
          let source = null
          if ([args.projectId, args.artifactId, args.stageVersion].some(v => v !== undefined)) {
            if (!args.projectId || !args.artifactId || args.stageVersion !== open.version) throw new DeckFileError('stale_stage', '文稿已变化，请刷新展播再撤销。')
            source = await getStageArtifact(args.projectId, args.artifactId, { base: config.studyApiBase, fetchImpl: config.fetchImpl })
            if (source.deckPath !== deck.relPath || source.entry.type !== 'proposal' || source.entry.stale || source.entry.reviewStatus === 'approved') {
              throw new DeckFileError('read_only_artifact', '只能在当前项目未审核的方案上另做撤销稿。')
            }
          } else if (/^proposal-(?:edit|source)-/i.test(deck.relPath)) throw new DeckFileError('missing_artifact_scope', '请从原项目的展播厅操作。')
          // Older snapshots have no stamp. New snapshots apply only to the exact edited page.
          if (snap.afterStamp && snap.afterStamp !== slideStamp(part.slidePath, await readPartText(open.zip, part.slidePath), await readPartText(open.zip, part.relsPath)))
            throw new DeckFileError('no_snapshot', '本页已被替换，旧快照不适用，文件未改动。')
          open.zip.file(part.slidePath, snap.slideXml)
          if (snap.relsXml) open.zip.file(part.relsPath, snap.relsXml)
          const target = source ? resolveDeckPath(deckRoot, 'proposal-edit-' + randomUUID() + '.pptx') : deck
          if (source) await fs.writeFile(target.absPath, await open.zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }), { flag: 'wx', mode: 0o600 })
          else {
            await saveDeck(deck.absPath, open.zip)
            await consumeSnapshot(deckRoot, deck.deckKey, slideIndex, latest.id)
          }
          const registrationNote = source ? feedbackNote(args.feedbackRequestId, args.artifactId, 'undo', slideIndex) : undefined
          const remaining = source ? 0 : snapshots.length - 1
          return {
            ok: true,
            deckPath: target.relPath,
            ...(source ? { url: downloadUrl(target.relPath), projectId: args.projectId, title: source.entry.title + '（撤销稿）',
              inputRevision: source.entry.inputRevision, expectedRevision: source.revision } : {}),
            slideIndex,
            ...(registrationNote ? { registrationNote } : {}),
            restoredFrom: snap.meta.savedAt,
            restoredChangeSummary: snap.meta.changeSummary,
            remainingSnapshots: remaining,
            text:
              `《${deck.relPath}》第 ${slideIndex} 页已撤销回 ${snap.meta.savedAt} 的状态` +
              `（撤销的是这次改动：${snap.meta.changeSummary}）。` +
              (source ? `原件未改，请登记撤销稿 ${downloadUrl(target.relPath)}，expectedRevision=${source.revision}、inputRevision=${source.entry.inputRevision}。` :
                remaining > 0 ? `这一页还可以再撤销 ${remaining} 次。` : '这一页没有更早的快照了。') +
              (registrationNote ? `\n登记成果时请将 note 原样填写为 ${registrationNote}，以便回到第 ${slideIndex} 页。` : ''),
          }
        } catch (error) {
          return errorResult(error)
        }
      },
    })
  )
}
