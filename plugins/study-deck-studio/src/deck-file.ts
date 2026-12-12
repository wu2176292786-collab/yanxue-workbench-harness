/**
 * PPTX 文件层：定位文件、读单页 XML、原子写回、每页快照与撤销。
 *
 * 为什么不直接用同事仓库的实现：他那套快照挂在 workbuddy 的 syncDir 上、
 * 目标文件靠「猜哪个文件是当前项目的 PPTX」，在 harness 里没有对应概念。
 * 这里改成：agent 必须给显式 deckPath，且只允许落在插件配置的 deckRoot 内；
 * 快照按「每页」存，改一页只回滚一页，不动其它页。
 *
 * 本文件只做 IO 与路径安全，不含任何 XML 语义。
 */
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import type { Dirent } from 'node:fs'
import path from 'node:path'
import JSZip from 'jszip'
import { getOrderedSlideParts, type OrderedSlidePart } from './kernel/pptxSlideOrder.ts'

const EMU_PER_IN = 914400

export class DeckFileError extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = 'DeckFileError'
    this.code = code
  }
}

export interface ResolvedDeck {
  /** 绝对路径。 */
  absPath: string
  /** 相对 deckRoot 的路径，回给 agent 时用它，避免泄漏宿主目录结构。 */
  relPath: string
  fileName: string
  /** 快照目录名：文件名 + 绝对路径哈希，同名不同目录的 PPTX 不会串快照。 */
  deckKey: string
}

function sanitizeName(value: string): string {
  const slug = value.replace(/[^a-zA-Z0-9\u4e00-\u9fa5._-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60)
  return slug || 'deck'
}

/**
 * 把 agent 给的 deckPath 解析成绝对路径，并强制它留在 deckRoot 内。
 * 相对路径按 deckRoot 解析；绝对路径也必须落在 deckRoot 里。
 */
export function resolveDeckPath(deckRoot: string, deckPath: string): ResolvedDeck {
  const root = path.resolve(deckRoot)
  const raw = String(deckPath ?? '').trim()
  if (!raw) throw new DeckFileError('empty_deck_path', '缺少 deckPath。')
  const absPath = path.resolve(root, raw)
  const rel = path.relative(root, absPath)
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new DeckFileError(
      'outside_deck_root',
      `deckPath 必须落在演示文稿目录内（${root}），收到：${raw}。请用 study_list_decks 看有哪些文件。`
    )
  }
  if (!/\.pptx$/i.test(absPath)) {
    throw new DeckFileError('not_pptx', `只支持 .pptx 文件，收到：${raw}`)
  }
  const fileName = path.basename(absPath)
  const deckKey = `${sanitizeName(fileName.replace(/\.pptx$/i, ''))}-${createHash('sha1')
    .update(absPath)
    .digest('hex')
    .slice(0, 8)}`
  return { absPath, relPath: rel.split(path.sep).join('/'), fileName, deckKey }
}

export interface SlideSize {
  widthIn: number
  heightIn: number
}

export interface OpenDeck {
  version: string
  zip: JSZip
  /** 按 presentation.xml 的真实放映序，displayIndex 从 1 开始。 */
  slides: OrderedSlidePart[]
  /** 幻灯片尺寸；presentation.xml 里读不到时为 null（由调用方按元素范围推断）。 */
  slideSize: SlideSize | null
}

function readSlideSize(presXml: string): SlideSize | null {
  const m = presXml.match(/<p:sldSz\b[^>]*\bcx="(\d+)"[^>]*\bcy="(\d+)"/)
  if (!m) return null
  const cx = Number(m[1])
  const cy = Number(m[2])
  if (!Number.isFinite(cx) || !Number.isFinite(cy) || cx <= 0 || cy <= 0) return null
  return {
    widthIn: Number((cx / EMU_PER_IN).toFixed(4)),
    heightIn: Number((cy / EMU_PER_IN).toFixed(4)),
  }
}

