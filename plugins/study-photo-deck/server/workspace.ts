/**
 * PPT 工作区服务器（零依赖 node:http）。
 *
 * 能力：
 * - 页数选择（5-14 页，封面/尾页固定，内容页按优先级增减）
 * - 主题配色切换（深空蓝/森野绿/窑火红）
 * - 单页编辑：文案字段、边框特效、配图、页内重掷
 * - 整本重掷：跨页特效重新随机过渡
 * - 导出 PPTX（微软雅黑原生文本框，学校老师可改字）
 *
 * 费用纪律：照片库浏览/换图零费用；「AI 生成新照片」是用户主动触发的明确计费操作
 * （走 YX_PHOTO_DECK_API_KEY，前端有费用提示），与产品「批次批准」精神一致。
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { join, dirname, extname, normalize } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildDeck, buildDisplayLists, type SlideSpec } from '../src/deck-builder.ts'
import { embedEastAsianFont } from '../src/postprocess-font.ts'
import { deepSpace, forest, kiln, derivePalette } from '../src/palette.ts'
import type { Palette } from '../src/palette.ts'
import { TREATMENTS, suitableTreatments, rng, type TreatmentKind } from '../src/treatments.ts'
import { assembleDeck, photoLibrary, resolvePhotos, addUserPhoto, photoCacheDir, type DeckState } from './content-library.ts'
import { generatePhoto } from '../src/photo-client.ts'
import { generateContent, contentToSpecs, llmReady } from './content-gen.ts'
import { resolveIdentity, productionMode } from './auth.ts'
import { searchWebPhotos, downloadWebPhoto } from './web-photo.ts'
import { setTreatmentCacheDir } from '../src/layouts.ts'
import { scaledPng, clampWidth } from '../src/scale-cache.ts'

const here = dirname(fileURLToPath(import.meta.url))
const pluginDir = join(here, '..')

/**
 * 数据布局（账户×项目二维隔离）：
 * - 本地开发（无鉴权配置）：tenant='local'、project='_scratch' 时 userDir=插件目录本身——
 *   state/照片/导出全部保持原位置，行为与单用户时代完全一致
 * - 云端生产：userDir=<dataRoot>/workspaces/<tenant>/<project>/，
 *   每账户每项目独立的 state/photo-cache/out。tenant 即账户边界（本产品一租户=一账户），
 *   project 只是租户自己命名空间内的组织键——跨租户读取在结构上不可能，
 *   不需要额外的项目归属校验
 * 模板照片（.photo-cache 里的库存）是共享静态资产，所有工作区可读。
 */
const dataRoot = process.env.YX_DECK_DATA_DIR ?? join(pluginDir, 'data')

export const THEMES: Record<string, { label: string; palette: Palette; swatch: string[] }> = {
  deepSpace: { label: '深空蓝', palette: deepSpace, swatch: ['#0E2A47', '#F0A020', '#FFFFFF'] },
  forest: { label: '森野绿', palette: forest, swatch: ['#1A3C34', '#D9A441', '#FFFFFF'] },
  kiln: { label: '窑火红', palette: kiln, swatch: ['#3B2321', '#C96F2B', '#FFFFFF'] },
}

// ── 状态 ──────────────────────────────────────────────────

interface State {
  theme: string
  /** 自定义色相种子（theme='custom' 时生效） */
  seedColor?: string
  /** 整本单角色配色覆盖（点部件刷色·整本作用域）：角色 → hex */
  paletteOverrides?: Partial<Palette>
  /** 仅本页单角色覆盖（点部件刷色·本页作用域）：页码 → 角色 → hex */
  pageOverrides?: Record<number, Partial<Palette>>
  /** 文本框拖拽位置覆盖：页码 → itemId(t0/t1/…) → 英寸偏移。
   *  渲染期经 OverrideCanvas 叠加，预览与导出共用——用户拖到哪，PPTX 里就在哪。 */
  itemOverrides?: Record<number, Record<string, { dx: number; dy: number }>>
  pageCount: number
  deckSeed: number
  pages: SlideSpec[]
}

// ── HTTP 工具 ─────────────────────────────────────────────

function json(res: ServerResponse, data: unknown, status = 200) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(data))
}

async function body(req: IncomingMessage): Promise<Record<string, unknown>> {
  let raw = ''
  for await (const chunk of req) raw += chunk
  try { return JSON.parse(raw || '{}') } catch { return {} }
}

// ── 页面编辑：字段序列化/反序列化（| 分隔行格式） ──────────

