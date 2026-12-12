/**
 * 最小 Office 运行时：只保留 artifact-services `office.js` 的 DOCX 调用链。
 *
 * 裁剪说明（相对 @eduwork/dsh-artifact-services@0.3.4）：
 * - 保留 `structuredSpec` 的边界语义：对象、非双重编码、大小上限；
 * - 保留 `runOffice` 的 python 调用约定：-I -B -X utf8、项目根目录沙箱、
 *   JSON report、失败带 stderr；解释器由 DSH_OFFICE_PYTHON 指定；
 * - 只留 document.create / document.validate，删掉 spreadsheet / presentation /
 *   pdf / speech / media / transcription 的契约与模块；
 * - PDF 不再经 official-office.js 的 provider 注入，直接调用宿主已安装的
 *   @deepseek-ai/libreoffice-kit CLI（同一个 LibreOffice 引擎）。
 */
import { execFile as nodeExecFile } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { mkdir, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, extname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const MAX_SPEC_CHARACTERS = 1024 * 1024
const here = dirname(fileURLToPath(import.meta.url))
/** lib/index.js → plugins/study-manual → plugins → harness-poc */
const pluginRoot = resolve(here, '..')
const runnerPath = join(pluginRoot, 'vendor', 'python', 'runner.py')

export class OfficeRuntimeError extends Error {
  readonly code: string
  readonly details?: Record<string, unknown>
  constructor(code: string, message: string, details?: Record<string, unknown>) {
    super(message)
    this.name = 'OfficeRuntimeError'
    this.code = code
    this.details = details
  }
}

/** PDF 字体自检结果（见 vendor/python/.../inspect_pdf_fonts.py）。 */
export interface PdfFontReport {
  ok: boolean
  pageCount?: number
  fonts?: { baseFont: string; subtype?: string; embedded: boolean; cjk: boolean; symbol: boolean }[]
  sampleChars?: number
  hasCjkText?: boolean
  hasNonSymbolFont?: boolean
  hasCjkFont?: boolean
  usable?: boolean
  reason?: string
  error?: string
}

export interface RuntimeConfig {
  /** 绝对路径的 Python 解释器；缺省读 DSH_OFFICE_PYTHON，再尝试 PATH 里的 python3。 */
  pythonPath?: string
  /** 宿主 runtime 目录（含 @deepseek-ai/libreoffice-kit），用于 PDF 转换。 */
  hostRuntime?: string
  /** 显式指定 kit CLI；优先于 hostRuntime 推导。 */
  libreofficeKitCli?: string
  /** 转换超时（毫秒）。 */
  timeoutMs?: number
}

/** 与 structured-spec.js 相同的边界检查（对象、不能双重编码、大小上限）。 */
export function structuredSpec(value: unknown, maximum = MAX_SPEC_CHARACTERS): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new OfficeRuntimeError('invalid_spec', 'spec 必须是一个 JSON 对象，不要 JSON 字符串化两次')
  }
  let json: string
  try { json = JSON.stringify(value) } catch { throw new OfficeRuntimeError('invalid_spec', 'spec 必须可 JSON 序列化') }
  if (json.length > maximum) throw new OfficeRuntimeError('invalid_spec', `spec 过长（${json.length} > ${maximum} 字符）`)
  return JSON.parse(json) as Record<string, unknown>
}

function execFile(command: string, args: string[], options: { cwd?: string; timeout?: number; env?: NodeJS.ProcessEnv } = {}): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolvePromise, reject) => {
    nodeExecFile(command, args, { encoding: 'utf8', maxBuffer: 4 * 1024 * 1024, timeout: 180_000, windowsHide: true, ...options }, (error, stdout, stderr) => {
      if (error) {
        const detail = String(stderr ?? '').trim() || String(stdout ?? '').trim()
        reject(new OfficeRuntimeError('office_failed', detail ? `Office 操作失败：${detail.slice(0, 3000)}` : `Office 操作失败（exit ${error.code ?? 'unknown'}）`))
        return
      }
      resolvePromise({ stdout: String(stdout ?? ''), stderr: String(stderr ?? '') })
    })
  })
}

