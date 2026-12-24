import { review, reviewNotice, timelines, checkCapacity } from './ppt-review.ts'
import { ReviewError, validateFacts, schoolText, type Facts } from '../src/school-copy.ts'
import { bookPage, bookDefault, bookCatalog } from '../src/handbook.ts'
import { documentKind, docName, isPaper, pageSize, type Paper, type DocumentKind } from '../src/documents.ts'
import { blankBook, generateBook, resizeBook } from './handbook-content.ts'
import { classic, designCatalog, dress, editions, layoutsByKind, parseDesign, type Design } from '../src/magazine.ts'
import { detailCenter, photoPaths, type Focus } from '../src/magazine.ts'
import sharp from 'sharp'
import { cardCount, setCardColor, reconcileCards } from '../src/card-colors.ts'
import { setView, photoKey, clearChangedViews, readView } from '../src/photo-view.ts'
import { bindPhoto, checkCount, markFrameChoice, rollFrame } from './deck-plan.ts'
/**
 * PPT 工作区服务器（高性能原生 sharp 架构 + 安全与配额加固）。
 *
 * 性能架构升级（2026-12-18）：
 * 1. 按页增量 DisplayList 缓存（改 1 页只重算 1 页，其余页 O(1) 命中）；
 * 2. 单请求首屏（GET /api/state?withPreviews=1）与写操作直返更新后的 preview，首屏请求数从 22 降至 1；
 * 3. /img 与 /img-key 走原生 libvips 异步 WebP 缩放（320w ≈ 10KB, 1024w ≈ 50KB）+ ETag/304 + 流式传输；
 * 4. HTML 与 JSON 自动 gzip 压缩，带宽再降 70–85%；
 * 5. 导出 PPTX 自动并发优化底图与特效（71MB → 3–5MB）并按工作区保留最近 3 份导出文件。
 *
 * 安全加固（2026-12-18）：
 * - 请求体硬上限 1MB（413）；
 * - workspaces 内存缓存改为有界 LRU（最多 32 个活跃工作区）+ 每租户最多 100 个项目目录；
 * - 每租户独立的 AI 生成并发闸、日配额与 RPM 限流，防止绕过计费的无限刷单；
 * - 生产模式禁用 /test-slide 调试页；非预期 500 错误脱敏返回。
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { GenerationJobs, atomicSave, type Context } from './generation-jobs.ts'
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, readFileSync, existsSync, mkdirSync, readdirSync, statSync, unlinkSync } from 'node:fs'
import { join, dirname, extname, normalize } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'
import { buildDeck, buildDisplayListsAsync, buildSingleDisplayListAsync, type SlideSpec } from '../src/deck-builder.ts'
import type { DisplayList } from '../src/canvas.ts'
import { embedEastAsianFont } from '../src/postprocess-font.ts'
import { deepSpace, forest, kiln, derivePalette } from '../src/palette.ts'
import type { Palette } from '../src/palette.ts'
import { TREATMENTS, suitableTreatments, rng, type TreatmentKind } from '../src/treatments.ts'
import { assembleDeck, photoLibrary, resolvePhotos, addUserPhoto } from './content-library.ts'
import { generatePhoto } from '../src/photo-client.ts'
import { chatOnce, generateContent, contentToSpecs, llmReady } from './content-gen.ts'
import { resolveIdentity, productionMode } from './auth.ts'
import { searchWebPhotos, downloadWebPhoto } from './web-photo.ts'
import { scaledImageAsync, clampWidth, mimeOf } from '../src/scale-cache.ts'

const here = dirname(fileURLToPath(import.meta.url))
const pluginDir = join(here, '..')
const dataRoot = process.env.YX_DECK_DATA_DIR ?? join(pluginDir, 'data')

// ── 安全与配额参数（均可通过 env 覆盖） ─────────────────────────
const MAX_BODY_BYTES = Number(process.env.YX_DECK_MAX_BODY_BYTES ?? 1024 * 1024) // 1MB
const MAX_WORKSPACES_IN_MEM = Number(process.env.YX_DECK_MAX_CACHED_WORKSPACES ?? 32)
const MAX_PROJECTS_PER_TENANT = Number(process.env.YX_DECK_MAX_PROJECTS_PER_TENANT ?? 100)
const MAX_EXPORTS_KEPT = 3
const GEN_IMG_CONCURRENCY = Number(process.env.YX_DECK_IMG_CONCURRENCY ?? 2)
const GEN_IMG_DAILY_LIMIT = Number(process.env.YX_DECK_IMG_DAILY_LIMIT ?? 30)
const GEN_LLM_CONCURRENCY = Number(process.env.YX_DECK_LLM_CONCURRENCY ?? 2)
const GEN_LLM_DAILY_LIMIT = Number(process.env.YX_DECK_LLM_DAILY_LIMIT ?? 40)
const TENANT_RPM_LIMIT = Number(process.env.YX_DECK_RPM ?? 240)

// ── 预加载并预压缩静态 index.html（零磁盘 I/O，支持 ETag/304 与 gzip） ──
const indexHtmlBuf = readFileSync(join(here, 'index.html'))
const indexHtmlGzip = gzipSync(indexHtmlBuf, { level: 6 })
const indexHtmlEtag = `"idx-${createHash('sha1').update(indexHtmlBuf).digest('hex').slice(0, 16)}"`

export const THEMES: Record<string, { label: string; palette: Palette; swatch: string[] }> = {
  deepSpace: { label: '深空蓝', palette: deepSpace, swatch: ['#0E2A47', '#F0A020', '#FFFFFF'] },
  forest: { label: '森野绿', palette: forest, swatch: ['#1A3C34', '#D9A441', '#FFFFFF'] },
  kiln: { label: '窑火红', palette: kiln, swatch: ['#3B2321', '#C96F2B', '#FFFFFF'] },
}

interface State {
  projectFacts?: Facts
  paper?: Paper
  edited?: boolean
  design?: Design
  theme: string
  seedColor?: string
  paletteOverrides?: Partial<Palette>
  pageOverrides?: Record<number, Partial<Palette>>
  itemOverrides?: Record<number, Record<string, { dx: number; dy: number }>>
  pageCount: number
  deckSeed: number
  pages: SlideSpec[]
}

// ── 每租户限流与付费生成配额门 ────────────────────────────────────
function beijingDay(): string {
  return new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10)
}

class TenantQuotaGate {
  private readonly rpmHits = new Map<string, number[]>()
  private readonly dailyCounts = new Map<string, { day: string; count: number }>()
  private readonly inFlight = new Map<string, number>()

  checkRpm(tenant: string): boolean {
    if (TENANT_RPM_LIMIT <= 0) return true
    const now = Date.now()
    const cutoff = now - 60_000
    const list = (this.rpmHits.get(tenant) ?? []).filter((t) => t > cutoff)
    if (list.length >= TENANT_RPM_LIMIT) {
      this.rpmHits.set(tenant, list)
      return false
    }
    list.push(now)
    this.rpmHits.set(tenant, list)
    return true
  }

  acquirePaid(tenant: string, kind: 'img' | 'llm'): { ok: true; release: () => void } | { ok: false; message: string } {
    const maxConc = kind === 'img' ? GEN_IMG_CONCURRENCY : GEN_LLM_CONCURRENCY
    const maxDaily = kind === 'img' ? GEN_IMG_DAILY_LIMIT : GEN_LLM_DAILY_LIMIT
    const k = `${kind}:${tenant}`
    const curConc = this.inFlight.get(k) ?? 0
    if (curConc >= maxConc) {
      return { ok: false, message: '当前生成任务过多，请等待上一张完成后再试' }
    }
    const today = beijingDay()
    const rec = this.dailyCounts.get(k)
    const count = rec && rec.day === today ? rec.count : 0
    if (maxDaily > 0 && count >= maxDaily) {
      return { ok: false, message: `今日${kind === 'img' ? ' AI 生图' : ' AI 文案生成'}次数已达上限（${maxDaily} 次），明日 00:00 重置` }
    }
    this.inFlight.set(k, curConc + 1)
    this.dailyCounts.set(k, { day: today, count: count + 1 })
    let released = false
    return {
      ok: true,
      release: () => {
        if (released) return
        released = true
        const next = Math.max(0, (this.inFlight.get(k) ?? 1) - 1)
        if (next === 0) this.inFlight.delete(k)
        else this.inFlight.set(k, next)
      },
    }
  }
}

const quotaGate = new TenantQuotaGate()
class JobError extends Error {
  status:number
  outcome:'conflict'|'failed'|'stopped'
  constructor(message:string,status:number,outcome:'conflict'|'failed'|'stopped'=status===409?'conflict':'failed'){
    super(message)
    this.status=status
    this.outcome=outcome
  }
}

// ── HTTP 工具 ─────────────────────────────────────────────

class PayloadTooLargeError extends Error {
  constructor() { super('请求体过大') }
}

function acceptsGzip(req: IncomingMessage): boolean {
  return String(req.headers['accept-encoding'] ?? '').includes('gzip')
}

function acceptsWebp(req: IncomingMessage): boolean {
  return String(req.headers.accept ?? '').includes('image/webp')
}

function json(req: IncomingMessage, res: ServerResponse, data: unknown, status = 200) {
  const raw = Buffer.from(JSON.stringify(data), 'utf8')
  const headers: Record<string, string> = {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  }
  if (raw.length > 1024 && acceptsGzip(req)) {
    const gz = gzipSync(raw, { level: 5 })
    headers['content-encoding'] = 'gzip'
    headers['vary'] = 'Accept-Encoding'
    headers['content-length'] = String(gz.length)
    res.writeHead(status, headers)
    res.end(gz)
    return
  }
  headers['content-length'] = String(raw.length)
  res.writeHead(status, headers)
  res.end(raw)
}

async function body(req: IncomingMessage, maxBytes = MAX_BODY_BYTES): Promise<Record<string, unknown>> {
  const declared = Number(req.headers['content-length'] ?? '')
  if (Number.isFinite(declared) && declared > maxBytes) throw new PayloadTooLargeError()
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    total += buf.length
    if (total > maxBytes) throw new PayloadTooLargeError()
    chunks.push(buf)
  }
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

// ── 页面编辑：字段序列化/反序列化 ──────────────────────────

function serializePage(spec: SlideSpec): Record<string, unknown> {
  const s = spec as unknown as Record<string, unknown>
  const out: Record<string, unknown> = { kind: spec.kind }
  for (const key of ['kicker', 'heading', 'title', 'subtitle', 'intro', 'body', 'note', 'footnote', 'number', 'photo', 'photoSide', 'treatment', 'seed', 'photoScene', 'photos', 'treatmentIntensity', 'frameStyle'] as const) {
    if (s[key] !== undefined) out[key] = s[key]
  }
  if (Array.isArray(s.cards)) out.cardsText = (s.cards as Array<{ title: string; body: string }>).map((c) => `${c.title}|${c.body}`).join('\n')
  if (Array.isArray(s.rules)) out.rulesText = (s.rules as Array<{ title: string; body: string }>).map((c) => `${c.title}|${c.body}`).join('\n')
  if (Array.isArray(s.stats)) out.statsText = (s.stats as Array<{ value: string; label: string; caption?: string }>).map((c) => `${c.value}|${c.label}|${c.caption ?? ''}`).join('\n')
  if (Array.isArray(s.entries)) out.entriesText = (s.entries as Array<{ time: string; title: string; detail?: string }>).map((c) => `${c.time}|${c.title}|${c.detail ?? ''}`).join('\n')
  if (Array.isArray(s.lines)) out.linesText = (s.lines as Array<{ label: string; value: string }>).map((c) => `${c.label}|${c.value}`).join('\n')
  if (Array.isArray(s.items)) out.itemsText = (s.items as string[]).join('\n')
  if (Array.isArray(s.bullets)) out.bulletsText = (s.bullets as string[]).join('\n')
  if (Array.isArray(s.facts)) out.factsText = (s.facts as string[]).join('\n')
  if (s.photoViews) out.photoViews = s.photoViews
  out.cardCount = cardCount(spec)
  if (spec.cardColors) out.cardColors = spec.cardColors
  if (Array.isArray(s.photos)) out.photosList = s.photos
  else if (s.kind === 'collage') out.photosList = [s.photo || '', '', '']
  return out
}

function applyPagePatch(spec: SlideSpec, patch: Record<string, unknown>): SlideSpec {
  const out = { ...spec } as unknown as Record<string, unknown>
  for (const key of ['kicker', 'heading', 'title', 'subtitle', 'intro', 'body', 'note', 'footnote', 'number', 'photoSide'] as const) {
    if (typeof patch[key] === 'string') out[key] = patch[key]
  }
  if (typeof patch.photo === 'string') bindPhoto(out as SlideSpec, patch.photo)
  if (Array.isArray(patch.photosList)) out.photos = patch.photosList
  if (TREATMENTS.some(t => t.kind === patch.treatment)) out.treatment = patch.treatment
  if (typeof patch.seed === 'number') out.seed = patch.seed
  if (typeof patch.treatmentIntensity === 'number') out.treatmentIntensity = Math.max(0.3, Math.min(1.5, patch.treatmentIntensity))
  const pairs = (text: string, fields: string[]) =>
    text.split('\n').map((l) => l.trim()).filter(Boolean).map((line) => {
      const parts = line.split('|').map((p) => p.trim())
      const obj: Record<string, string> = {}
      fields.forEach((f, i) => { if (parts[i] !== undefined && parts[i] !== '') obj[f] = parts[i]! })
      return obj
    })
  if (typeof patch.cardsText === 'string') out.cards = pairs(patch.cardsText, ['title', 'body'])
  if (typeof patch.rulesText === 'string') out.rules = pairs(patch.rulesText, ['title', 'body'])
  if (typeof patch.statsText === 'string') out.stats = pairs(patch.statsText, ['value', 'label', 'caption'])
  if (typeof patch.entriesText === 'string') out.entries = pairs(patch.entriesText, ['time', 'title', 'detail'])
  if (typeof patch.linesText === 'string') out.lines = pairs(patch.linesText, ['label', 'value'])
  if (typeof patch.itemsText === 'string') out.items = patch.itemsText.split('\n').map((l) => l.trim()).filter(Boolean)
  if (typeof patch.bulletsText === 'string') out.bullets = patch.bulletsText.split('\n').map((l) => l.trim()).filter(Boolean)
  if (typeof patch.factsText === 'string') out.facts = patch.factsText.split('\n').map((l) => l.trim()).filter(Boolean)
  clearChangedViews(spec, out as SlideSpec)
  if (['cardsText', 'statsText', 'rulesText'].some(key => typeof patch[key] === 'string')) {
    reconcileCards(spec, out as SlideSpec)
  }
  return out as SlideSpec
}

function pruneOldExports(outDir: string, keep = MAX_EXPORTS_KEPT) {
  try {
    const files = readdirSync(outDir)
      .filter((n) => n.endsWith('.pptx'))
      .map((n) => {
        const p = join(outDir, n)
        return { p, mtime: statSync(p).mtimeMs }
      })
      .sort((a, b) => b.mtime - a.mtime)
    for (const f of files.slice(keep)) {
      try { unlinkSync(f.p) } catch { /* ignore */ }
    }
  } catch { /* ignore */ }
}

