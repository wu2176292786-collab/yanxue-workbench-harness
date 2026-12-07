/**
 * 研学视觉灵感库：浏览 dsh-image-gen 插件的公开案例目录（awesome-gpt-image-2 与手绘风格图鉴），
 * 数据全部来自它的 /inspiration HTTP 接口；色彩方案在浏览器里从真实图片提取。
 */
import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { Check, Copy, Heart, ImagePlus, RefreshCw, Search, Send, X } from 'lucide-react'

const API = '/plugins/dsh-image-gen/inspiration'

export interface InspCase {
  id: string
  title: string
  imageAlt?: string
  sourceLabel?: string
  sourceUrl?: string
  prompt?: string
  promptPreview?: string
  category?: string
  styles?: string[]
  scenes?: string[]
  featured?: boolean
}

export interface InspSource {
  id: string
  label: string
  categories: string[]
  styles: string[]
  scenes: string[]
  cases: InspCase[]
}

interface Catalog { sources: InspSource[] }

// 实例无外网（yx-tenant-net 故意隔离），插件直连 GitHub 取图永远 502；
// 改走控制面镜像桥：spawner 从云端本地镜像发图，浏览器同源可达。
const imageUrl = (sourceId: string, caseId: string) => `/__yx/inspiration-image/${encodeURIComponent(sourceId)}/${encodeURIComponent(caseId)}`

const FAV_KEY = 'xc-insp-favs'
const loadFavs = (): Set<string> => { try { return new Set(JSON.parse(localStorage.getItem(FAV_KEY) ?? '[]') as string[]) } catch { return new Set() } }

/** Median-cut-ish palette: quantize pixels, keep the most frequent distinct colors. Real extraction from the loaded image. */
async function extractPalette(url: string, count = 5): Promise<string[]> {
  const img = await new Promise<HTMLImageElement>((ok, no) => {
    const el = new Image()
    el.onload = () => ok(el)
    el.onerror = () => no(new Error('img'))
    el.src = url
  })
  const w = 48, h = 48
  const canvas = document.createElement('canvas')
  canvas.width = w; canvas.height = h
  const g = canvas.getContext('2d')
  if (!g) return []
  g.drawImage(img, 0, 0, w, h)
  const data = g.getImageData(0, 0, w, h).data
  const buckets = new Map<number, { n: number; r: number; g: number; b: number }>()
  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3]!
    if (a < 200) continue
    const r = data[i]!, gg = data[i + 1]!, b = data[i + 2]!
    const key = ((r >> 4) << 8) | ((gg >> 4) << 4) | (b >> 4)
    const cur = buckets.get(key) ?? { n: 0, r: 0, g: 0, b: 0 }
    cur.n += 1; cur.r += r; cur.g += gg; cur.b += b
    buckets.set(key, cur)
  }
  const hex = (v: { n: number; r: number; g: number; b: number }) =>
    '#' + [v.r / v.n, v.g / v.n, v.b / v.n].map(x => Math.round(x).toString(16).padStart(2, '0')).join('').toUpperCase()
  const sorted = [...buckets.values()].sort((a, b2) => b2.n - a.n)
  const out: string[] = []
  for (const v of sorted) {
    const c = hex(v)
    const tooClose = out.some(o => {
      const d = [0, 1, 2].reduce((acc, i) => acc + Math.abs(parseInt(o.slice(1 + i * 2, 3 + i * 2), 16) - parseInt(c.slice(1 + i * 2, 3 + i * 2), 16)), 0)
      return d < 60
    })
    if (!tooClose) out.push(c)
    if (out.length >= count) break
  }
  return out
}

const TRAITS = [
  { id: 'style', label: '艺术风格' },
  { id: 'compose', label: '构图方式' },
  { id: 'color', label: '色彩方案' },
  { id: 'texture', label: '材质质感' },
  { id: 'light', label: '光影表现' },
  { id: 'type', label: '文字布局' },
] as const