function parseReport(stdout: string): Record<string, unknown> {
  try { return JSON.parse(stdout.trim()) as Record<string, unknown> } catch {
    throw new OfficeRuntimeError('invalid_report', 'Office 运行时返回了无效 JSON')
  }
}

export class OfficeRuntime {
  private python: string | undefined
  private kitCli: string | undefined
  // 不用参数属性，原因同 manual-schema.ts：Node 的类型剥离模式不支持它。
  private readonly config: RuntimeConfig

  constructor(config: RuntimeConfig = {}) {
    this.config = config
  }

  async pythonPath(): Promise<string> {
    if (this.python) return this.python
    if (this.config.pythonPath) {
      if (!isAbsolute(this.config.pythonPath)) throw new OfficeRuntimeError('invalid_python', 'pythonPath 必须是绝对路径')
      this.python = this.config.pythonPath
      return this.python
    }
    const env = process.env.DSH_OFFICE_PYTHON?.trim()
    if (env && isAbsolute(env)) { this.python = env; return env }
    try {
      const { stdout } = await execFile('python3', ['-c', 'import docx,sys; print(sys.executable)'], { timeout: 15_000 })
      const detected = stdout.trim().split('\n').pop() ?? ''
      if (!detected) throw new Error('empty')
      this.python = detected
      return detected
    } catch (error) {
      throw new OfficeRuntimeError('python_unavailable',
        '找不到装有 python-docx 的 Python。请安装依赖并把 DSH_OFFICE_PYTHON 指向绝对路径解释器。',
        { requirement: join(pluginRoot, 'vendor', 'python', 'requirements.txt'), hint: 'python3 -m pip install -r vendor/python/requirements.txt', cause: String(error) })
    }
  }

  /** kit CLI 只从宿主 runtime 解析；不搜索 PATH，也不下载 LibreOffice。 */
  kitCliPath(): string {
    if (this.kitCli) return this.kitCli
    if (this.config.libreofficeKitCli) {
      this.kitCli = this.config.libreofficeKitCli
      return this.kitCli
    }
    const candidates: string[] = []
    if (this.config.hostRuntime) candidates.push(join(this.config.hostRuntime, 'package.json'))
    candidates.push(join(here, '..', '..', '..', 'runtime', 'package.json'))
    for (const anchor of candidates) {
      if (!existsSync(anchor)) continue
      try {
        const require = createRequire(anchor)
        const resolved = require.resolve('@deepseek-ai/libreoffice-kit/cli')
        if (existsSync(resolved)) { this.kitCli = resolved; return resolved }
      } catch { /* try next anchor */ }
    }
    throw new OfficeRuntimeError('libreoffice_unavailable',
      '找不到宿主安装的 @deepseek-ai/libreoffice-kit；PDF 转换已降级，DOCX 仍可用。',
      { tried: candidates })
  }

  /** 生成 DOCX 并做一次 OOXML 结构校验。 */
  async createDocument(input: { projectRoot: string; outputName: string; spec: Record<string, unknown> }): Promise<{ relativePath: string; absolutePath: string; report: Record<string, unknown>; validation: Record<string, unknown> }> {
    const spec = structuredSpec(input.spec)
    if (!isAbsolute(input.projectRoot)) throw new OfficeRuntimeError('invalid_root', 'projectRoot 必须是绝对路径')
    await mkdir(input.projectRoot, { recursive: true })
    const relativePath = sanitizeFileName(input.outputName, '.docx')
    const absolutePath = join(input.projectRoot, relativePath)
    const specPath = join(input.projectRoot, 'manual.office-spec.json')
    writeFileSync(specPath, JSON.stringify(spec, null, 2))

    const python = await this.pythonPath()
    const { stdout } = await execFile(python, [
      '-I', '-B', '-X', 'utf8', runnerPath, 'documents.create_document',
      '--project-root', input.projectRoot, '--output', absolutePath,
      '--spec-file', specPath, '--overwrite',
    ], { cwd: input.projectRoot })
    const report = parseReport(stdout)

    const validationRun = await execFile(python, [
      '-I', '-B', '-X', 'utf8', runnerPath, 'documents.validate_document',
      '--project-root', input.projectRoot, '--input', absolutePath,
    ], { cwd: input.projectRoot })
    const validation = parseReport(validationRun.stdout)
    if (validation.valid !== true) {
      throw new OfficeRuntimeError('invalid_docx', '生成的 DOCX 未通过结构校验', { issues: validation.issues })
    }
    return { relativePath, absolutePath, report, validation }
  }

