import { storedOffice } from './stored-office.ts'
/**
 * 研学手册 Host 插件（薄层）。
 *
 * 管线：手册 JSON → 校验 → artifact-services Office spec → python-docx DOCX
 * → OOXML 校验 → 宿主 LibreOffice Kit 转 PDF → /study-manual/files 预览下载。
 * 同时注册 `yanxue-manual-writing` 技能，把文体规范交给 Agent。
 */
import { createReadStream, existsSync, mkdirSync, mkdtempSync, rmSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { cleanTitle, ManualValidationError, validateManual, type Manual } from './manual-schema.ts'
import { SimpleDocValidationError, validateSimpleDoc } from './simple-doc-schema.ts'
import { readTripDocument, tripMarkdownToSimpleDoc, TripDocumentError } from './trip-markdown.ts'
import { buildOfficeSpec } from './render-spec.ts'
import { buildSimpleOfficeSpec } from './simple-doc-render.ts'
import { OfficeRuntime, OfficeRuntimeError, readJsonFile, sanitizeFileName, type PdfFontReport } from './office-runtime.ts'

export const name = 'dsh-study-manual'
export const inject = ['tools', 'webServer', 'skills']

export const SIMPLE_TOOL_NAME = 'study_generate_document'

function safeJson(text: string): unknown { try { return JSON.parse(text) } catch { return null } }

export interface Config {
  studyApiBase?: string
  /** Python 解释器绝对路径；缺省读 DSH_OFFICE_PYTHON，再探测 PATH 中的 python3。 */
  pythonPath?: string
  /** 宿主 runtime 目录（含 @deepseek-ai/libreoffice-kit），用于 PDF 转换。 */
  hostRuntime?: string
  /** 显式指定 LibreOffice Kit CLI（优先于 hostRuntime 推导）。 */
  libreofficeKitCli?: string
  /** 产物根目录；缺省 harness-poc/manual-demo。 */
  outputDir?: string
  /** 中文正文字体；缺省 PingFang SC（macOS）。Linux/Windows 部署时改成 Noto Sans CJK SC / 微软雅黑。 */
  fontFamily?: string
}

const here = dirname(fileURLToPath(import.meta.url))
const pluginRoot = resolve(here, '..')
const defaultOutputDir = resolve(here, '..', '..', '..', 'manual-demo')
const TOOL_NAME = 'study_generate_manual'

interface ManualRecord {
  id: string
  title: string
  createdAt: string
  docx: string
  pdf: string | null
  docxUrl: string
  pdfUrl: string | null
  pageCount: number | null
  chapters: string[]
  wordCount: number
  tableCount: number
  dayCount: number
  taskCount: number
  warnings: string[]
  /** PDF 是否通过字体自检；null 表示未检查（转换失败或自检脚本不可用）。 */
  pdfUsable?: boolean | null
  /** PDF 被拦下时给用户看的明确原因（缺中文字体会渲染成白纸）。 */
  pdfBlockedReason?: string | null
}

/** 把字体自检结果翻译成运营人员能看懂、有下一步的提示。 */
function describePdfFontProblem(report: PdfFontReport): string {
  const names = [...new Set((report.fonts ?? [])
    .filter(font => font.embedded)
    .map(font => font.baseFont.replace(/^[A-Z]{6}\+/, ''))
    .filter(Boolean))]
  const detected = names.length ? `检测到：${names.slice(0, 4).join('、')}` : '没有检测到任何已嵌入字体'
  if (report.reason === 'cjk_text_without_cjk_font') {
    return `PDF 没有嵌入中文字体（${detected}），打开会是一张白纸，所以这次不提供 PDF。DOCX 的中文是正常的，请先下载 DOCX。`
  }
  return `PDF 没有嵌入可显示正文的字体（${detected}），打开可能是空白，所以这次不提供 PDF。DOCX 的中文是正常的，请先下载 DOCX。`
}

/** 工具结果的文字摘要：PDF 被字体自检拦下时，绝不能继续引导用户打开 PDF。 */
function renderToolText(value: any): string {
  const pdfLine = value.pdfUrl
    ? `PDF：${value.pdfUrl}`
    : `PDF 未生成${value.pdfBlockedReason ? `：${value.pdfBlockedReason}` : '，可下载 DOCX。'}`
  const delivery = value.pdfUrl
    ? '交付说明：此结果卡片上已自动渲染「打开 PDF」「下载 DOCX」按钮，用户点「打开 PDF」即可在浏览器预览，这就是唯一的预览方式。你无法读取文件内容，不要用 web_fetch 抓这些链接或本地路径（抓不到），也不要试图贴出文件正文充当预览；用户要预览时指引他点按钮即可。'
    : '交付说明：结果卡片上只有「下载 DOCX」按钮，DOCX 的中文是正常的。本轮没有可用的 PDF，不要引导用户打开 PDF，也不要用 web_fetch 抓链接或本地路径；请告诉用户先下载 DOCX，或稍后重新生成。'
  return `《${value.title}》已生成：${value.pageCount ? `${value.pageCount} 页，` : ''}约 ${value.wordCount} 字。\nDOCX：${value.docxUrl}\n${pdfLine}${value.warnings?.length ? `\n注意：${value.warnings.join(' ')}` : ''}\n${delivery}`
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(body))
}