export function InspirationPanel({ sessionId }: { sessionId?: string }) {
  const [catalog, setCatalog] = useState<Catalog | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [sourceId, setSourceId] = useState<string | null>(null)
  const [category, setCategory] = useState<string | null>(null)
  const [favOnly, setFavOnly] = useState(false)
  const [favs, setFavs] = useState<Set<string>>(loadFavs)
  const [selected, setSelected] = useState<{ source: InspSource; item: InspCase } | null>(null)
  const [refreshing, setRefreshing] = useState(false)

  const load = () => {
    fetch(`${API}/catalog`).then(r => r.ok ? r.json() : Promise.reject(new Error(String(r.status))))
      .then((d: Catalog) => { setCatalog(d); setError(null) }, e => setError(`灵感目录读取失败（${String(e)}）`))
  }
  useEffect(load, [])

  const toggleFav = (key: string) => {
    setFavs(prev => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key); else next.add(key)
      try { localStorage.setItem(FAV_KEY, JSON.stringify([...next])) } catch { /* private mode */ }
      return next
    })
  }

  const refresh = () => {
    setRefreshing(true)
    fetch(`${API}/refresh`, { method: 'POST' }).then(r => r.ok ? r.json() : Promise.reject(new Error(String(r.status))))
      .then((d: Catalog) => setCatalog(d), () => {})
      .finally(() => setRefreshing(false))
  }

  const allCases = useMemo(() => (catalog?.sources ?? []).flatMap(s => s.cases.map(item => ({ source: s, item }))), [catalog])
  const total = allCases.length

  const categories = useMemo(() => {
    const counts = new Map<string, number>()
    for (const { source, item } of allCases) {
      if (sourceId && source.id !== sourceId) continue
      const cat = item.category ?? '未分类'
      counts.set(cat, (counts.get(cat) ?? 0) + 1)
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1])
  }, [allCases, sourceId])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return allCases.filter(({ source, item }) => {
      if (sourceId && source.id !== sourceId) return false
      if (category && (item.category ?? '未分类') !== category) return false
      if (favOnly && !favs.has(`${source.id}/${item.id}`)) return false
      if (!q) return true
      const hay = `${item.title} ${item.promptPreview ?? ''} ${item.category ?? ''} ${(item.styles ?? []).join(' ')} ${(item.scenes ?? []).join(' ')} ${item.sourceLabel ?? ''}`.toLowerCase()
      return hay.includes(q)
    })
  }, [allCases, sourceId, category, favOnly, favs, query])

  if (error) return <div className="xc-card xc-panel"><div className="xc-empty">{error}<br /><button type="button" className="xc-btn" onClick={load}>重试</button></div></div>
  if (!catalog) return <div className="xc-card xc-panel"><div className="xc-empty">灵感目录读取中…</div></div>

  return <div className="insp">
    <header className="insp-hero">
      <div className="insp-hero-text">
        <small>INSPIRATION STUDIO</small>
        <h3>研学视觉灵感库</h3>
        <p>发现优秀设计，解构视觉基因，快速应用到研学物料创作。</p>
      </div>
      <span className="insp-hero-art" aria-hidden>🏕️</span>
    </header>

    <div className="insp-sources">
      {catalog.sources.map(s => <button key={s.id} type="button" className="insp-source" data-on={sourceId === s.id} onClick={() => setSourceId(cur => cur === s.id ? null : s.id)}>
        <span className="insp-source-icon" aria-hidden>{s.id === 'handraw-style' ? '✏️' : '🖼️'}</span>
        <span className="insp-source-text"><b>{s.id === 'handraw-style' ? '手绘风格图鉴' : 'GPT Image 案例库'}</b><small>{s.cases.length} 个创意案例</small></span>
        <span className="insp-source-arrow" aria-hidden>›</span>
      </button>)}
    </div>

    <div className="insp-searchrow">
      <label className="insp-search"><Search size={14} /><input value={query} onChange={e => setQuery(e.target.value)} placeholder="搜索风格、场景、提示词或设计案例…" /></label>
      <button type="button" className="xc-btn" data-on={favOnly} onClick={() => setFavOnly(v => !v)} title="只看收藏"><Heart size={14} fill={favOnly ? 'currentColor' : 'none'} />收藏</button>
      <button type="button" className="xc-btn" onClick={refresh} disabled={refreshing} title="从公开仓库检查更新"><RefreshCw size={14} className={refreshing ? 'insp-spin' : undefined} />更新</button>
    </div>

    <div className="insp-cats" role="listbox" aria-label="分类">
      <button type="button" className="insp-chip" data-on={category === null} onClick={() => setCategory(null)}>全部 {sourceId ? allCases.filter(c => c.source.id === sourceId).length : total}</button>
      {categories.map(([cat, n]) => <button key={cat} type="button" className="insp-chip" data-on={category === cat} onClick={() => setCategory(cur => cur === cat ? null : cat)}>{cat.replace(/^风格 · /, '')} {n}</button>)}
    </div>

    <div className="insp-gridhead"><b>探索灵感</b><small>{filtered.length} / {total} 个案例</small></div>
    <div className="insp-grid">
      {filtered.slice(0, 60).map(({ source, item }) => {
        const key = `${source.id}/${item.id}`
        return <article key={key} className="insp-card">
          <button type="button" className="insp-thumb" onClick={() => setSelected({ source, item })} title="查看灵感解构">
            <img loading="lazy" src={imageUrl(source.id, item.id)} alt={item.imageAlt ?? item.title} />
            <span className="insp-heart" data-on={favs.has(key)} onClick={e => { e.stopPropagation(); toggleFav(key) }} role="button" aria-label="收藏"><Heart size={13} fill={favs.has(key) ? 'currentColor' : 'none'} /></span>
          </button>
          <div className="insp-card-body">
            <b className="xc-ellipsis" title={item.title}>{item.title}</b>
            <div className="insp-tags">{(item.styles ?? []).slice(0, 2).map(t => <span key={t}>{t}</span>)}{(item.scenes ?? []).slice(0, 1).map(t => <span key={t}>{t}</span>)}</div>
            <div className="insp-card-actions">
              <button type="button" className="insp-use" onClick={() => setSelected({ source, item })}><ImagePlus size={12} />使用灵感</button>
            </div>
          </div>
        </article>
      })}
      {filtered.length === 0 && <div className="xc-empty" style={{ gridColumn: '1 / -1' }}>没有符合条件的案例，换个关键词或分类试试。</div>}
      {filtered.length > 60 && <div className="xc-muted" style={{ gridColumn: '1 / -1', fontSize: 11, textAlign: 'center', padding: 6 }}>还有 {filtered.length - 60} 个，用搜索或分类继续缩小范围</div>}
    </div>

    {selected && <InspDetail source={selected.source} item={selected.item} sessionId={sessionId} onClose={() => setSelected(null)} />}
  </div>
}

