// Paths, archive I/O and per-slide undo history. Keep the original on-disk keys across upgrades.
import { hash, randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import JSZip from 'jszip'
import { getOrderedSlideParts, type OrderedSlidePart } from './kernel/pptxSlideOrder.ts'

export class DeckFileError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'DeckFileError'
    this.code = code
  }
}
export function resolveDeckPath(deckRoot: string, deckPath: string) {
  const root = path.resolve(deckRoot), raw = String(deckPath ?? '').trim()
  if (!raw) throw new DeckFileError('empty_deck_path', '缺少 deckPath。')
  const absPath = path.resolve(root, raw), rel = path.relative(root, absPath)
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) throw new DeckFileError('outside_deck_root', '请从演示文稿目录选择文件。')
  if (!/\.pptx$/i.test(absPath)) throw new DeckFileError('not_pptx', '只支持 .pptx 文件。')
  const fileName = path.basename(absPath)
  const name = fileName.slice(0, -5).replace(/[^a-zA-Z0-9\u4e00-\u9fa5._-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60)
  const deckKey = (name || 'deck') + '-' + hash('sha1', absPath).slice(0, 8)
  return { absPath, relPath: rel.split(path.sep).join('/'), fileName, deckKey }
}
export type ResolvedDeck = ReturnType<typeof resolveDeckPath>
export type SlideSize = { widthIn: number; heightIn: number }
export type OpenDeck = Awaited<ReturnType<typeof openDeck>>

export async function readPartText(zip: JSZip, partPath: string) {
  return zip.file(partPath)?.async('string') ?? ''
}
export async function openDeck(absPath: string) {
  const name = path.basename(absPath)
  const bytes = await fs.readFile(absPath).catch(() => { throw new DeckFileError('deck_not_found', '找不到文件：' + name) })
  const zip = await JSZip.loadAsync(bytes).catch(() => { throw new DeckFileError('deck_not_zip', '无法打开 PPTX：' + name) })
  const slides = await getOrderedSlideParts(zip)
  if (!slides.length) throw new DeckFileError('deck_empty', name + ' 里没有任何幻灯片。')
  const xml = await readPartText(zip, 'ppt/presentation.xml')
  const size = xml.match(/<p:sldSz\b[^>]*\bcx="(\d+)"[^>]*\bcy="(\d+)"/)
  const inches = (emu: string) => Number((Number(emu) / 914400).toFixed(4))
  const valid = size && size.slice(1).every(n => Number.isFinite(Number(n)) && Number(n) > 0)
  const slideSize = valid ? { widthIn: inches(size[1]), heightIn: inches(size[2]) } : null
  return { version: hash('sha256', bytes), zip, slides, slideSize }
}
export function pickSlide(slides: OrderedSlidePart[], slideIndex: number) {
  if (!Number.isInteger(slideIndex) || !slides[slideIndex - 1])
    throw new DeckFileError('slide_out_of_range', '第 ' + slideIndex + ' 页不存在，这份演示文稿共 ' + slides.length + ' 页。')
  return slides[slideIndex - 1]
}

// Same-directory rename makes the replacement atomic, including when a write fails midway.
async function replace(file: string, bytes: string | Buffer) {
  const tmp = file + '.tmp-' + randomUUID()
  try {
    await fs.writeFile(tmp, bytes, { flag: 'wx', mode: 0o600 })
    await fs.rename(tmp, file)
  } finally { await fs.rm(tmp, { force: true }).catch(() => {}) }
}
export async function saveDeck(absPath: string, zip: JSZip) {
  await replace(absPath, await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 } }))
}

export type SnapshotMeta = { id: string; savedAt: string; slideIndex: number; changeSummary: string }
type SlideCopy = { slidePath: string; slideXml: string; relsXml: string; afterStamp?: string }
type Snapshot = SnapshotMeta & SlideCopy & { deckKey: string; relPath: string }
type Save = SlideCopy & { deckRoot: string; deck: ResolvedDeck; slideIndex: number; changeSummary: string; keep: number }
const folder = (root: string, key: string, page: number) => path.join(root, '.deck-snapshots', key, 'slide-' + page)
const meta = ({ id, savedAt, slideIndex, changeSummary }: SnapshotMeta) => ({ id, savedAt, slideIndex, changeSummary })
function snapshotFile(dir: string, id: string) {
  if (!/^[\w-]+$/.test(id)) throw new DeckFileError('bad_snapshot_id', '非法的快照编号。')
  return path.join(dir, id + '.json')
}
async function history(dir: string) {
  return (await fs.readdir(dir)).filter(f => f.endsWith('.json')).sort().reverse()
}
export async function writeSnapshot({ deckRoot, deck, keep, ...slide }: Save) {
  const dir = folder(deckRoot, deck.deckKey, slide.slideIndex)
  await fs.mkdir(dir, { recursive: true })
  const id = Date.now() + '-' + randomUUID()
  const record: Snapshot = { ...slide, id, savedAt: new Date().toISOString(), deckKey: deck.deckKey, relPath: deck.relPath }
  await replace(snapshotFile(dir, id), JSON.stringify(record))
  if (keep > 0) {
    for (const f of (await history(dir)).slice(keep)) await fs.rm(path.join(dir, f), { force: true }).catch(() => {})
  }
  return meta(record)
}
export async function readSnapshot(root: string, key: string, page: number, id: string) {
  const file = snapshotFile(folder(root, key, page), id)
  const raw = await fs.readFile(file, 'utf8').catch(() => { throw new DeckFileError('snapshot_not_found', '未找到指定页的快照。') })
  const record: Snapshot = JSON.parse(raw)
  if (record.id !== id || record.deckKey !== key || record.slideIndex !== page || typeof record.slideXml !== 'string')
    throw new DeckFileError('bad_snapshot_id', '快照与当前文稿不一致。')
  return { meta: meta(record), slideXml: record.slideXml, relsXml: record.relsXml, afterStamp: record.afterStamp }
}
export async function listSnapshots(root: string, key: string, page: number) {
  const result: SnapshotMeta[] = []
  for (const file of await history(folder(root, key, page)).catch(() => [])) {
    try { result.push((await readSnapshot(root, key, page, file.slice(0, -5))).meta) }
    catch { /* A broken snapshot must not hide older revisions. */ }
  }
  return result
}
export async function consumeSnapshot(root: string, key: string, page: number, id: string) {
  await fs.rm(snapshotFile(folder(root, key, page), id), { force: true })
}

export async function listDecks(deckRoot: string) {
  const cwd = path.resolve(deckRoot)
  const found: { relPath: string; sizeBytes: number; modifiedAt: string }[] = []
  const patterns = ['*', '*/*', '*/*/*'].map(stem => stem + '.[pP][pP][tT][xX]')
  for await (const file of fs.glob(patterns, { cwd, withFileTypes: true })) {
    if (!file.isFile() || file.name.startsWith('~$')) continue
    const abs = path.join(file.parentPath, file.name)
    const stat = await fs.stat(abs).catch(() => null)
    if (stat) found.push({ relPath: path.relative(cwd, abs).split(path.sep).join('/'), sizeBytes: stat.size, modifiedAt: stat.mtime.toISOString() })
  }
  return found.sort((a,b) => b.modifiedAt.localeCompare(a.modifiedAt))
}