export async function openDeck(absPath: string): Promise<OpenDeck> {
  let buf: Buffer
  try {
    buf = await fs.readFile(absPath)
  } catch {
    throw new DeckFileError('deck_not_found', `找不到文件：${path.basename(absPath)}。请用 study_list_decks 确认。`)
  }
  let zip: JSZip
  try {
    zip = await JSZip.loadAsync(buf)
  } catch {
    throw new DeckFileError('deck_not_zip', `${path.basename(absPath)} 不是能打开的 PPTX（zip 解析失败）。`)
  }
  const slides = await getOrderedSlideParts(zip)
  if (slides.length === 0) {
    throw new DeckFileError('deck_empty', `${path.basename(absPath)} 里没有任何幻灯片。`)
  }
  const presXml = (await zip.files['ppt/presentation.xml']?.async('string')) || ''
  return { version: createHash('sha256').update(buf).digest('hex'), zip, slides, slideSize: readSlideSize(presXml) }
}

/** 1 起始的页码 → 放映序里的那一页；越界直接报错，不做静默夹取。 */
export function pickSlide(slides: OrderedSlidePart[], slideIndex: number): OrderedSlidePart {
  if (!Number.isInteger(slideIndex) || slideIndex < 1 || slideIndex > slides.length) {
    throw new DeckFileError(
      'slide_out_of_range',
      `第 ${slideIndex} 页不存在，这份演示文稿共 ${slides.length} 页。`
    )
  }
  return slides[slideIndex - 1]
}

export async function readPartText(zip: JSZip, partPath: string): Promise<string> {
  const entry = zip.files[partPath]
  if (!entry) return ''
  return entry.async('string')
}

/**
 * 原子写回：先写同目录临时文件再 rename，中途失败不会留下半截 PPTX。
 */
export async function saveDeck(absPath: string, zip: JSZip): Promise<void> {
  const out = await zip.generateAsync({
    type: 'nodebuffer',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  })
  const tmpPath = `${absPath}.tmp-${process.pid}-${Date.now()}`
  await fs.writeFile(tmpPath, out)
  try {
    await fs.rename(tmpPath, absPath)
  } catch (error) {
    await fs.rm(tmpPath, { force: true }).catch(() => {})
    throw error
  }
}

export interface SnapshotMeta {
  id: string
  savedAt: string
  slideIndex: number
  changeSummary: string
}

interface SnapshotFile extends SnapshotMeta {
  deckKey: string
  relPath: string
  slidePath: string
  slideXml: string
  relsXml: string
}

function snapshotDir(deckRoot: string, deckKey: string, slideIndex: number): string {
  return path.join(path.resolve(deckRoot), '.deck-snapshots', deckKey, `slide-${slideIndex}`)
}

function snapshotId(): string {
  // 13 位时间戳补零，保证按文件名字典序 === 时间序（到 2286 年前都成立）。
  return `${String(Date.now()).padStart(13, '0')}-${Math.random().toString(36).slice(2, 8)}`
}

/**
 * 记录「改之前」的那一页。写成功才返回 meta；写失败直接抛错——
 * 没有快照就写文件，等于让用户失去撤销能力，必须让调用方知道。
 */
export async function writeSnapshot(params: {
  deckRoot: string
  deck: ResolvedDeck
  slideIndex: number
  slidePath: string
  slideXml: string
  relsXml: string
  changeSummary: string
  keep: number
}): Promise<SnapshotMeta> {
  const dir = snapshotDir(params.deckRoot, params.deck.deckKey, params.slideIndex)
  await fs.mkdir(dir, { recursive: true })
  const id = snapshotId()
  const snapshot: SnapshotFile = {
    id,
    savedAt: new Date().toISOString(),
    slideIndex: params.slideIndex,
    changeSummary: params.changeSummary,
    deckKey: params.deck.deckKey,
    relPath: params.deck.relPath,
    slidePath: params.slidePath,
    slideXml: params.slideXml,
    relsXml: params.relsXml,
  }
  await fs.writeFile(path.join(dir, `${id}.json`), JSON.stringify(snapshot), 'utf8')
  await pruneSnapshots(dir, params.keep)
  return { id, savedAt: snapshot.savedAt, slideIndex: params.slideIndex, changeSummary: params.changeSummary }
}