function InspDetail({ source, item, sessionId, onClose }: { source: InspSource; item: InspCase; sessionId?: string; onClose: () => void }) {
  const [palette, setPalette] = useState<string[]>([])
  const [traits, setTraits] = useState<Set<string>>(new Set(['style', 'color', 'compose']))
  const [feedback, setFeedback] = useState<string | null>(null)
  const imgUrl = imageUrl(source.id, item.id)
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let alive = true
    extractPalette(imgUrl).then(p => { if (alive) setPalette(p) }, () => {})
    return () => { alive = false }
  }, [imgUrl])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])

  const directive = useMemo(() => {
    const names = TRAITS.filter(t => traits.has(t.id)).map(t => t.label)
    const lines = [
      `灵感参考：「${item.title}」（${source.id === 'handraw-style' ? '手绘风格图鉴' : 'GPT Image 案例库'}${item.sourceLabel ? ` · ${item.sourceLabel}` : ''}）`,
      `请继承：${names.join('、') || '整体视觉语言'}。`,
    ]
    if (palette.length && traits.has('color')) lines.push(`色彩方案（从参考图提取）：${palette.join('、')}`)
    lines.push(`风格解析：${item.promptPreview ?? item.prompt?.slice(0, 300) ?? item.title}`)
    if (item.prompt) lines.push('', '原始提示词：', item.prompt)
    lines.push('', '请先确认理解，等我说开始再用到当前研学物料的设计中。')
    return lines.join('\n')
  }, [item, source, palette, traits])

  const copy = () => {
    navigator.clipboard.writeText(directive).then(() => setFeedback('灵感指令已复制，粘贴到对话框即可用'), () => setFeedback('复制失败，请手动选择文字'))
    setTimeout(() => setFeedback(null), 3000)
  }

  const apply = () => {
    if (!sessionId) { copy(); return }
    fetch('/study-canvas/followup', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'inspire', sessionId, text: directive }),
    }).then(
      r => setFeedback(r.ok ? '已作为你的消息发给 Agent' : `发送失败（${r.status}），请改用复制`),
      () => setFeedback('发送失败，请改用复制'),
    )
    setTimeout(() => setFeedback(null), 3000)
  }

  return <>
    <div className="insp-detail-backdrop" onClick={onClose} />
    <aside className="insp-detail" role="dialog" aria-label={`灵感解构：${item.title}`} ref={ref}>
      <header className="insp-detail-head">
        <div className="xc-grow" style={{ minWidth: 0 }}>
          <small>AI 灵感解构</small>
          <b className="xc-ellipsis" title={item.title}>{item.title}</b>
        </div>
        <button type="button" className="xc-btn" onClick={onClose} aria-label="关闭"><X size={14} /></button>
      </header>
      <div className="insp-detail-body">
        <div className="insp-detail-imgwrap"><img src={imgUrl} alt={item.imageAlt ?? item.title} /></div>
        <div className="insp-detail-meta">
          {item.sourceLabel && <span>{item.sourceLabel}</span>}
          {item.category && <span>{item.category}</span>}
          {item.sourceUrl && <a href={item.sourceUrl} target="_blank" rel="noreferrer">原始出处 ↗</a>}
        </div>

        <section className="insp-sec">
          <h4>视觉基因分析 <small>来自案例档案</small></h4>
          <div className="insp-gene">
            <div><dt>艺术方向</dt><dd>{(item.styles ?? []).join('、') || '档案未标注'}</dd></div>
            <div><dt>适用场景</dt><dd>{(item.scenes ?? []).join('、') || '档案未标注'}</dd></div>
            <div><dt>分类</dt><dd>{item.category ?? '未分类'}</dd></div>
            <div><dt>文字处理</dt><dd>{/text|typograph|lettering|字/.test(item.prompt ?? '') ? '提示词含文字设计要求' : '档案未标注'}</dd></div>
          </div>
        </section>

        <section className="insp-sec">
          <h4>色彩方案 <small>{palette.length ? '从参考图自动提取' : '提取中…'}</small></h4>
          <div className="insp-palette">
            {palette.map(c => <button key={c} type="button" className="insp-swatch" style={{ background: c }} title={`${c}（点击复制）`} onClick={() => { navigator.clipboard.writeText(c).catch(() => {}) }}><span>{c}</span></button>)}
            {!palette.length && <span className="xc-muted" style={{ fontSize: 11 }}>参考图加载后自动提取</span>}
          </div>
        </section>

        <section className="insp-sec">
          <h4>风格解析 <small>案例档案原文</small></h4>
          <p className="insp-analysis">{item.promptPreview ?? '这个案例没有解析文字。'}</p>
          {item.prompt && <details className="insp-prompt"><summary>完整提示词</summary><pre>{item.prompt}</pre></details>}
        </section>

        <section className="insp-sec">
          <h4>选择需要继承的视觉属性</h4>
          <div className="insp-traits">
            {TRAITS.map(t => <label key={t.id} className="insp-trait" data-on={traits.has(t.id)}>
              <input type="checkbox" checked={traits.has(t.id)} onChange={() => setTraits(prev => { const n = new Set(prev); if (n.has(t.id)) n.delete(t.id); else n.add(t.id); return n })} />
              <span className="insp-check">{traits.has(t.id) && <Check size={11} />}</span>{t.label}
            </label>)}
          </div>
        </section>

        {feedback && <div className="xc-notice" style={{ margin: '0 0 8px' }}>{feedback}</div>}
        <div className="insp-detail-actions">
          <button type="button" className="xc-btn primary" onClick={apply}><Send size={13} />应用到工作台</button>
          <button type="button" className="xc-btn" onClick={copy}><Copy size={13} />复制灵感指令</button>
        </div>
        {!sessionId && <div className="xc-muted" style={{ fontSize: 11 }}>当前没有打开的会话，「应用到工作台」会改为复制。</div>}
      </div>
    </aside>
  </>
}

export const InspirationTab = memo(InspirationPanel)