/** 单个用户的工作区：状态/照片缓存/导出全部按用户隔离 + 按页增量缓存 */
function createWorkspace(userDir: string, tenantId: string, doc: DocumentKind) {
  const book = doc === 'handbook'
  const projectDir = userDir
  if (book) userDir = join(projectDir, '.handbook')
  const stateFile = join(userDir, 'workspace-state.json')
  const outDir = join(userDir, 'out')
  const userCacheDir = join(userDir, '.photo-cache')
  const treatmentDir = join(userDir, '.treatment-cache')
  const scaledDir = join(userDir, '.scaled-cache')
  mkdirSync(outDir, { recursive: true })
  mkdirSync(userCacheDir, { recursive: true })
  mkdirSync(treatmentDir, { recursive: true })

  function loadState(): State {
    if (existsSync(stateFile)) {
      try { return JSON.parse(readFileSync(stateFile, 'utf8')) as State } catch { /* 损坏重建 */ }
    }
    const deckSeed = 20260415
    if (book) return { theme:'forest', design:structuredClone(bookDefault), pageCount:12, deckSeed, paper:'A5', pages:blankBook() }
    const pages = assembleDeck(11, deckSeed)
    return { theme: 'deepSpace', pageCount: 11, deckSeed, pages }
  }

  const state = loadState()
  if (state.pages.length !== state.pageCount) {
    state.pages = book ? blankBook(state.pageCount) : assembleDeck(state.pageCount, state.deckSeed)
  }

  const catalog = book ? bookCatalog : designCatalog
  const paper = () => state.paper ?? 'A5'
  function changePaper(value:Paper) {
    if (paper()===value) return
    const from = pageSize(paper()), to = pageSize(value)
    for (const group of Object.values(state.itemOverrides ?? {})) {
      for (const pos of Object.values(group)) {
        pos.dx *= to.w/from.w
        pos.dy *= to.h/from.h
      }
    }
    state.paper = value
  }
  // Stable across restarts. Never attach a late result to a different revision.
  const revision = () => createHash('sha256').update(JSON.stringify(state)).digest('hex').slice(0, 24)
  const jobs = new GenerationJobs(userDir)
  function saveState() {
    atomicSave(stateFile,state)
  }

  function palette(design = state.design ?? classic): Palette {
    if (design.style !== 'classic' && !design.useTheme) {
      return { ...editions[design.style].palette, ...state.paletteOverrides }
    }
    const base = state.theme === 'custom' && state.seedColor ? derivePalette(state.seedColor) : (THEMES[state.theme]?.palette ?? deepSpace)
    return state.paletteOverrides ? { ...base, ...state.paletteOverrides } : base
  }

  function pagePalette(idx: number, design = state.design ?? classic): Palette {
    const deck = palette(design)
    const pg = state.pageOverrides?.[idx]
    return pg ? { ...deck, ...pg } : deck
  }

  // ── 按页增量 DisplayList 缓存（改 1 页只重算 1 页，其余页 O(1) 命中） ──
  const slideCache = new Map<number, { hash: string; list: DisplayList }>()

  function slideHash(spec: SlideSpec, pal: Palette, ov: Record<string, { dx: number; dy: number }> | undefined): string {
    return JSON.stringify([spec, pal, ov ?? null])
  }

  // Per-project bounded cache. Only a tiny grayscale thumbnail is analysed locally.
  const anchors = new Map<string, Promise<Focus | undefined>>()
  function focalPoint(path:string): Promise<Focus | undefined> | undefined {
    if (!path || !existsSync(path)) return
    const st = statSync(path)
    const key = path+'|'+st.size+'|'+st.mtimeMs
    const hit = anchors.get(key)
    if (hit) return hit
    const run = sharp(path,{limitInputPixels:48000000}).resize(36,24,{fit:'fill'}).removeAlpha().greyscale().raw().toBuffer()
      .then(buf=>detailCenter(buf,36,24)).catch(()=>undefined)
    if (anchors.size >= 160) anchors.delete(anchors.keys().next().value!)
    anchors.set(key,run)
    return run
  }

  async function compose(pages: SlideSpec[], start=0, design=state.design ?? classic) {
    if (!book && design.style === 'classic') return pages
    const total = state.pageCount
    const result: SlideSpec[] = []
    for (let k=0;k<pages.length;k+=4) {
      const group = await Promise.all(pages.slice(k,k+4).map(async (s,i)=>{
        const idx = start+k+i
        const manual = { ...state.paletteOverrides, ...state.pageOverrides?.[idx] }
        const focus = await Promise.all(photoPaths(s).map(focalPoint))
        if (book) return bookPage(s,paper(),idx,total,design,manual,focus)
        return dress(s, idx, total, design, Boolean(manual.card), focus, manual)
      }))
      result.push(...group)
    }
    return result
  }


  async function previewPage(idx: number): Promise<DisplayList | null> {
    if (idx < 0 || idx >= state.pages.length) return null
    const lib = photoLibrary(userCacheDir)
    const resolved = (await compose(resolvePhotos([state.pages[idx]!], lib),idx))[0]!
    const pal = pagePalette(idx)
    const ov = state.itemOverrides?.[idx]
    const h = slideHash(resolved, pal, ov)
    const hit = slideCache.get(idx)
    if (hit && hit.hash === h) return hit.list
    const list = await buildSingleDisplayListAsync(resolved, pal, ov ?? {}, treatmentDir)
    slideCache.set(idx, { hash: h, list })
    return list
  }

  async function previewAll(): Promise<DisplayList[]> {
    const lib = photoLibrary(userCacheDir)
    const resolvedAll = await compose(resolvePhotos(state.pages, lib))
    const result = new Array<DisplayList>(resolvedAll.length)
    const dirtyIndices: number[] = []
    const dirtySpecs: SlideSpec[] = []
    const hashes = new Array<string>(resolvedAll.length)

    for (let i = 0; i < resolvedAll.length; i++) {
      const pal = pagePalette(i)
      const ov = state.itemOverrides?.[i]
      const h = slideHash(resolvedAll[i]!, pal, ov)
      hashes[i] = h
      const hit = slideCache.get(i)
      if (hit && hit.hash === h) {
        result[i] = hit.list
      } else {
        dirtyIndices.push(i)
        dirtySpecs.push(resolvedAll[i]!)
      }
    }

    if (dirtySpecs.length > 0) {
      // 并发预热所有脏页特效（原生多核 sharp），再瞬间生成显示列表
      const built = await buildDisplayListsAsync(
        dirtySpecs,
        (j) => pagePalette(dirtyIndices[j]!),
        (j) => state.itemOverrides?.[dirtyIndices[j]!],
        treatmentDir,
      )
      for (let j = 0; j < dirtyIndices.length; j++) {
        const idx = dirtyIndices[j]!
        result[idx] = built[j]!
        slideCache.set(idx, { hash: hashes[idx]!, list: built[j]! })
      }
    }
    // 清理缩减页数后的多余缓存槽
    for (const k of slideCache.keys()) {
      if (k >= resolvedAll.length) slideCache.delete(k)
    }
    return result
  }

  function statePayload() {
    return {
      job:jobs.get(), document:doc, paper:book ? paper() : undefined, edited:state.edited,
      design: state.design ?? classic, designCatalog:catalog, theme: state.theme,
      seedColor: state.seedColor,
      derived: { ink: palette().ink, accent: palette().accent, accent2: palette().accent2 },
      palette: palette(),
      paletteOverrides: state.paletteOverrides ?? {},
      pageOverrides: state.pageOverrides ?? {},
      needsReview: !book && (!state.projectFacts?.students || !state.projectFacts.stops.length),
      llmReady: llmReady(), revision: revision(),
      pageCount: state.pageCount,
      deckSeed: state.deckSeed,
      itemOverrides: state.itemOverrides ?? {},
      pages: state.pages.map(serializePage),
      themes: Object.entries(THEMES).map(([id, t]) => ({ id, label: t.label, swatch: t.swatch })),
      treatments: TREATMENTS,
      photos: photoLibrary(userCacheDir).map((p) => ({ key: p.key, label: p.label })),
    }
  }

  /** 异步非阻塞流式图片响应：支持 WebP 协商、ETag/304 与 immutable 长缓存 */
  async function serveImage(req: IncomingMessage, res: ServerResponse, filePath: string, url: URL) {
    let finalPath = filePath
    let mime = mimeOf(filePath)
    const wParam = Number(url.searchParams.get('w') ?? 0)
    const wantWebp = acceptsWebp(req)
    const ext = extname(filePath).toLowerCase()
    if ((wParam > 0 && (ext === '.png' || ext === '.jpg' || ext === '.jpeg' || ext === '.webp')) || (ext === '.webp' && !wantWebp)) {
      try {
        const targetW = wParam > 0 ? clampWidth(wParam) : 1024
        const scaled = await scaledImageAsync(filePath, targetW, scaledDir, wantWebp ? 'webp' : 'auto')
        finalPath = scaled.path
        mime = scaled.mime
      } catch {
        finalPath = filePath
        mime = mimeOf(filePath)
      }
    }
    const st = statSync(finalPath)
    const etag = `"img-${st.size.toString(36)}-${Math.round(st.mtimeMs).toString(36)}"`
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, {
        etag,
        'cache-control': 'public, max-age=31536000, immutable',
        vary: 'Accept',
      })
      res.end()
      return
    }
    res.writeHead(200, {
      'content-type': mime,
      'content-length': String(st.size),
      etag,
      vary: 'Accept',
      'cache-control': 'public, max-age=31536000, immutable',
      'x-content-type-options': 'nosniff',
    })
    createReadStream(finalPath).pipe(res)
  }

  async function handle(req: IncomingMessage, res: ServerResponse, url: URL, path: string): Promise<void> {
    try {
      if (path === '/api/state' && (req.method === 'GET' || !req.method)) {
        const payload: Record<string, unknown> = statePayload()
        if (url.searchParams.get('withPreviews') === '1') {
          payload.previews = await previewAll()
        }
        json(req, res, payload)
        return
      }

      if (path === '/api/previews' && (req.method === 'GET' || !req.method)) {
        json(req, res, { previews: await previewAll() })
        return
      }

      if (path.startsWith('/api/preview/')) {
        const idx = Number(path.split('/').pop())
        const list = await previewPage(idx)
        if (list) { json(req, res, list); return }
        json(req, res, { error: '页码越界' }, 404)
        return
      }

      const lookup = /^\/api\/jobs\/(latest|[a-f0-9-]{36})(\/stop)?$/.exec(path)
      if (lookup && ((!lookup[2] && req.method==='GET') || (lookup[2] && req.method==='POST'))) {
        const id = lookup[1]!
        if (lookup[2] && !jobs.stop(id)) { json(req,res,{error:'该配图任务已结束或不存在。'},409);return }
        const job = jobs.get(id)
        if (!job && id!=='latest') {json(req,res,{error:'未找到这次生成记录。'},404);return}
        json(req,res,{document:doc,job})
        return
      }

      const content = path==='/api/content/generate' || path==='/api/jobs/content'
      const photos = path==='/api/photos/generate' || path==='/api/jobs/photos'
      if ((content || photos) && req.method==='POST') {
        const background = path.startsWith('/api/jobs/')
        const b = await body(req)
        if (background && (typeof b.requestId!=='string' || !/^[a-zA-Z0-9_-]{12,80}$/.test(b.requestId) ||
            typeof b.expectedRevision!=='string')) {
          json(req,res,{error:'请刷新工作台，重新确认当前稿件。'},400);return
        }
        const original = revision()
        const decision = jobs.check(content?'content':'photos',b)
        if (decision.error) { json(req,res,{error:decision.error,job:jobs.get()},409);return }
        if (decision.replay) {
          const job = decision.replay
          if (background) json(req,res,{job,document:doc,reused:true},job.status==='running'?202:200)
          else json(req,res,{job,error:'已有相同请求，请查看原任务，未重复生成。'},409)
          return
        }
        if (!decision.start || (b.expectedRevision!==undefined && b.expectedRevision!==original)) {
          json(req,res,{error:'原稿已变化，请先刷新查看。'},409);return
        }
        const conflict = '生成期间原稿已变化，未覆盖新内容。'
        type Result = Record<string,unknown>
        let total = 1
        let execute:(ctx:Context)=>Promise<Result>
        if (content) {
          const count = b.pageCount
          if (b.paper !== undefined && (!book || !isPaper(b.paper))) { json(req, res, {error:'纸张选择无效'},400);return }
          if (book && count!==undefined && (!checkCount(count) || count<6)) { json(req, res, {error:'手册须为 6 至 40 页'},400);return }
          if (count !== undefined && !checkCount(count)) { json(req, res, { error: '总页数须为 5 至 40 的整数' }, 400); return }
          const rawBrief = typeof b.brief === 'string' ? b.brief.trim() : ''
          const brief = book ? rawBrief : schoolText(rawBrief)
          if (!brief) { json(req, res, { error: '先用一句话说清活动' }, 400); return }
          if (rawBrief.length > 4000) { json(req, res, { error: '活动描述过长（最多 4000 字）' }, 400); return }
          let facts: Facts
          try {
            // In-workspace rewrites keep the original reference, including after restart.
            facts = book ? { stops: [] } : b.projectFacts === undefined ? state.projectFacts ?? { stops: [] } : validateFacts(b.projectFacts)
            if (!book) checkCapacity(timelines([], facts).length, count as number | undefined)
          } catch (e) {
            if (!(e instanceof ReviewError)) throw e
            json(req, res, { error: e.message, rule: e.rule.key }, e.status)
            return
          }
          if (!llmReady()) { json(req, res, { error: '未配置文本模型（YX_DECK_LLM_KEY）。生图密钥只含图像模型，不能写文案。' }, 503); return }
          execute = async ({report}) => {
            const gate = quotaGate.acquirePaid(tenantId,'llm')
            if (!gate.ok) throw new JobError(gate.message,429)
            try {
              const { specs, retried } = book
                ? await generateBook(brief,(count as number|undefined) ?? state.pageCount,chatOnce,false)
                : await generateContent(brief,count as number|undefined,facts,false).then(({content,retried})=>({
                    specs:contentToSpecs(content,count as number|undefined,facts), retried
                  }))
              if (original!==revision()) throw new JobError(conflict,409)
              report({message:'正在编排并保存稿件'})
              const rand = rng(Date.now() % 100000)
              const ASPECT: Record<string, number> = { split: 0.69, timeline: 0.55, stats: 4.84, rules: 6.5 }
              let prevT: TreatmentKind | undefined
              state.pages = specs.map((spec) => {
                const page = { ...spec } as SlideSpec
                if (page.kind !== 'cover' && page.kind !== 'closing') {
                  const pool = page.kind === 'collage' ? ['torn', 'stamp', 'polaroid'] as const : suitableTreatments(ASPECT[page.kind] ?? 1.2)
                  let t = pool[Math.floor(rand() * pool.length)]!
                  let guard = 0
                  while (t === prevT && guard++ < 6) t = pool[Math.floor(rand() * pool.length)]!
                  page.treatment = t
                  prevT = t
                  page.seed = Math.floor(rand() * 90000) + 1000
                }
                return page
              })
              if (!book) state.projectFacts = facts
              if (book && isPaper(b.paper)) state.paper=b.paper
              if (book) state.edited=true
              state.pageCount = state.pages.length
              if (state.design) state.design.layouts = {}
              state.pageOverrides = undefined
              state.itemOverrides = undefined
              slideCache.clear()
              saveState()
              return {ok:true,retried,revision:revision(),pageCount:state.pageCount,title:(state.pages[0] as {title:string}).title,document:doc}
            } finally { gate.release() }
          }
        } else {
          const items = background && Array.isArray(b.items) ? b.items : [b]
          if (!items.length || items.length>40) { json(req,res,{error:'请确认配图张数。'},400);return }
          const plan: {scene:string;target?:number;orientation:'portrait'|'landscape'}[]=[]
          const seen = new Set<number>()
          for (const item of items) {
            const target:unknown = item?.targetPage
            if (background || target!==undefined) {
              if (typeof target!=='number' || !Number.isInteger(target) || !state.pages[target] || seen.has(target)) {
                json(req,res,{error:'配图页码无效或重复。'},400);return
              }
              if (b.expectedRevision!==original) { json(req,res,{error:'原稿已变化，本张未请求生图。'},409);return }
              seen.add(target)
            }
            const scene = typeof item?.scene==='string' ? item.scene.trim() : ''
            if (!scene || scene.length>500) { json(req,res,{error:'请填写 1 至 500 字的场景描述。'},400);return }
            const portrait = item.orientation==='portrait' || (book && item.orientation===undefined && target===0 && state.design?.layouts[0]==='horizon')
            plan.push({scene,target,orientation:portrait?'portrait':'landscape'})
          }
          if (!process.env.YX_PHOTO_DECK_API_KEY?.trim()) {json(req,res,{error:'尚未配置配图服务。'},503);return}
          total=plan.length
          execute=async ({report,stopping})=>{
            let expected=original
            let result:Result={}
            for (const [index,{scene,target,orientation}] of plan.entries()) {
              if (stopping()) throw new JobError('已停止后续配图。已完成的图片已保留。',409,'stopped')
              if (revision()!==expected) throw new JobError(conflict,409)
              const page = target===undefined ? undefined : target+1
              report({page,message:page ? '正在为第 '+page+' 页配图' : '正在生成照片'})
              let release:(()=>void)|undefined
              try {
                const file = await generatePhoto({
                  scene,orientation,cacheDir:userCacheDir,singleAttempt:true,
                  beforeRequest:()=>{
                    const gate=quotaGate.acquirePaid(tenantId,'img')
                    if (!gate.ok) throw new JobError(gate.message,429)
                    release=gate.release
                  }
                })
                const key = photoLibrary(userCacheDir).find(item=>item.path===file)?.key ?? ('ai'+randomUUID())
                const label = scene.length>12 ? scene.slice(0,12)+'…' : scene
                addUserPhoto({key,label,path:file},userCacheDir)
                if (typeof target==='number') {
                  if (revision()!==expected) throw new JobError('原稿已变化，图片已存入图库，未覆盖原页。',409)
                  bindPhoto(state.pages[target]!,key)
                  setView(state.pages[target]!,0,null)
                  slideCache.delete(target)
                  saveState()
                }
                expected=revision()
                report({completed:index+1,revision:expected})
                result={ok:true,key,label,page:target,revision:expected,photos:photoLibrary(userCacheDir).map(({key,label})=>({key,label}))}
              } finally { release?.() }
            }
            return result
          }
        }
        const ctx = decision.start(total)
        const run = async () => {
          try {
            const value = await execute(ctx)
            ctx.report({status:'succeeded',completed:total,revision:value.revision as string,
              message:content?'文案已保存。':'配图已完成。'})
            return {value,status:200}
          } catch (e) {
            const known = e instanceof ReviewError || e instanceof JobError
            const rule = e instanceof ReviewError ? e.rule.key : undefined
            const message = known ? e.message : '本次生成结果待核实。请检查稿件、图库与扣费，未自动重试。'
            ctx.report({status:e instanceof JobError ? e.outcome : known ? 'failed' : 'interrupted',message,rule})
            return {value:{error:message,rule},status:known ? e.status : 502}
          }
        }
        if (background) {
          // The saved receipt precedes both the HTTP acknowledgement and the paid request.
          // Dropping the client connection never resubmits or cancels this job.
          void run().catch(()=>console.error('PPT 任务记录写入失败，请核查工作区存储'))
          json(req,res,{document:doc,job:jobs.get(ctx.id)},202)
        } else {
          const {value,status} = await run()
          if (content && status===200) Object.assign(value,{state:statePayload(),previews:await previewAll()})
          json(req,res,value,status)
        }
        return
      }

      if (path === '/api/photos/web-search' && req.method === 'POST') {
        const b = await body(req)
        const q = typeof b.query === 'string' ? b.query.trim() : ''
        if (!q || q.length > 200) { json(req, res, { error: '搜索词不能为空且不超过 200 字' }, 400); return }
        try {
          const candidates = await searchWebPhotos(q, 24, userCacheDir)
          json(req, res, { ok: true, candidates })
        } catch (error) {
          json(req, res, { error: error instanceof Error ? error.message : '图片搜索失败' }, 502)
        }
        return
      }

      if (path === '/api/photos/web-import' && req.method === 'POST') {
        const b = await body(req)
        const rawUrl = typeof b.url === 'string' ? b.url.trim() : ''
        if (!/^https?:\/\//.test(rawUrl)) { json(req, res, { error: '无效的图片地址' }, 400); return }
        try {
          const key = 'web' + Date.now().toString(36)
          const file = await downloadWebPhoto(rawUrl, userCacheDir, key)
          const host = new URL(rawUrl).hostname.replace(/^www\./, '')
          const labelBase = typeof b.title === 'string' && b.title.trim() ? b.title.trim() : host
          const label = '网·' + (labelBase.length > 10 ? labelBase.slice(0, 10) + '…' : labelBase)
          addUserPhoto({ key, label, path: file }, userCacheDir)
          json(req, res, { ok: true, key, label, host, photos: photoLibrary(userCacheDir).map((p) => ({ key: p.key, label: p.label })) })
        } catch (error) {
          json(req, res, { error: error instanceof Error ? error.message : '图片导入失败' }, 400)
        }
        return
      }

      // A preview only uses the current project. No model calls, saves or changes to page content.
      if (path === '/api/design' && req.method === 'POST') {
        const b = await body(req)
        const idx = b?.index
        const chosen = parseDesign(b?.design, state.pages)
        if (!chosen || (book && Object.entries(chosen.layouts).some(([i,id])=>!Object.hasOwn(catalog.layoutsByKind[state.pages[Number(i)]!.kind],id))) || typeof idx !== 'number' || typeof b.action !== 'string' || !Number.isInteger(idx) || !state.pages[idx] || !['preview','apply'].includes(b.action)) {
          json(req, res, { error: '风格或页面选项无效' },400); return
        }
        const before = revision()
        if (b.action === 'apply') {
          if (before !== b.revision) {
            json(req, res, { error: '页面已经更新，请重新打开风格预览' },409); return
          }
          const previous = state.design
          state.design = chosen
          try { saveState() } catch (error) { state.design = previous; throw error }
          json(req, res, {ok:true,revision:revision()})
          return
        }
        const pal = pagePalette(idx,chosen)
        const ov = state.itemOverrides?.[idx]
        const base = resolvePhotos([state.pages[idx]!],photoLibrary(userCacheDir))
        const [automatic] = await compose(base,idx,{...chosen,layouts:{}})
        const edition = automatic?.edition
        const ids = edition ? Object.keys(catalog.layoutsByKind[automatic.kind]) : []
        const batch = edition ? ids.map(layout=>({...automatic!,edition:{...edition,layout}})) : [automatic!]
        const lists = await buildDisplayListsAsync(batch, pal, () => ov, treatmentDir)
        if (revision() !== before) { json(req, res, {error:'页面已经更新，请重试'},409); return }
        json(req, res, {ok:true,revision:before,automatic:edition?.layout,ids,lists})
        return
      }

      if (path === '/api/config' && req.method === 'POST') {
        const b = await body(req)
        if (b.paper !== undefined) {
          if (!book || !isPaper(b.paper)) { json(req, res, {error:'纸张选择无效'},400);return }
          if (b.expectedRevision !== undefined && b.expectedRevision !== revision()) { json(req, res, {error:'手册已更新，请刷新后再换纸张'},409);return }
          changePaper(b.paper)
        }
        let singlePageIdx: number | null = null
        // 主题只替换基础色板，保留整份、单页及卡片的手动配色。
        if (typeof b.theme === 'string' && Object.hasOwn(THEMES, b.theme)) {
          if (state.design) state.design.useTheme = true
          state.theme = b.theme
        }
        if (typeof b.seedColor === 'string' && /^[0-9A-Fa-f]{6}$/.test(b.seedColor)) {
          if (state.design) state.design.useTheme = true
          state.theme = 'custom'
          state.seedColor = b.seedColor.toUpperCase()
        }
        if (b.roleColor && typeof b.roleColor === 'object') {
          const rc = b.roleColor as { role?: string; hex?: string | null; scope?: string; page?: number }
          const ROLES = ['ink', 'paper', 'card', 'accent', 'accent2', 'text', 'muted', 'onInk']
          if (rc.role && ROLES.includes(rc.role)) {
            const validHex = typeof rc.hex === 'string' && /^[0-9A-Fa-f]{6}$/.test(rc.hex) ? rc.hex.toUpperCase() : null
            if (rc.scope === 'page' && typeof rc.page === 'number' && rc.page >= 0 && rc.page < state.pages.length) {
              singlePageIdx = rc.page
              state.pageOverrides = state.pageOverrides ?? {}
              const pv = { ...(state.pageOverrides[rc.page] ?? {}) } as Record<string, string | undefined>
              if (validHex) pv[rc.role] = validHex
              else if (rc.hex === null) delete pv[rc.role]
              if (Object.keys(pv).length) state.pageOverrides[rc.page] = pv as Partial<Palette>
              else delete state.pageOverrides[rc.page]
              if (!Object.keys(state.pageOverrides).length) state.pageOverrides = undefined
            } else {
              state.paletteOverrides = state.paletteOverrides ?? {}
              const ov = state.paletteOverrides as Record<string, string | undefined>
              if (validHex) ov[rc.role] = validHex
              else if (rc.hex === null) delete ov[rc.role]
              if (!Object.keys(ov).length) state.paletteOverrides = undefined
            }
          }
        }
        if (typeof b.pageCount === 'number') {
          const maxPages = 40
          const n = Math.max(book ? 6 : 5, Math.min(maxPages, Math.round(b.pageCount)))
          if (n !== state.pageCount) {
            state.pageCount = n
            if (book) {
              // The last sheet is always the reflection, even after resizing.
              const end = state.pages.length-1
              for (const map of [state.itemOverrides, state.pageOverrides, state.design?.layouts]) {
                if (!map) continue
                const last = map[end]
                for (const i of Object.keys(map)) if (Number(i)>=Math.min(n-1,end)) delete map[Number(i)]
                if (last) (map as Record<number,unknown>)[n-1] = last
              }
            }
            state.pages = book ? resizeBook(state.pages,n) : assembleDeck(n,state.deckSeed,state.pages)
            if (state.design) {
              const picks: Record<number,string> = {}
              for (const [i, value] of Object.entries(state.design.layouts)) {
                const page = state.pages[Number(i)]
                if (page && Object.hasOwn(layoutsByKind[page.kind],value)) picks[Number(i)]=value
              }
              state.design.layouts=picks
            }
          }
        }
        saveState()
        if (singlePageIdx !== null && typeof b.pageCount !== 'number' && !b.theme && !b.seedColor) {
          const preview = await previewPage(singlePageIdx)
          json(req, res, { ok: true, pageCount: state.pageCount, state: statePayload(), pageIdx: singlePageIdx, preview })
        } else {
          const previews = await previewAll()
          json(req, res, { ok: true, pageCount: state.pageCount, state: statePayload(), previews })
        }
        return
      }

      if (path === '/api/reroll-deck' && req.method === 'POST') {
        const loaded = resolvePhotos(state.pages, photoLibrary(userCacheDir))
        const indices = loaded.flatMap((p, idx) => {
          const photos = p.kind === 'collage' ? (p.photos ?? []) : [p.photo]
          return photos.some(file => file && existsSync(file)) ? [idx] : []
        })
        if (!indices.length) {
          json(req, res, {error:'请先为页面添加照片，再换边框。'}, 400)
          return
        }
        state.deckSeed = Math.floor(Math.random() * 1000000)
        const random = rng(state.deckSeed)
        let previous: TreatmentKind | undefined
        for (const idx of indices) {
          const page = state.pages[idx]!
          rollFrame(page, random, previous)
          markFrameChoice(page, state.design)
          previous = page.treatment
        }
        slideCache.clear()
        saveState()
        const previews = await previewAll()
        json(req, res, { ok: true, deckSeed: state.deckSeed, state: statePayload(), previews })
        return
      }

      const viewMatch = path.match(/^\/api\/page\/(\d+)\/(photo-view|card-color)$/)
      if (viewMatch && req.method === 'POST') {
        const idx = Number(viewMatch[1])
        const b = await body(req)
        const page = state.pages[idx]
        if (!page) { json(req, res, { error: '页码越界' }, 404); return }
        const updated = { ...page }
        if (viewMatch[2] === 'card-color') {
          if (b.kind !== page.kind || b.count !== cardCount(page)) {
            json(req, res, { error: '本页卡片已变化，请刷新后重新选择' }, 409); return
          }
          if (!setCardColor(updated, b.index, b.hex)) {
            json(req, res, { error: '卡片或颜色无效' }, 400); return
          }
        } else {
          const slot = b.slot
          const view = b.view === null ? null : readView(b.view)
          if (typeof slot !== 'number' || !Number.isInteger(slot) || slot < 0 || slot > 2 || view === undefined) {
            json(req, res, { error: '取景参数无效' }, 400); return
          }
          if (typeof b.key !== 'string' || !b.key || b.key !== photoKey(page, slot)) {
            json(req, res, { error: '本页图片已更换，请刷新后重新调整' }, 409); return
          }
          setView(updated, slot, view)
        }
        state.pages[idx] = updated
        try {
          saveState()
        } catch (error) {
          state.pages[idx] = page
          throw error
        }
        const preview = await previewPage(idx)
        json(req, res, { ok: true, page: serializePage(state.pages[idx]!), preview })
        return
      }

      const itemMatch = path.match(/^\/api\/page\/(\d+)\/item$/)
      if (itemMatch && req.method === 'POST') {
        const idx = Number(itemMatch[1])
        if (idx < 0 || idx >= state.pages.length) { json(req, res, { error: '页码越界' }, 404); return }
        const b = await body(req)
        state.itemOverrides = state.itemOverrides ?? {}
        if (b.resetAll === true) {
          delete state.itemOverrides[idx]
        } else {
          const itemId = typeof b.itemId === 'string' && /^(?:m\d{1,2})?t\d{1,2}$/.test(b.itemId) ? b.itemId : null
          if (!itemId) { json(req, res, { error: '无效的 itemId' }, 400); return }
          const cur = { ...(state.itemOverrides[idx] ?? {}) }
          if (b.reset === true) {
            delete cur[itemId]
          } else if (typeof b.dx === 'number' && typeof b.dy === 'number' && isFinite(b.dx) && isFinite(b.dy)) {
            const clamp = (v: number) => Math.max(-13, Math.min(13, Math.round(v * 1000) / 1000))
            cur[itemId] = { dx: clamp(b.dx), dy: clamp(b.dy) }
          } else {
            json(req, res, { error: '需要 dx/dy 数值或 reset' }, 400); return
          }
          if (Object.keys(cur).length) state.itemOverrides[idx] = cur
          else delete state.itemOverrides[idx]
        }
        if (!Object.keys(state.itemOverrides).length) state.itemOverrides = undefined
        saveState()
        const preview = await previewPage(idx)
        json(req, res, { ok: true, itemOverrides: state.itemOverrides?.[idx] ?? {}, preview })
        return
      }

      const pageMatch = path.match(/^\/api\/page\/(\d+)(\/reroll)?$/)
      if (pageMatch && req.method === 'POST') {
        const idx = Number(pageMatch[1])
        if (idx < 0 || idx >= state.pages.length) { json(req, res, { error: '页码越界' }, 404); return }
        if (pageMatch[2] === '/reroll') {
          rollFrame(state.pages[idx]!, rng(Math.floor(Math.random() * 1000000)))
          markFrameChoice(state.pages[idx]!, state.design)
        } else {
          const b = await body(req)
          if (b.treatment !== undefined && !TREATMENTS.some(t => t.kind === b.treatment)) {
            json(req, res, {error:'未知的照片边框'}, 400)
            return
          }
          const refs = [b.photo,...(Array.isArray(b.photosList)?b.photosList:[])]
          if (refs.some(v=>v!==undefined && v!=='' && (typeof v!=='string'||!photoLibrary(userCacheDir).some(p=>p.key===v)))) {
            json(req, res, {error:'请从当前稿件的图库选择照片'},400);return
          }
          state.pages[idx] = applyPagePatch(state.pages[idx]!, b)
          if (book) state.edited=true
          if (b.treatment !== undefined) markFrameChoice(state.pages[idx]!, state.design)
        }
        saveState()
        const preview = await previewPage(idx)
        json(req, res, { ok: true, page: serializePage(state.pages[idx]!), preview })
        return
      }

      if (path === '/api/export' && req.method === 'POST') {
        const options = await body(req)
        if (jobs.busy()) {json(req,res,{error:'当前稿件仍在生成，请查看进度，完成后再导出。'},409);return}
        if (options.expectedRevision !== undefined && options.expectedRevision !== revision()) { json(req, res, { error: 'PPT 已更新，请重新核对后导出。' }, 409); return }
        try {
          if (!book) review(state.pages, state.projectFacts)
        } catch (e) {
          if (!(e instanceof ReviewError)) throw e
          json(req, res, { error: e.message, rule: e.rule.key }, e.status)
          return
        }
        const snapshot = revision()
        const resolved = await compose(resolvePhotos(state.pages, photoLibrary(userCacheDir)))
        if (snapshot !== revision()) { json(req,res,{error:'排版已更新，请重试导出'},409); return }
        const rawTitle = state.pages[0] && 'title' in state.pages[0] ? String((state.pages[0] as { title?: string }).title ?? '研学') : '研学'
        const safeTitle = rawTitle.replace(/[\\/:*?"<>|\r\n]+/g, '_').slice(0, 60) || '研学'
        const out = join(outDir, `${safeTitle}-${docName(doc)}${book?'-'+paper():''}.pptx`)
        const palettes = resolved.map((_,i) => pagePalette(i))
        const result = await buildDeck(resolved, i => palettes[i]!, out, { ...state.itemOverrides }, treatmentDir)
        await embedEastAsianFont(out)
        pruneOldExports(outDir, MAX_EXPORTS_KEPT)
        const fileSize = existsSync(out) ? statSync(out).size : 0
        json(req, res, {
          ok: true, reviewNotice: book ? undefined : reviewNotice(state.projectFacts), file: out, sizeBytes: fileSize, pages: result.pages,
          copyIssues: result.copyIssues, warnings: result.warnings,
        })
        return
      }

      if (path.startsWith('/img-key/')) {
        const key = decodeURIComponent(path.split('/').pop() ?? '')
        const entry = photoLibrary(userCacheDir).find((e) => e.key === key)
        if (!entry || !existsSync(entry.path)) { res.writeHead(404); res.end(); return }
        await serveImage(req, res, entry.path, url)
        return
      }

      if (path === '/img') {
        const p = url.searchParams.get('p') ?? ''
        if (!p) { res.writeHead(404); res.end(); return }
        const norm = normalize(p)
        if (norm.startsWith(projectDir+'/') && book !== norm.startsWith(join(projectDir,'.handbook')+'/')) { res.writeHead(403); res.end(); return }
        if (['.generation-jobs.json','.generation-jobs.json.tmp','workspace-state.json.tmp'].includes(norm.split('/').pop()!)) {
          res.writeHead(404); res.end(); return
        }
        const allowed =
          norm.startsWith(userDir + '/') ||
          norm.startsWith(join(pluginDir, '.photo-cache') + '/') ||
          norm.startsWith(join(pluginDir, '.treatment-cache') + '/') ||
          (!productionMode() && norm.startsWith(pluginDir + '/'))
        if (!allowed) { res.writeHead(403); res.end(); return }
        if (!existsSync(norm)) { res.writeHead(404); res.end(); return }
        await serveImage(req, res, norm, url)
        return
      }

      json(req, res, { error: 'not found' }, 404)
    } catch (error) {
      if (error instanceof PayloadTooLargeError) {
        json(req, res, { error: '请求体过大' }, 413)
        return
      }
      console.error('[photo-deck] handler error:', error instanceof Error ? error.name : 'unknown')
      json(req, res, { error: '服务器内部处理异常，请稍后重试' }, 500)
    }
  }

  // Pin even while reading the POST body. Otherwise cache pressure could
  // evict this writer before it has booked a job and create a second writer.
  let serving = 0
  return {
    busy:()=>serving>0 || jobs.busy(),
    async handle(...args:Parameters<typeof handle>) {
      serving++
      try { await handle(...args) } finally { serving-- }
    }
  }
}

// ── 路由与有界 LRU 工作区缓存 ───────────────────────────────

const KEY_RE = /^[A-Za-z0-9_-]{1,64}$/
export const SCRATCH_PROJECT = '_scratch'

const workspaces = new Map<string, ReturnType<typeof createWorkspace>>()

function workspaceFor(tenant: string, project: string, doc: DocumentKind): ReturnType<typeof createWorkspace> | null {
  const key = `${tenant}/${project}/${doc}`
  const existing = workspaces.get(key)
  if (existing) {
    // LRU 刷新
    workspaces.delete(key)
    workspaces.set(key, existing)
    return existing
  }
  const isLocalDefault = tenant === 'local' && project === SCRATCH_PROJECT
  const tenantRoot = join(dataRoot, 'workspaces', tenant)
  const userDir = isLocalDefault ? pluginDir : join(tenantRoot, project)
  if (!isLocalDefault && !existsSync(userDir)) {
    mkdirSync(tenantRoot, { recursive: true })
    const existingCount = readdirSync(tenantRoot).length
    if (existingCount >= MAX_PROJECTS_PER_TENANT) return null
  }
  mkdirSync(userDir, { recursive: true })
  const ws = createWorkspace(userDir, tenant, doc)
  if (workspaces.size >= MAX_WORKSPACES_IN_MEM) {
    const oldest = [...workspaces].find(([,w])=>!w.busy())?.[0]
    if (oldest === undefined) return null
    workspaces.delete(oldest)
  }
  workspaces.set(key, ws)
  return ws
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://x')
  const path = url.pathname

  try {
    if (path === '/healthz') {
      json(req, res, { ok: true, service: 'yx-photo-deck', cachedWorkspaces: workspaces.size })
      return
    }

    if (path === '/test-slide') {
      if (productionMode()) {
        json(req, res, { error: 'not found' }, 404)
        return
      }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      res.end(readFileSync(join(here, 'test-slide.html')))
      return
    }

    if (path === '/' || path === '/index.html') {
      if (req.headers['if-none-match'] === indexHtmlEtag) {
        res.writeHead(304, { etag: indexHtmlEtag, 'cache-control': 'no-cache' })
        res.end()
        return
      }
      if (acceptsGzip(req)) {
        res.writeHead(200, {
          'content-type': 'text/html; charset=utf-8',
          'content-encoding': 'gzip',
          'content-length': String(indexHtmlGzip.length),
          etag: indexHtmlEtag,
          vary: 'Accept-Encoding',
          'cache-control': 'no-cache',
          'x-content-type-options': 'nosniff',
        })
        res.end(indexHtmlGzip)
      } else {
        res.writeHead(200, {
          'content-type': 'text/html; charset=utf-8',
          'content-length': String(indexHtmlBuf.length),
          etag: indexHtmlEtag,
          vary: 'Accept-Encoding',
          'cache-control': 'no-cache',
          'x-content-type-options': 'nosniff',
        })
        res.end(indexHtmlBuf)
      }
      return
    }

    const identity = resolveIdentity(req as never)
    if (!identity) {
      json(req, res, { error: '未认证：PPT 工作区需要平台会话或租户凭据' }, 401)
      return
    }
    if (!KEY_RE.test(identity.tenant)) {
      json(req, res, { error: '无效的租户标识' }, 400)
      return
    }
    // 查询不打开稿件、不改变 LRU，也不消耗用户的生成或访问额度。
    // 正在接收提交的工作区也必须保留，避免写入任务之前的短暂空窗。
    if (path === '/api/jobs/pending' && req.method === 'GET') {
      const prefix = identity.tenant + '/'
      const active = [...workspaces].some(([key, workspace]) => key.startsWith(prefix) && workspace.busy())
      res.setHeader('Cache-Control', 'private, no-store')
      json(req, res, { active })
      return
    }
    if (!quotaGate.checkRpm(identity.tenant)) {
      json(req, res, { error: '请求过于频繁，请稍后再试' }, 429)
      return
    }
    const rawProject = url.searchParams.get('project') ?? ''
    const project = rawProject || SCRATCH_PROJECT
    if (!KEY_RE.test(project)) {
      json(req, res, { error: '无效的项目标识' }, 400)
      return
    }
    const docs=url.searchParams.getAll('document')
    if (docs.length>1 || docs.some(v=>v!=='proposal' && v!=='handbook')) {
      json(req, res, {error:'文档类型无效'},400);return
    }
    const ws = workspaceFor(identity.tenant, project, documentKind(docs[0]))
    if (!ws) {
      json(req, res, { error: '工作区已满，请等待其他任务结束或联系管理员。' }, 429)
      return
    }
    await ws.handle(req, res, url, path)
  } catch (error) {
    console.error('[photo-deck] top error:', error instanceof Error ? error.name : 'unknown')
    if (!res.headersSent) json(req, res, { error: '服务器内部处理异常，请稍后重试' }, 500)
  }
})

server.requestTimeout = 130_000
server.headersTimeout = 15_000
server.keepAliveTimeout = 15_000

const port = Number(process.env.YX_DECK_WORKSPACE_PORT ?? 4199)
const bind = process.env.YX_DECK_BIND ?? '127.0.0.1'
server.listen(port, bind, () => {
  console.log(`PPT 工作区已启动（sharp 高性能引擎）: http://${bind}:${port}`)
})