async function pruneSnapshots(dir: string, keep: number): Promise<void> {
  if (keep <= 0) return
  const ids = (await fs.readdir(dir)).filter((f) => f.endsWith('.json')).sort().reverse()
  for (const stale of ids.slice(keep)) {
    await fs.rm(path.join(dir, stale), { force: true }).catch(() => {})
  }
}

/** 最新的在前。 */
export async function listSnapshots(
  deckRoot: string,
  deckKey: string,
  slideIndex: number
): Promise<SnapshotMeta[]> {
  const dir = snapshotDir(deckRoot, deckKey, slideIndex)
  let files: string[]
  try {
    files = (await fs.readdir(dir)).filter((f) => f.endsWith('.json')).sort().reverse()
  } catch {
    return []
  }
  const metas: SnapshotMeta[] = []
  for (const file of files) {
    try {
      const parsed = JSON.parse(await fs.readFile(path.join(dir, file), 'utf8')) as SnapshotFile
      metas.push({
        id: parsed.id,
        savedAt: parsed.savedAt,
        slideIndex: parsed.slideIndex,
        changeSummary: parsed.changeSummary,
      })
    } catch {
      // 快照文件坏了就跳过，绝不因为它让撤销整体失败。
    }
  }
  return metas
}

export async function readSnapshot(
  deckRoot: string,
  deckKey: string,
  slideIndex: number,
  id: string
): Promise<{ meta: SnapshotMeta; slideXml: string; relsXml: string }> {
  if (!/^[\w-]+$/.test(id)) throw new DeckFileError('bad_snapshot_id', `非法的快照编号：${id}`)
  const dir = snapshotDir(deckRoot, deckKey, slideIndex)
  let raw: string
  try {
    raw = await fs.readFile(path.join(dir, `${id}.json`), 'utf8')
  } catch {
    throw new DeckFileError('snapshot_not_found', `第 ${slideIndex} 页没有编号为 ${id} 的快照。`)
  }
  const parsed = JSON.parse(raw) as SnapshotFile
  return {
    meta: {
      id: parsed.id,
      savedAt: parsed.savedAt,
      slideIndex: parsed.slideIndex,
      changeSummary: parsed.changeSummary,
    },
    slideXml: parsed.slideXml,
    relsXml: parsed.relsXml,
  }
}

/** 撤销成功后消费掉这份快照（它的内容已经是当前状态），这样连续撤销能一路往回走。 */
export async function consumeSnapshot(
  deckRoot: string,
  deckKey: string,
  slideIndex: number,
  id: string
): Promise<void> {
  const dir = snapshotDir(deckRoot, deckKey, slideIndex)
  await fs.rm(path.join(dir, `${id}.json`), { force: true })
}

/** 列 deckRoot 下的 PPTX（最多下钻 3 层，跳过快照目录）。 */
export async function listDecks(
  deckRoot: string
): Promise<Array<{ relPath: string; sizeBytes: number; modifiedAt: string }>> {
  const root = path.resolve(deckRoot)
  const found: Array<{ relPath: string; sizeBytes: number; modifiedAt: string }> = []
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > 3) return
    let entries: Dirent[]
    try {
      entries = await fs.readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue
      const abs = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        await walk(abs, depth + 1)
      } else if (/\.pptx$/i.test(entry.name) && !entry.name.startsWith('~$')) {
        const stat = await fs.stat(abs).catch(() => null)
        if (!stat) continue
        found.push({
          relPath: path.relative(root, abs).split(path.sep).join('/'),
          sizeBytes: stat.size,
          modifiedAt: stat.mtime.toISOString(),
        })
      }
    }
  }
  await walk(root, 1)
  return found.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt))
}