function serializePage(spec: SlideSpec): Record<string, unknown> {
  const s = spec as unknown as Record<string, unknown>
  const out: Record<string, unknown> = { kind: spec.kind }
  for (const key of ['kicker', 'heading', 'title', 'subtitle', 'intro', 'body', 'note', 'footnote', 'number', 'photo', 'photoSide', 'treatment', 'seed', 'photoScene', 'photos', 'treatmentIntensity'] as const) {
    if (s[key] !== undefined) out[key] = s[key]
  }
  // 数组字段转行文本
  if (Array.isArray(s.cards)) out.cardsText = (s.cards as Array<{ title: string; body: string }>).map((c) => `${c.title}|${c.body}`).join('\n')
  if (Array.isArray(s.rules)) out.rulesText = (s.rules as Array<{ title: string; body: string }>).map((c) => `${c.title}|${c.body}`).join('\n')
  if (Array.isArray(s.stats)) out.statsText = (s.stats as Array<{ value: string; label: string; caption?: string }>).map((c) => `${c.value}|${c.label}|${c.caption ?? ''}`).join('\n')
  if (Array.isArray(s.entries)) out.entriesText = (s.entries as Array<{ time: string; title: string; detail?: string }>).map((c) => `${c.time}|${c.title}|${c.detail ?? ''}`).join('\n')
  if (Array.isArray(s.lines)) out.linesText = (s.lines as Array<{ label: string; value: string }>).map((c) => `${c.label}|${c.value}`).join('\n')
  if (Array.isArray(s.items)) out.itemsText = (s.items as string[]).join('\n')
  if (Array.isArray(s.bullets)) out.bulletsText = (s.bullets as string[]).join('\n')
  if (Array.isArray(s.facts)) out.factsText = (s.facts as string[]).join('\n')
  if (Array.isArray(s.photos)) out.photosList = s.photos
  return out
}

function applyPagePatch(spec: SlideSpec, patch: Record<string, unknown>): SlideSpec {
  const out = { ...spec } as unknown as Record<string, unknown>
  for (const key of ['kicker', 'heading', 'title', 'subtitle', 'intro', 'body', 'note', 'footnote', 'number', 'photoSide'] as const) {
    if (typeof patch[key] === 'string') out[key] = patch[key]
  }
  if (typeof patch.photo === 'string') out.photo = patch.photo
  if (Array.isArray(patch.photosList)) out.photos = patch.photosList
  if (typeof patch.treatment === 'string') out.treatment = patch.treatment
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
  return out as SlideSpec
}


