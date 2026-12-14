import { execFile } from 'node:child_process'
import { hash } from 'node:crypto'
import { mkdtempDisposable, readFile, realpath, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import JSZip from 'jszip'
import { DeckFileError } from './deck-file.ts'
import { getOrderedSlideParts } from './kernel/pptxSlideOrder.ts'

const run = promisify(execFile)
export const LIMIT = 25 * 1024 * 1024
const temp = () => mkdtempDisposable(join(tmpdir(), 'yx-ppt-'))
const fail = (code: string, message: string): never => { throw new DeckFileError('preview_' + code, message) }

// A renderer belongs to one workbench and one policy. Paid input rejects even ordinary hyperlinks.
export function createRenderer(runtime: string, engine = 'office-kit', strict = false) {
  const kit = engine === 'office-kit'
  async function office(cwd: string, timeout: number, ...args: string[]) {
    const cli = createRequire(join(runtime, 'package.json')).resolve('@deepseek-ai/libreoffice-kit/cli')
    const { stdout } = await run(process.execPath, [cli, ...args], { cwd, timeout, maxBuffer: 256000 })
    return JSON.parse(stdout) as { pageCount: number; images: { path: string }[] }
  }
  async function convert(bytes: Uint8Array) {
    const zip = await JSZip.loadAsync(bytes)
    const pages = (await getOrderedSlideParts(zip)).length
    if (!pages || pages > 180) fail('size', '这份文稿的页数不在预览范围内。')
    for (const part of Object.values(zip.files)) {
      if (/vbaProject|\/embeddings\//i.test(part.name) && !part.dir) fail('unsupported', '不支持宏或嵌入对象。')
      if (!part.name.endsWith('.rels')) continue
      const xml = await part.async('string')
      const links = /<Relationship\b[^>]*\bType\s*=\s*(["'])https?:\/\/schemas\.openxmlformats\.org\/officeDocument\/2006\/relationships\/hyperlink\1[^>]*>/gi
      if (/\bTargetMode\s*=\s*["']External["']/i.test(strict ? xml : xml.replace(links, ''))) fail('unsupported', '不支持外部链接素材。')
    }
    await using dir = await temp()
    const cwd = dir.path, ppt = join(cwd, 'deck.pptx'), out = join(cwd, 'deck.pdf')
    await writeFile(ppt, bytes, { mode: 0o600 })
    let count: number
    if (kit) count = (await office(cwd, strict ? 65000 : 55000, 'convert', '--input', ppt, '--output', out)).pageCount
    else {
      await run(engine, ['-env:UserInstallation=' + pathToFileURL(join(cwd, 'office')).href, '--headless', '--norestore',
        '--convert-to', 'pdf:impress_pdf_Export:{"ExportHiddenSlides":{"type":"boolean","value":"true"}}', '--outdir', cwd, ppt], { cwd, timeout: 55000 })
      const info = await run(process.env.YX_PPT_PDFINFO || 'pdfinfo', [out], { cwd, timeout: 10000, env: { ...process.env, LC_ALL: 'C' } })
      count = Number(info.stdout.match(/^Pages:\s+(\d+)$/m)?.[1])
    }
    if (count !== pages) fail('page_mismatch', '预览页数与原稿不一致，已停止定位，避免改错页。')
    const pdf = await readFile(out)
    if (pdf.length > LIMIT) fail('size', '这份文稿超过预览大小限制。')
    async function raster(page: number) {
      await using work = await temp()
      const dir = work.path, input = join(dir, 'deck.pdf'), prefix = join(dir, 'page')
      await writeFile(input, pdf, { mode: 0o600 })
      if (!kit) {
        await run(process.env.YX_PPT_PDFTOPPM || 'pdftoppm', ['-f', String(page), '-l', String(page), '-singlefile',
          '-scale-to', '1440', '-png', input, prefix], { cwd: dir, timeout: 15000 })
        return readFile(prefix + '.png')
      }
      const { images } = await office(dir, strict ? 25000 : 15000, 'render', '--input', input, '--output-dir', prefix, '--pages', String(page), '--dpi', '108')
      if (images?.length !== 1) fail('page', '没有找到唯一的页图。')
      const path = await realpath(resolve(dir, images[0].path))
      if (!path.startsWith(await realpath(prefix) + sep)) fail('page', '页图超出本次预览目录。')
      return readFile(path)
    }
    // Keep at most one document's pages. Never share mutable PNG bytes with a caller.
    const cache = new Map<number, Buffer>(), pending = new Map<number, Promise<Buffer>>()
    let used = 0
    async function image(n: number) {
      if (!Number.isInteger(n) || n < 1 || n > pages) fail('page', '文稿没有这一页。')
      const hit = cache.get(n)
      if (hit) return Buffer.from(hit)
      if (!pending.has(n)) pending.set(n, raster(n).then(bytes => {
        cache.set(n, bytes)
        used += bytes.length
        for (const [page, old] of cache) {
          if (used <= LIMIT) break
          used -= old.length
          cache.delete(page)
        }
        return bytes
      }).finally(() => pending.delete(n)))
      return Buffer.from(await pending.get(n)!)
    }
    return { pages, image }
  }
  let converting = false
  let current: { version: string; result: ReturnType<typeof convert> } | undefined
  return (bytes: Uint8Array, version = hash('sha256', bytes)) => {
    if (current?.version === version) return current.result
    if (!strict && converting) fail('busy', '演示文稿正在排版，请稍后重试。')
    converting = true
    const result = convert(bytes).finally(() => { converting = false })
    current = { version, result }
    result.catch(() => { if (current?.result === result) current = undefined })
    return result
  }
}

export function createShowcaseOfficeRenderer(runtime: string) {
  const load = createRenderer(runtime, 'office-kit', true)
  return async (source: Uint8Array, page: number) => (await load(source)).image(page)
}
