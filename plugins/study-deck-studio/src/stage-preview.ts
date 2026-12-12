/** Render the actual editable PPTX in presentation order, not a reconstruction of its text. */
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { mkdtemp, open, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import JSZip from 'jszip'
import { handbookPrefix } from './deck-generate.ts'
import { DeckFileError } from './deck-file.ts'
import { getOrderedSlideParts } from './kernel/pptxSlideOrder.ts'
import { fetchPlanningSnapshot, type PlanningClientConfig } from './planning-client.ts'

const run = promisify(execFile)
export const ARTIFACT_FILE_PREFIX = '/study-deck/files/'
const LIMIT = 25 * 1024 * 1024

export function artifactDeckPath(url: unknown): string | null {
  if (typeof url !== 'string' || !url.startsWith(ARTIFACT_FILE_PREFIX)) return null
  try {
    const file = decodeURIComponent(url.slice(ARTIFACT_FILE_PREFIX.length))
    return /^[^./\\?#\x00-\x1f][^/\\?#\x00-\x1f]*\.pptx$/i.test(file) ? file : null
  } catch { return null }
}

export async function getStageArtifact(projectId: string, artifactId: string, client: PlanningClientConfig) {
    if (!/^[\w-]{1,100}$/.test(artifactId)) throw new DeckFileError('preview_not_found', '没有找到这份项目文稿。')
    const planning = await fetchPlanningSnapshot(projectId, client) as { projectId?: string; revision?: number; artifacts?: { artifactId: string; url?: string; title: string; type?: string; inputRevision?: number; reviewStatus?: string; stale?: boolean }[] }
    const entry = planning.projectId === projectId && Array.isArray(planning.artifacts) ? planning.artifacts.find(a => a.artifactId === artifactId) : null
    const deckPath = artifactDeckPath(entry?.url)
    if (!entry || !deckPath) throw new DeckFileError('preview_not_found', '没有找到这份项目文稿。')
    return { entry, deckPath, revision: planning.revision }
}

export function createStagePreview(deckRoot: string, client: PlanningClientConfig) {
  const renderer = process.env.YX_PPT_SOFFICE?.trim()
  const inHostKit = renderer === 'office-kit'
  const runKit = async (args: string[], cwd: string, timeout: number) => {
    const runtime = process.env.YX_PPT_HOST_RUNTIME?.trim() || resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'runtime')
    const kitCli = createRequire(join(runtime, 'package.json')).resolve('@deepseek-ai/libreoffice-kit/cli')
    const { stdout } = await run(process.execPath, [kitCli, ...args], { cwd, timeout, maxBuffer: 256_000 })
    return JSON.parse(stdout) as { pageCount?: number; images?: { path: string }[] }
  }
  const documents = new Map<string, { pdf: Buffer; pages: number }>()
  let rendering = false
  return async (projectId: string, artifactId: string, page?: number, expectedVersion?: string) => {
    if (!renderer) throw new DeckFileError('preview_unavailable', '当前工作台还没启用展播排版，仍可下载 PPTX。')
    const { entry, deckPath } = await getStageArtifact(projectId, artifactId, client)
    const file = await open(join(deckRoot, deckPath), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
      .catch(() => { throw new DeckFileError('preview_not_found', '文稿文件已不存在。') })
    let bytes: Buffer
    try {
      const stat = await file.stat()
      if (!stat.isFile() || stat.size > LIMIT) throw new DeckFileError('preview_size', '这份文稿超过预览大小限制。')
      bytes = await file.readFile()
    } finally { await file.close() }
    const version = createHash('sha256').update(bytes).digest('hex')
    if ((page !== undefined || expectedVersion !== undefined) && version !== expectedVersion) {
      throw new DeckFileError('preview_changed', '文稿已更新，请刷新展播。')
    }
    let cached = documents.get(version)
    const temp = async <T>(fn: (dir: string) => Promise<T>) => {
      const dir = await mkdtemp(join(tmpdir(), 'yx-ppt-preview-'))
      try { return await fn(dir) } finally { await rm(dir, { recursive: true, force: true }).catch(() => {}) }
    }
    if (!cached) {
      if (rendering) throw new DeckFileError('preview_busy', '演示文稿正在排版，请稍后重试。')
      rendering = true
      try {
        cached = await temp(async dir => {
          const zip = await JSZip.loadAsync(bytes)
          const pages = (await getOrderedSlideParts(zip)).length
          if (!pages || pages > 180) throw new DeckFileError('preview_size', '这份文稿的页数不在预览范围内。')
          // Linked pictures/OLE/media can trigger external access. Hyperlinks in rendered slides remain inert.
          for (const [key, part] of Object.entries(zip.files)) {
            if (part.dir) continue
            if (/vbaProject|\/embeddings\//i.test(key)) throw new DeckFileError('preview_unsupported', '包含宏或嵌入对象的文稿不开放服务器预览。')
            if (!key.endsWith('.rels')) continue
            const xml = await part.async('string')
            for (const rel of xml.matchAll(/<Relationship\b[^>]*>/gi)) {
              if (/\bTargetMode\s*=\s*(["'])External\1/i.test(rel[0]) && !/\bType\s*=\s*(["'])https?:\/\/schemas\.openxmlformats\.org\/officeDocument\/2006\/relationships\/hyperlink\1/i.test(rel[0])) {
                throw new DeckFileError('preview_unsupported', '包含外部链接素材的文稿不开放服务器预览。')
              }
            }
          }
          const ppt = join(dir, 'deck.pptx')
          await writeFile(ppt, bytes, { mode: 0o600 })
          const pdfPath = join(dir, 'deck.pdf')
          let pageCount: number | undefined
          if (inHostKit) {
            pageCount = (await runKit(['convert', '--input', ppt, '--output', pdfPath], dir, 55_000)).pageCount
          } else {
            await run(renderer, [
              '-env:UserInstallation=' + pathToFileURL(join(dir, 'office')).href,
              '--headless', '--norestore', '--convert-to',
              'pdf:impress_pdf_Export:{"ExportHiddenSlides":{"type":"boolean","value":"true"}}',
              '--outdir', dir, ppt,
            ], { timeout: 55_000, cwd: dir, maxBuffer: 256_000 })
            const info = await run(process.env.YX_PPT_PDFINFO || 'pdfinfo', [pdfPath], { timeout: 10_000, cwd: dir, env: { ...process.env, LC_ALL: 'C' } })
            pageCount = Number(info.stdout.match(/^Pages:\s+(\d+)$/m)?.[1])
          }
          if (pageCount !== pages) {
            throw new DeckFileError('preview_page_mismatch', '预览页数与原稿不一致，已停止定位，避免改错页。')
          }
          const pdf = await readFile(pdfPath)
          if (pdf.length > LIMIT) throw new DeckFileError('preview_size', '这份文稿超过预览大小限制。')
          return { pdf, pages }
        })
        documents.clear() // One cached revision per isolated workbench; bounded memory.
        documents.set(version, cached)
      } finally { rendering = false }
    }
    if (page === undefined) return { version, deckPath, pages: cached.pages, title: entry.title, editable: entry.type === 'proposal' && !entry.stale && entry.reviewStatus !== 'approved' && !handbookPrefix.test(deckPath) }
    if (!Number.isSafeInteger(page) || page < 1 || page > cached.pages) throw new DeckFileError('preview_page', '文稿没有这一页。')
    const image = await temp(async dir => {
      const pdf = join(dir, 'deck.pdf'), prefix = join(dir, 'page')
      await writeFile(pdf, cached.pdf, { mode: 0o600 })
      if (inHostKit) {
        const outputDir = join(dir, 'raster')
        const report = await runKit(['render', '--input', pdf, '--output-dir', outputDir, '--pages', String(page), '--dpi', '108'], dir, 15_000)
        if (report.images?.length !== 1) throw new DeckFileError('preview_page', '没有找到该页的渲染结果。')
        const path = await realpath(resolve(dir, report.images[0].path))
        if (!path.startsWith((await realpath(outputDir)) + sep)) throw new DeckFileError('preview_page', '渲染结果不在本次预览内。')
        return readFile(path)
      }
      await run(process.env.YX_PPT_PDFTOPPM || 'pdftoppm', ['-f', String(page), '-l', String(page), '-singlefile', '-scale-to', '1440', '-png', pdf, prefix],
        { timeout: 15_000, cwd: dir, maxBuffer: 256_000 })
      return readFile(prefix + '.png')
    })
    return { image }
  }
}