/** 单个用户的工作区：状态/照片缓存/导出全部按用户隔离 */
function createWorkspace(userDir: string) {
  const stateFile = join(userDir, 'workspace-state.json')
  const outDir = join(userDir, 'out')
  const userCacheDir = join(userDir, '.photo-cache')
  mkdirSync(outDir, { recursive: true })
  mkdirSync(userCacheDir, { recursive: true })

  function loadState(): State {
    if (existsSync(stateFile)) {
      try { return JSON.parse(readFileSync(stateFile, 'utf8')) as State } catch { /* 损坏重建 */ }
    }
    const deckSeed = 20260415
    const pages = assembleDeck(11, deckSeed)
    return { theme: 'deepSpace', pageCount: 11, deckSeed, pages }
  }

  let state = loadState()
  // 重建校验：pages 数量与 pageCount 不符时重装
  if (state.pages.length !== state.pageCount) {
    state.pages = assembleDeck(state.pageCount, state.deckSeed)
  }

  function saveState() {
    writeFileSync(stateFile, JSON.stringify(state, null, 2))
  }

  /**
   * 图片响应统一出口：?w= 目标宽度缩放（磁盘缓存派生）+ immutable 长缓存。
   * 设计依据：照片/treatment 产物全是内容寻址的一次性文件，路径不变内容就不变——
   * immutable 安全。原 no-cache 时代浏览器每次刷新重下 65MB，是工作区卡顿首因。
   */
  const scaledDir = join(userDir, '.scaled-cache')
  function serveImage(res: ServerResponse, filePath: string, url: URL) {
    const ext = extname(filePath).toLowerCase()
    let finalPath = filePath
    const wParam = Number(url.searchParams.get('w') ?? 0)
    // 仅 PNG 走零依赖缩放管线（生成图/特效产物全是 PNG）；JPEG 等原样输出
    if (wParam && ext === '.png') {
      try {
        finalPath = scaledPng(filePath, clampWidth(wParam), scaledDir)
      } catch {
        finalPath = filePath // 缩放失败兜底原图, 不阻塞展示
      }
    }
    const mime = finalPath.endsWith('.png') ? 'image/png' : finalPath.endsWith('.jpg') || finalPath.endsWith('.jpeg') ? 'image/jpeg' : 'application/octet-stream'
    res.writeHead(200, { 'content-type': mime, 'cache-control': 'public, max-age=31536000, immutable' })
    res.end(readFileSync(finalPath))
  }

  function palette(): Palette {
    const base = state.theme === 'custom' && state.seedColor ? derivePalette(state.seedColor) : (THEMES[state.theme]?.palette ?? deepSpace)
    return state.paletteOverrides ? { ...base, ...state.paletteOverrides } : base
  }

  /** 逐页配色：主题/派生 → 整本覆盖 → 本页覆盖，三层叠加 */
  function pagePalette(idx: number): Palette {
    const deck = palette()
    const pg = state.pageOverrides?.[idx]
    return pg ? { ...deck, ...pg } : deck
  }

  // 显示列表缓存（state 变更即失效）
  let previewCache: { key: string; lists: unknown[] } | null = null
  function previews(): unknown[] {
    const key = JSON.stringify(state)
    if (previewCache?.key === key) return previewCache.lists
    // 特效缓存随工作区落卷（2026-12-18 卡顿治理）：原来放容器层 .treatment-cache,
    // 每次镜像重建 28 张图的特效全部重算——首次加载几十秒 CPU 阻塞全在这。
    // node 单线程+buildDisplayLists 同步算完, 目录切换无并发交错风险。
    setTreatmentCacheDir(join(userDir, '.treatment-cache'))
    const resolved = resolvePhotos(state.pages, photoLibrary(userCacheDir))
    const lists = buildDisplayLists(resolved, pagePalette, (idx) => state.itemOverrides?.[idx])
    previewCache = { key, lists }
    return lists
  }


  async function handle(req: IncomingMessage, res: ServerResponse, url: URL, path: string): Promise<void> {
    try {
    if (path === '/api/state') {
      json(res, {
        theme: state.theme,
        seedColor: state.seedColor,
        derived: { ink: palette().ink, accent: palette().accent, accent2: palette().accent2 },
        palette: palette(),
        paletteOverrides: state.paletteOverrides ?? {},
        pageOverrides: state.pageOverrides ?? {},
        llmReady: llmReady(),
        pageCount: state.pageCount,
        deckSeed: state.deckSeed,
        itemOverrides: state.itemOverrides ?? {},
        pages: state.pages.map(serializePage),
        themes: Object.entries(THEMES).map(([id, t]) => ({ id, label: t.label, swatch: t.swatch })),
        treatments: TREATMENTS,
        photos: photoLibrary(userCacheDir).map((p) => ({ key: p.key, label: p.label })),
      })
      return
    }

    if (path.startsWith('/api/preview/')) {
      const idx = Number(path.split('/').pop())
      const lists = previews() as unknown[]
      if (idx >= 0 && idx < lists.length) { json(res, lists[idx]); return }
      json(res, { error: '页码越界' }, 404)
      return
    }

    // 内容生成：一句话说清活动 → LLM 写文案 → 整本重排（结构程序定, 叙述模型写）
    if (path === '/api/content/generate' && req.method === 'POST') {
      const b = await body(req)
      const brief = typeof b.brief === 'string' ? b.brief.trim() : ''
      if (!brief) { json(res, { error: '先用一句话说清活动' }, 400); return }
      if (!llmReady()) { json(res, { error: '未配置文本模型（YX_DECK_LLM_KEY）。生图密钥只含图像模型，不能写文案。' }, 503); return }
      try {
        const { content, retried } = await generateContent(brief)
        const specs = contentToSpecs(content)
        // 特效分配与 assembleDeck 同规则：按版式适配池, 相邻页不重复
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
        state.pageCount = state.pages.length
        state.pageOverrides = undefined // 页序全变, 页级刷色作废（整本覆盖保留）
        state.itemOverrides = undefined // 同理, 拖拽偏移也随页序作废
        previewCache = null
        saveState()
        json(res, { ok: true, retried, pageCount: state.pages.length, title: content.cover.title })
      } catch (error) {
        json(res, { error: error instanceof Error ? error.message : String(error) }, 502)
      }
      return
    }

    // AI 生成新照片：走 YX_PHOTO_DECK_API_KEY，用户主动触发、明确计费。
    // 生成 20-60 秒，前端转圈等待；成功后进照片库顶部。
    if (path === '/api/photos/generate' && req.method === 'POST') {
      const b = await body(req)
      const scene = typeof b.scene === 'string' ? b.scene.trim() : ''
      if (!scene) { json(res, { error: '场景描述不能为空' }, 400); return }
      if (!process.env.YX_PHOTO_DECK_API_KEY?.trim()) {
        json(res, { error: '服务器未配置生图密钥（YX_PHOTO_DECK_API_KEY）' }, 503); return
      }
      const orientation = b.orientation === 'portrait' ? 'portrait' as const : 'landscape' as const
      try {
        const file = await generatePhoto({ scene, orientation, cacheDir: userCacheDir })
        const key = 'ai' + Date.now().toString(36)
        const label = scene.length > 12 ? scene.slice(0, 12) + '…' : scene
        addUserPhoto({ key, label, path: file }, userCacheDir)
        json(res, { ok: true, key, label, photos: photoLibrary(userCacheDir).map((p) => ({ key: p.key, label: p.label })) })
      } catch (error) {
        json(res, { error: error instanceof Error ? error.message : String(error) }, 502)
      }
      return
    }

    // 网络实景图搜索：Bing 抓取 → 水印/广告源黑名单过滤 → 候选网格。
    // 零费用（不碰生图 API）；用户从候选里挑中的才会下载入库。
    if (path === '/api/photos/web-search' && req.method === 'POST') {
      const b = await body(req)
      const q = typeof b.query === 'string' ? b.query.trim() : ''
      if (!q) { json(res, { error: '搜索词不能为空' }, 400); return }
      try {
        const candidates = await searchWebPhotos(q, 24)
        json(res, { ok: true, candidates })
      } catch (error) {
        json(res, { error: error instanceof Error ? error.message : String(error) }, 502)
      }
      return
    }

    // 挑中的网络图下载入库（进照片库顶部，与 AI 生成图同等待遇）
    if (path === '/api/photos/web-import' && req.method === 'POST') {
      const b = await body(req)
      const url = typeof b.url === 'string' ? b.url.trim() : ''
      if (!/^https?:\/\//.test(url)) { json(res, { error: '无效的图片地址' }, 400); return }
      try {
        const key = 'web' + Date.now().toString(36)
        const file = await downloadWebPhoto(url, userCacheDir, key)
        const host = new URL(url).hostname.replace(/^www\./, '')
        const labelBase = typeof b.title === 'string' && b.title.trim() ? b.title.trim() : host
        const label = '网·' + (labelBase.length > 10 ? labelBase.slice(0, 10) + '…' : labelBase)
        addUserPhoto({ key, label, path: file }, userCacheDir)
        json(res, { ok: true, key, label, host, photos: photoLibrary(userCacheDir).map((p) => ({ key: p.key, label: p.label })) })
      } catch (error) {
        json(res, { error: error instanceof Error ? error.message : String(error) }, 502)
      }
      return
    }

    if (path === '/api/config' && req.method === 'POST') {
      const b = await body(req)
      if (typeof b.theme === 'string' && THEMES[b.theme]) { state.theme = b.theme; state.paletteOverrides = {}; state.pageOverrides = undefined }
      if (typeof b.seedColor === 'string' && /^[0-9A-Fa-f]{6}$/.test(b.seedColor)) {
        state.theme = 'custom'
        state.seedColor = b.seedColor.toUpperCase()
        state.paletteOverrides = {}
        state.pageOverrides = undefined
      }
      // 单角色刷色：{ roleColor: { role, hex, scope: 'deck'|'page', page } }，hex 为 null 时重置
      if (b.roleColor && typeof b.roleColor === 'object') {
        const rc = b.roleColor as { role?: string; hex?: string | null; scope?: string; page?: number }
        const ROLES = ['ink', 'paper', 'card', 'accent', 'accent2', 'text', 'muted', 'onInk']
        if (rc.role && ROLES.includes(rc.role)) {
          const validHex = typeof rc.hex === 'string' && /^[0-9A-Fa-f]{6}$/.test(rc.hex) ? rc.hex.toUpperCase() : null
          if (rc.scope === 'page' && typeof rc.page === 'number' && rc.page >= 0 && rc.page < state.pages.length) {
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
        const n = Math.max(5, Math.min(14, Math.round(b.pageCount)))
        if (n !== state.pageCount) {
          state.pageCount = n
          state.pages = assembleDeck(n, state.deckSeed, state.pages)
        }
      }
      saveState()
      json(res, { ok: true, pageCount: state.pageCount })
      return
    }

    if (path === '/api/reroll-deck' && req.method === 'POST') {
      // 整本重掷：清空所有特效分配重新随机
      state.deckSeed = Math.floor(Math.random() * 1000000)
      for (const p of state.pages) { delete p.treatment; delete p.seed }
      state.pages = assembleDeck(state.pageCount, state.deckSeed, state.pages)
      saveState()
      json(res, { ok: true, deckSeed: state.deckSeed })
      return
    }

    // 文本框拖拽：{ itemId, dx, dy } 绝对偏移（英寸）；{ itemId, reset:true } 复位；
    // { resetAll: true } 清空本页全部偏移。偏移叠加在版式原位置上，
    // 预览与导出共用同一份数据（OverrideCanvas 装饰层）。
    const itemMatch = path.match(/^\/api\/page\/(\d+)\/item$/)
    if (itemMatch && req.method === 'POST') {
      const idx = Number(itemMatch[1])
      if (idx < 0 || idx >= state.pages.length) { json(res, { error: '页码越界' }, 404); return }
      const b = await body(req)
      state.itemOverrides = state.itemOverrides ?? {}
      if (b.resetAll === true) {
        delete state.itemOverrides[idx]
      } else {
        const itemId = typeof b.itemId === 'string' && /^t\d{1,2}$/.test(b.itemId) ? b.itemId : null
        if (!itemId) { json(res, { error: '无效的 itemId' }, 400); return }
        const cur = { ...(state.itemOverrides[idx] ?? {}) }
        if (b.reset === true) {
          delete cur[itemId]
        } else if (typeof b.dx === 'number' && typeof b.dy === 'number' && isFinite(b.dx) && isFinite(b.dy)) {
          // 钳制在页面尺度内，防脏数据把文本框挪出画布再也拖不回来
          const clamp = (v: number) => Math.max(-13, Math.min(13, Math.round(v * 1000) / 1000))
          cur[itemId] = { dx: clamp(b.dx), dy: clamp(b.dy) }
        } else {
          json(res, { error: '需要 dx/dy 数值或 reset' }, 400); return
        }
        if (Object.keys(cur).length) state.itemOverrides[idx] = cur
        else delete state.itemOverrides[idx]
      }
      if (!Object.keys(state.itemOverrides).length) state.itemOverrides = undefined
      saveState()
      json(res, { ok: true, itemOverrides: state.itemOverrides?.[idx] ?? {} })
      return
    }

    const pageMatch = path.match(/^\/api\/page\/(\d+)(\/reroll)?$/)
    if (pageMatch && req.method === 'POST') {
      const idx = Number(pageMatch[1])
      if (idx < 0 || idx >= state.pages.length) { json(res, { error: '页码越界' }, 404); return }
      if (pageMatch[2] === '/reroll') {
        // 单页重掷特效（相邻页避让）
        const rand = rng(Math.floor(Math.random() * 1000000))
        const cur = state.pages[idx]!.treatment
        const ASPECT: Record<string, number> = { split: 0.69, timeline: 0.55, stats: 4.84, rules: 6.5 }
        const pool = state.pages[idx]!.kind === 'collage' ? ['torn', 'stamp', 'polaroid'] as const : suitableTreatments(ASPECT[state.pages[idx]!.kind] ?? 1.2)
        let t: TreatmentKind = pool[Math.floor(rand() * pool.length)]!
        let guard = 0
        while (t === cur && guard++ < 6) t = pool[Math.floor(rand() * pool.length)]!
        state.pages[idx]!.treatment = t
        state.pages[idx]!.seed = Math.floor(rand() * 90000) + 1000
      } else {
        const b = await body(req)
        state.pages[idx] = applyPagePatch(state.pages[idx]!, b)
      }
      saveState()
      json(res, { ok: true })
      return
    }

    if (path === '/api/export' && req.method === 'POST') {
      setTreatmentCacheDir(join(userDir, '.treatment-cache'))
      const resolved = resolvePhotos(state.pages, photoLibrary(userCacheDir))
      const out = join(outDir, `${state.pages[0] && 'title' in state.pages[0] ? (state.pages[0] as { title?: string }).title : '研学'}-工作区导出.pptx`)
      const result = await buildDeck(resolved, pagePalette, out, (idx) => state.itemOverrides?.[idx])
      await embedEastAsianFont(out)
      json(res, {
        ok: true, file: out, pages: result.pages,
        copyIssues: result.copyIssues, warnings: result.warnings,
      })
      return
    }

    if (path.startsWith('/img-key/')) {
      const key = path.split('/').pop() ?? ''
      const entry = photoLibrary(userCacheDir).find((e) => e.key === key)
      if (!entry || !existsSync(entry.path)) { res.writeHead(404); res.end(); return }
      serveImage(res, entry.path, url)
      return
    }

    // 图片服务：本工作区文件 + 共享库存照片/特效缓存（防目录穿越 + 跨工作区读取）。
    // 账户×项目隔离的执行点之一：dataRoot 整棵树不再裸奔——别的租户/项目的照片路径猜到了也不给。
    if (path === '/img') {
      const p = url.searchParams.get('p') ?? ''
      const norm = normalize(p)
      const allowed =
        norm.startsWith(userDir + '/') ||
        norm.startsWith(join(pluginDir, '.photo-cache') + '/') ||
        norm.startsWith(join(pluginDir, '.treatment-cache') + '/') ||
        // 本地模式 userDir==pluginDir，上面第一条已经覆盖；这里兜底兼容旧数据根的库存路径
        (!productionMode() && norm.startsWith(pluginDir + '/'))
      if (!allowed) { res.writeHead(403); res.end(); return }
      if (!existsSync(norm)) { res.writeHead(404); res.end(); return }
      serveImage(res, norm, url)
      return
    }

    json(res, { error: 'not found' }, 404)
  } catch (error) {
      json(res, { error: error instanceof Error ? error.message : String(error) }, 500)
    }
  }

  return { handle }
}

// ── 路由 ──────────────────────────────────────────────────

/** tenant/project 合法性：防路径穿越。project 是租户命名空间内的组织键 */
const KEY_RE = /^[A-Za-z0-9_-]{1,64}$/

export const SCRATCH_PROJECT = '_scratch'

const workspaces = new Map<string, ReturnType<typeof createWorkspace>>()
function workspaceFor(tenant: string, project: string): ReturnType<typeof createWorkspace> {
  const key = `${tenant}/${project}`
  let ws = workspaces.get(key)
  if (!ws) {
    // 本地默认工作区用插件目录本身——既有 state/照片/导出位置不变
    const isLocalDefault = tenant === 'local' && project === SCRATCH_PROJECT
    const userDir = isLocalDefault ? pluginDir : join(dataRoot, 'workspaces', tenant, project)
    mkdirSync(userDir, { recursive: true })
    ws = createWorkspace(userDir)
    workspaces.set(key, ws)
  }
  return ws
}

setTreatmentCacheDir(join(pluginDir, '.treatment-cache'))

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://x')
  const path = url.pathname

  try {
    if (path === '/test-slide') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      res.end(readFileSync(join(here, 'test-slide.html')))
      return
    }

    if (path === '/' || path === '/index.html') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      res.end(readFileSync(join(here, 'index.html')))
      return
    }

    // 身份解析见 auth.ts：生产=内部密钥头(桥)或租户JWT(实例Agent)；本地=local。
    const identity = resolveIdentity(req as never)
    if (!identity) {
      json(res, { error: '未认证：PPT 工作区需要平台会话或租户凭据' }, 401)
      return
    }
    if (!KEY_RE.test(identity.tenant)) {
      json(res, { error: '无效的租户标识' }, 400)
      return
    }
    // 项目维度：query ?project=（iframe URL 与 Agent 工具都走它）。缺省=_scratch 草稿空间。
    const rawProject = url.searchParams.get('project') ?? ''
    const project = rawProject || SCRATCH_PROJECT
    if (!KEY_RE.test(project)) {
      json(res, { error: '无效的项目标识' }, 400)
      return
    }
    const ws = workspaceFor(identity.tenant, project)
    await ws.handle(req, res, url, path)
  } catch (error) {
    json(res, { error: error instanceof Error ? error.message : String(error) }, 500)
  }
})

const port = Number(process.env.YX_DECK_WORKSPACE_PORT ?? 4199)
// 容器里必须绑 0.0.0.0 才能被同网络的 spawner 桥代理到；本机开发保持 127.0.0.1
const bind = process.env.YX_DECK_BIND ?? '127.0.0.1'
server.listen(port, bind, () => {
  console.log(`PPT 工作区已启动: http://${bind}:${port}`)
})