  /** DOCX → PDF；宿主缺少 LibreOffice 时返回降级原因而不是整体失败。 */
  async convertToPdf(input: { projectRoot: string; docxName: string }): Promise<
    { ok: true; relativePath: string; absolutePath: string; pageCount?: number; backend?: string; missingFonts: string[] } |
    { ok: false; reason: string }
  > {
    let cli: string
    try { cli = this.kitCliPath() } catch (error) {
      return { ok: false, reason: (error as Error).message }
    }
    const pdfName = input.docxName.replace(/\.docx$/i, '.pdf')
    const inputPath = join(input.projectRoot, input.docxName)
    const outputPath = join(input.projectRoot, pdfName)
    try {
      await rm(outputPath, { force: true })
      const { stdout } = await execFile(process.execPath, [cli, 'convert', '--input', inputPath, '--output', outputPath], {
        cwd: input.projectRoot, timeout: this.config.timeoutMs ?? 180_000,
      })
      const report = parseReport(stdout)
      return {
        ok: true, relativePath: pdfName, absolutePath: outputPath,
        pageCount: typeof report.pageCount === 'number' ? report.pageCount : undefined,
        backend: typeof report.backend === 'string' ? report.backend : undefined,
        missingFonts: Array.isArray(report.missingFonts) ? report.missingFonts.map(String) : [],
      }
    } catch (error) {
      return { ok: false, reason: error instanceof OfficeRuntimeError ? error.message : String(error) }
    }
  }

  /**
   * 检查渲染后的 PDF 是否真的有可用字体（P0-2 白纸问题）。
   *
   * `missingFonts` 只说明 DOCX 声明的字体没装，不等于渲染一定坏了——字体替换
   * 成功时 PDF 仍然正常。这里直接看 PDF 里嵌入了什么字体：文档含中文但没有任何
   * CJK 字体（典型是只剩 OpenSymbol）就判定不可用，避免把白纸交给用户。
   */
  async inspectPdfFonts(pdfPath: string): Promise<PdfFontReport> {
    const python = await this.pythonPath()
    const { stdout } = await execFile(python, [
      '-I', '-B', '-X', 'utf8', runnerPath, 'documents.inspect_pdf_fonts',
      '--input', pdfPath,
    ], { timeout: 30_000 })
    return parseReport(stdout) as unknown as PdfFontReport
  }

  /** 只做 PDF → PNG 预览（证据用，不在工具主路径里）。 */
  async renderPdfPages(input: { pdfPath: string; outputDir: string; dpi?: number }): Promise<{ pages: { path: string; page: number }[]; missingFonts: string[] }> {
    const cli = this.kitCliPath()
    await mkdir(dirname(input.outputDir), { recursive: true })
    await rm(input.outputDir, { recursive: true, force: true })
    const { stdout } = await execFile(process.execPath, [cli, 'render', '--input', input.pdfPath, '--output-dir', input.outputDir, '--dpi', String(input.dpi ?? 110)], { timeout: 180_000 })
    const report = parseReport(stdout)
    return {
      pages: Array.isArray(report.images) ? (report.images as any[]).map(image => ({ path: String(image.path), page: Number(image.page) })) : [],
      missingFonts: Array.isArray(report.missingFonts) ? report.missingFonts.map(String) : [],
    }
  }
}

export function sanitizeFileName(value: string, extension: string): string {
  const base = value.replace(/[\\/:*?"<>|\0]/g, '-').replace(/^\.+/, '').trim().slice(0, 120) || '研学手册'
  return extname(base).toLowerCase() === extension ? base : `${base}${extension}`
}

export function readJsonFile<T>(path: string): T {
  return JSON.parse(readFileSync(path, 'utf8')) as T
}