async function readJson(req: IncomingMessage): Promise<Record<string, any>> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += (chunk as Buffer).length
    if (size > 4 * 1024 * 1024) throw new OfficeRuntimeError('body_too_large', '请求体过大')
    chunks.push(chunk as Buffer)
  }
  const text = Buffer.concat(chunks).toString('utf8')
  return text ? JSON.parse(text) as Record<string, any> : {}
}

function slugify(value: string): string {
  const slug = value.replace(/[\\/:*?"<>|\0\s]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60)
  return slug || 'manual'
}

function stamp(date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
}

export function apply(ctx: Context, config: Config = {}): void {
  const outputDir = resolve(config.outputDir ?? defaultOutputDir)
  const runtime = new OfficeRuntime({ pythonPath: config.pythonPath, hostRuntime: config.hostRuntime, libreofficeKitCli: config.libreofficeKitCli })

  const listManuals = (): ManualRecord[] => {
    if (!existsSync(outputDir)) return []
    const records: ManualRecord[] = []
    for (const entry of readdirSync(outputDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const resultPath = join(outputDir, entry.name, 'result.json')
      if (!existsSync(resultPath)) continue
      try { records.push(readJsonFile<ManualRecord>(resultPath)) } catch { /* skip damaged entry */ }
    }
    return records.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  }

  const generate = async (input: unknown, filename?: string): Promise<ManualRecord> => {
    const { manual, stats, warnings: validationWarnings } = validateManual(input, filename)
    const title = manual.meta.title
    return generateFromSpec({
      spec: buildOfficeSpec(manual, { eastAsiaFont: config.fontFamily }) as unknown as Record<string, unknown>,
      title, filename: cleanTitle(filename ?? '') || title,
      extraWarnings: validationWarnings,
      recordExtras: {
        chapters: stats.chapters, wordCount: stats.wordCount, tableCount: stats.tableCount,
        dayCount: stats.dayCount, taskCount: stats.taskCount,
      },
    })
  }

  /** 通用公文文档（通知/预案等）：结构与手册无关，扁平 sections。 */
  const generateSimple = async (input: unknown, filename?: string, maxPages?: number): Promise<ManualRecord> => {
    if (input && typeof input === 'object' && ('document' in input || 'doc' in input))
      throw new SimpleDocValidationError(['document 多嵌套了一层。正确参数示例 {"document":{"meta":{"title":"报价"},"sections":[{"heading":"费用","paragraphs":["待核对"]}]}}。回执标题放在 document.attachment.title。'])
    const { doc, warnings: validationWarnings } = validateSimpleDoc(input)
    if (maxPages !== undefined && (!Number.isSafeInteger(maxPages) || maxPages < 1)) {
      throw new SimpleDocValidationError(['maxPages 必须是正整数'])
    }
    const title = doc.meta.title
    const tableCount = doc.sections.reduce((sum, s) => sum + (s.tables?.length ?? 0), 0) + (doc.attachment?.tables?.length ?? 0)
    const body = [...doc.sections, ...(doc.attachment ? [doc.attachment] : [])]
    const wordCount = body.reduce((sum, section) => sum +
      (section.paragraphs ?? []).join('').length +
      (section.tables ?? []).flatMap(table => table.rows.flat()).join('').length, 0) +
      doc.sections.flatMap(section => section.lists ?? []).flatMap(list => list.items).join('').length
    // Only clean up directories exclusively allocated to this capped request.
    let workDir: string | undefined
    if (maxPages !== undefined) {
      mkdirSync(outputDir, { recursive: true })
      workDir = mkdtempSync(join(outputDir, `${stamp()}-${slugify(filename ?? title)}-`))
    }
    try {
      return await generateFromSpec({
        workDir, maxPages,
        spec: buildSimpleOfficeSpec(doc, { eastAsiaFont: config.fontFamily }) as unknown as Record<string, unknown>,
        title, filename,
        extraWarnings: validationWarnings,
        recordExtras: {
          chapters: [`${doc.sections.length} 章${doc.attachment ? '（附回执）' : ''}`],
          wordCount, tableCount, dayCount: 0, taskCount: 0,
        },
      })
    } catch (error) {
      if (workDir) rmSync(workDir, { recursive: true, force: true })
      throw error
    }
  }

  const generateFromSpec = async (input: {
    spec: Record<string, unknown>; title: string; filename?: string
    workDir?: string; maxPages?: number
    extraWarnings: string[]
    recordExtras: { chapters: string[]; wordCount: number; tableCount: number; dayCount: number; taskCount: number }
  }): Promise<ManualRecord> => {
    const { title } = input
    const validationWarnings = input.extraWarnings
    const workDir = input.workDir ?? join(outputDir, `${stamp()}-${slugify(input.filename ?? title)}`)
    const id = basename(workDir)
    const docxName = sanitizeFileName(input.filename ?? title, '.docx')
    const spec = input.spec
    const created = await runtime.createDocument({ projectRoot: workDir, outputName: docxName, spec })
    writeFileSync(join(workDir, 'manual.office-spec-source.json'), JSON.stringify(spec, null, 2))

    const converted = await runtime.convertToPdf({ projectRoot: workDir, docxName: created.relativePath })
    if (input.maxPages !== undefined) {
      const pages = converted.ok ? converted.pageCount : undefined
      if (!pages || !Number.isSafeInteger(pages) || pages < 1) {
        throw new SimpleDocValidationError(['未能核实排版页数，本次未保存文件。'])
      }
      if (pages > input.maxPages) {
        const chars = input.recordExtras.wordCount
        const target = Math.floor(chars * input.maxPages / pages)
        throw new SimpleDocValidationError([`排版后是 ${pages} 页，超过要求的 ${input.maxPages} 页。本次正文约 ${chars} 字，按这个结构 ${input.maxPages} 页最多约 ${target} 字，请把正文删到 ${target} 字以内再试。请保留页数上限，精简表格并预留回执页。重排参考 ${JSON.stringify({maxPages:input.maxPages,actualPages:pages,targetChars:target})}。`])
      }
    }
    const warnings: string[] = [...validationWarnings]
    let pdfAbsolute: string | null = null
    let pdfRelative: string | null = null
    let pageCount: number | null = null
    let pdfUsable: boolean | null = null
    let pdfBlockedReason: string | null = null

    if (!converted.ok) {
      warnings.push(`PDF 未生成：${converted.reason}（DOCX 仍可下载）`)
    } else {
      // missingFonts 只说明「DOCX 声明的字体没装」；字体被成功替换时 PDF 仍然
      // 正常。直接检查渲染出来的 PDF：文档含中文却没有任何 CJK 字体时（典型是
      // 只剩 OpenSymbol），不再把白纸 PDF 交给用户。
      const fontReport = await runtime.inspectPdfFonts(converted.absolutePath)
        .catch((error): PdfFontReport => ({ ok: false, error: String(error) }))
      pdfUsable = fontReport.ok ? fontReport.usable ?? true : null
      if (fontReport.ok && fontReport.usable === false) {
        pdfBlockedReason = describePdfFontProblem(fontReport)
      } else {
        pdfAbsolute = converted.absolutePath
        pdfRelative = converted.relativePath
        pageCount = converted.pageCount ?? null
        if (!fontReport.ok) {
          warnings.push('PDF 已生成，但字体自检没完成，无法确认中文是否可见；如打开为空白请下载 DOCX。')
        }
      }
    }

    const record: ManualRecord = {
      id, title, createdAt: new Date().toISOString(),
      docx: join(workDir, created.relativePath),
      pdf: pdfAbsolute,
      docxUrl: `/study-manual/files/${encodeURIComponent(id)}/${encodeURIComponent(created.relativePath)}`,
      pdfUrl: pdfRelative ? `/study-manual/files/${encodeURIComponent(id)}/${encodeURIComponent(pdfRelative)}` : null,
      pageCount,
      chapters: input.recordExtras.chapters, wordCount: input.recordExtras.wordCount, tableCount: input.recordExtras.tableCount,
      dayCount: input.recordExtras.dayCount, taskCount: input.recordExtras.taskCount, warnings,
      pdfUsable, pdfBlockedReason,
    }
    writeFileSync(join(workDir, 'result.json'), JSON.stringify(record, null, 2))
    return record
  }

  // ---- Agent tool -------------------------------------------------------------------

  ctx.tools.register(defineTool({
    name: 'study_make_handbook_document',
    description: '按已核对的学生或教师手册正文制作一份 Word 或 PDF。只含六章，待补内容另标。下载核验后另行登记，不能替用户审核。',
    parameters: {
      projectId: { type: 'string', required: true, description: '项目编号' },
      audience: { type: 'string', required: true, enum: ['student','teacher'], description: '学生或教师' },
      expectedRevision: { type: 'number', required: true, description: '当前策划版本' },
      handbookVersion: { type: 'number', required: true, description: '手册版本' },
      format: { type: 'string', required: true, enum: ['docx','pdf'], description: 'Word 或 PDF' },
    },
    output: { schema: { type:'object', additionalProperties:true }, render: (_args, value: any) => [{ type:'text', text:value.text }] },
    async execute(args: Parameters<typeof storedOffice>[0]) {
      const result = await storedOffice(args, runtime, config)
      return { ...result, text: `《${result.title}》六章版已制作。下载：${result.url}。依据策划第 ${result.inputRevision} 版，手册第 ${result.handbookVersion} 版。未登记或审核。` }
    },
  }))

  ctx.tools.register(defineTool({
    name: TOOL_NAME,
    description: '把一份结构化研学手册 JSON 生成真正的 DOCX 和 PDF（A4 纵向、中文字体、表格、分页、页码），返回可预览/下载的链接。写内容前先加载 yanxue-manual-writing 技能，按其中的十章骨架和三段式课程目标撰写；不要用 lorem 或占位内容。任务卡、安全须知和评价页必须有内容。必须遵守的结构：manual 参数的值本身顶层就是 {"meta":{"title":"…"}, …}——meta 是必需对象且 title 非空，十章 cover/intro/destinations/schedule/daily/tasks/safety/packing/evaluation/appendix 与 meta 平级；千万不要把内容再包一层 {manual:{…}}，也不要把章节嵌进 intro.objectives；evaluation.selfCheck 必须是对象数组 [{"item":"…","levels":["优秀","合格","待提升"]}]，不能写成字符串或 [["…",[…]]] 简写。',
    parameters: {
      manual: { type: 'json', required: true, description: '完整手册 JSON。它的顶层直接就是 meta 与各章节：{"meta":{"title":"…"},"cover":{…},"intro":{…},…}——不要在外层再包 manual 或任何键。顶层字段：meta, cover, intro, destinations, schedule, daily, tasks, safety, packing, evaluation, appendix；完整示例见 yanxue-manual-writing 技能。' },
      filename: { type: 'string', description: '文件名（不含扩展名），例如「探秘喀斯特-地质研学3日」；缺省用 meta.title。' },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value: any) => [{
        type: 'text',
        text: renderToolText(value),
      }],
      presentationMeta: (_args, value) => value,
    },
    async execute(args: { manual: unknown; filename?: string }) {
      const record = await generate(args.manual, args.filename)
      return record as any
    },
  }))

  // ---- 通用公文文档工具（2026-12-10 排版改版） --------------------------------------
  // 行前通知/安全预案/告家长书/报价单等单件文件：扁平章节结构，公文版式
  // （黑体标题、仿宋正文四号字、首行缩进、落款右对齐、可附裁剪回执页），
  // 不再有手册的封面/目录/十章骨架。

  ctx.tools.register(defineTool({
    name: SIMPLE_TOOL_NAME,
    description: '把一份单件公文类文件（行前通知/告家长书、安全应急预案、课程方案、报价单、分工安排等）生成真正的 DOCX 和 PDF（A4 公文版式：黑体标题居中、正文首行缩进、落款右对齐、可附裁剪线回执页），返回可预览/下载的链接。用户要求「一页 / 两页 / 不超过 N 页」时必须传 maxPages。只用于单件文件——研学手册（学生用的学习手册，有封面目录任务卡）必须用 study_generate_manual。结构：顶层直接是 {"meta":{"title":"…"},"sections":[{"heading":"…","paragraphs":["…"],"lists":[…],"tables":[…]}]}，章节标题不要带编号（排版自动加「一、二、三」）；正文分条优先用「1. 2. 3.」编号列表（ordered 设为 true，条目只写正文）；表格可以缺省列宽（自动均分）；需要回执时放 attachment（自动另起一页附裁剪线）；落款放 signoff（右对齐）。不要包外层 document/doc 键。',
    parameters: {
      maxPages: { type: 'integer', description: '最多允许的排版页数（正整数）。' },
      fromTrip: { type: 'json', description: '【团单文件优先用这个】{"tripId":"团单编号","document":"文件 key，如 pre-trip-notice"}。直接读取这份文件在团单里已通过检查的正文来排版，一字不改——不要再自己写 document。填了它就不要填 document。' },
      document: { type: 'json', description: '（没有对应团单文件时才用）完整文档 JSON。顶层直接就是 meta、sections、可选 signoff 与 attachment：{"meta":{"title":"…","subtitle":"…","organization":"…","date":"…"},"sections":[{"heading":"活动安排","paragraphs":["正文段……"],"lists":[{"ordered":true,"items":["…"]}],"tables":[{"rows":[["表头","…"],["…","…"]],"header":true}]}],"signoff":["××学校","2027 年 5 月 8 日"],"attachment":{"title":"行前通知回执","signatureLines":["学生姓名：＿＿＿　班级：＿＿＿"]}}' },
      filename: { type: 'string', description: '文件名（不含扩展名），例如「青铜文明一日研学-行前通知」；缺省用 meta.title。' },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value: any) => [{
        type: 'text',
        text: renderToolText(value),
      }],
      presentationMeta: (_args, value) => value,
    },
    async execute(args: { document?: unknown; fromTrip?: unknown; filename?: string; maxPages?: number }) {
      let input = args.document
      let filename = args.filename
      if (args.fromTrip !== undefined && args.fromTrip !== null) {
        if (args.document !== undefined && args.document !== null) throw new SimpleDocValidationError(['fromTrip 和 document 只能填一个：团单文件用 fromTrip，不要再自己写 document。'])
        const ref = (typeof args.fromTrip === 'string' ? safeJson(args.fromTrip) : args.fromTrip) as { tripId?: unknown; document?: unknown } | null
        if (!ref || typeof ref.tripId !== 'string' || typeof ref.document !== 'string') throw new SimpleDocValidationError(['fromTrip 应为 {"tripId":"团单编号","document":"文件 key"}。'])
        try { input = tripMarkdownToSimpleDoc(readTripDocument(ref.tripId, ref.document)) } catch (error) {
          if (error instanceof TripDocumentError) throw new SimpleDocValidationError([error.message])
          throw error
        }
      } else if (input === undefined || input === null) {
        throw new SimpleDocValidationError(['缺少内容：团单文件用 fromTrip，其他文件用 document。'])
      }
      const record = await generateSimple(input, filename, args.maxPages)
      return record as any
    },
  }))

  // ---- Skill ------------------------------------------------------------------------

  const guidePath = join(pluginRoot, 'references', 'yanxue-manual-guide.md')
  ctx.effect(() => (ctx as any).skills.register({
    name: 'yanxue-manual-writing',
    description: '研学手册写作规范：十章骨架、三维课程目标、日程负责人列、任务卡与评价页写法、合规声明，以及 study_generate_manual 的 JSON 结构。',
    content: readFileSync(guidePath, 'utf8'),
    source: 'runtime',
  }))

  // 手册与团单的技能名称、说明和正文共用同一份发布输入。
  const knowledgeDir = join(pluginRoot, 'references', 'domain')
  const domainSkills: { file: string; name: string; description: string }[] =
    JSON.parse(readFileSync(join(knowledgeDir, 'index.json'), 'utf8'))
  for (const sk of domainSkills) {
    const p = join(knowledgeDir, sk.file)
    ctx.effect(() => (ctx as any).skills.register({
      name: sk.name,
      description: sk.description,
      content: readFileSync(p, 'utf8'),
      source: 'runtime',
    }))
  }

  // ---- HTTP routes ------------------------------------------------------------------

  ctx.effect(() => (ctx as any).webServer.register({
    kind: 'prefix',
    path: '/study-manual',
    handler: async (req: IncomingMessage, res: ServerResponse) => {
      const url = new URL(req.url ?? '/', 'http://localhost')
      try {
        if (req.method === 'GET' && url.pathname.startsWith('/study-manual/files/')) {
          const rest = decodeURIComponent(url.pathname.slice('/study-manual/files/'.length))
          const [manualId, ...nameParts] = rest.split('/')
          const fileName = nameParts.join('/')
          if (!manualId || !fileName || fileName.includes('..') || manualId.includes('..')) {
            json(res, 400, { error: 'invalid_path', message: '文件路径无效' }); return
          }
          const filePath = resolve(outputDir, manualId, fileName)
          if (!filePath.startsWith(resolve(outputDir, manualId) + '/') || !existsSync(filePath) || !statSync(filePath).isFile()) {
            json(res, 404, { error: 'not_found', message: '文件不存在' }); return
          }
          const type = fileName.toLowerCase().endsWith('.pdf') ? 'application/pdf'
            : fileName.toLowerCase().endsWith('.docx') ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
            : fileName.toLowerCase().endsWith('.png') ? 'image/png' : 'application/octet-stream'
          res.writeHead(200, {
            'content-type': type,
            'content-disposition': `inline; filename*=UTF-8''${encodeURIComponent(fileName)}`,
            'cache-control': 'private, max-age=60',
          })
          createReadStream(filePath).pipe(res)
          return
        }
        if (req.method === 'GET' && url.pathname === '/study-manual/api/health') {
          let toolRegistered = false
          try { toolRegistered = Boolean((ctx as any).tools.get?.(TOOL_NAME)) } catch { /* not exposed */ }
          let skillRegistered = false
          try {
            const listed = await (ctx as any).skills.list()
            const candidates = Array.isArray(listed) ? listed : listed?.candidates ?? []
            skillRegistered = candidates.some((candidate: any) => candidate?.name === 'yanxue-manual-writing')
          } catch { /* not exposed */ }
          json(res, 200, {
            ok: true, outputDir, tool: TOOL_NAME, toolRegistered,
            skill: 'yanxue-manual-writing', skillRegistered,
            pythonPath: config.pythonPath ?? process.env.DSH_OFFICE_PYTHON ?? null, pdf: true,
          })
          return
        }
        if (req.method === 'GET' && url.pathname === '/study-manual/api/manuals') {
          json(res, 200, { manuals: listManuals() })
          return
        }
        if (req.method === 'POST' && url.pathname === '/study-manual/api/generate') {
          const body = await readJson(req)
          const record = await generate(body.manual, typeof body.filename === 'string' ? body.filename : undefined)
          json(res, 200, record)
          return
        }
        json(res, 404, { error: 'not_found', message: '没有这个操作' })
      } catch (error) {
        const status = error instanceof ManualValidationError || error instanceof SimpleDocValidationError ? 400 : error instanceof OfficeRuntimeError ? 500 : 500
        json(res, status, {
          error: (error as any)?.code ?? 'internal',
          message: (error as Error).message,
          ...(error instanceof ManualValidationError || error instanceof SimpleDocValidationError ? { issues: error.issues } : {}),
        })
      }
    },
  }))
}

export type { Manual }
