/** Project-scoped PPT wizard shared by the planning button, chat and manual entry. */
import type { Context } from '@deepseek-ai/cordis'
import { useEffect, useRef, useState } from 'react'
import { type Entry, type Page, heading, hasPhoto, pending, photoPlan, requestedCount, validCount } from '../entry.ts'

export const DECK_PANEL_ID = 'study-deck'
export const inject = ['slots', 'layout']
export function workspaceUrl(): string {
  return ['127.0.0.1', 'localhost'].includes(location.hostname) ? 'http://127.0.0.1:4199/' : '/__yx/photo-deck/'
}
type Project = { projectId: string; name: string }
type Intent = { projectId?: string; prompt?: string; photos?: boolean }
type Deck = { pages: Page[]; pageCount: number; revision: string }
const message = (e: unknown) => e instanceof Error ? e.message : '请稍后再试'
async function request(path: string, body?: unknown, timeout = 10000) {
  const r = await fetch(path, { credentials: 'same-origin', signal: AbortSignal.timeout(timeout),
    ...(body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}) })
  const data = await r.json().catch(() => null)
  if (!r.ok || !data || data.error) {
    const info = data?.message || data?.error?.message || data?.error
    throw new Error(`${typeof info === 'string' ? info : '工作台请求失败'}（${r.status}）`)
  }
  return data
}
async function current(): Promise<Project> {
  const ws = await request('/study/api/workspace')
  return { projectId: ws.projectId || '', name: ws.facts?.name || ws.projectName || ws.name || ws.projectId || '草稿空间' }
}
const apiUrl = (id: string, path: string) => workspaceUrl() + path + (id ? '?project=' + encodeURIComponent(id) : '')
async function readDeck(id: string): Promise<Deck> {
  const deck = await request(apiUrl(id, 'api/state'))
  if (!deck.revision || !Array.isArray(deck.pages)) throw new Error('PPT 服务尚未更新，请刷新后重试。')
  return deck
}

const css = `
.yxd{position:relative;width:100%;height:100%;display:flex;flex-direction:column;color:#1a3152;background:#f5f8fd;font:14px/1.55 "PingFang SC",system-ui,sans-serif}
.yxd *{box-sizing:border-box}.yxd .bar{display:flex;align-items:center;gap:10px;padding:7px 16px;background:#f6f9ff;border-bottom:1px solid #dae4f3;flex-wrap:wrap}
.yxd .bar span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.yxd button{font:inherit;cursor:pointer;color:#244778;background:white;border:1px solid #cad8eb;border-radius:8px;padding:6px 13px;line-height:1.5;white-space:nowrap}
.yxd button:hover{border-color:#4169d7}.yxd button:disabled{opacity:.55;cursor:default}.yxd button.main{background:#345bd4;color:#fff;border-color:#345bd4;font-weight:600}
.yxd .shade{position:absolute;z-index:30;inset:0;background:rgba(16,34,64,.4);display:grid;place-items:center;padding:16px}
.yxd .dialog{width:min(510px,100%);max-height:100%;overflow:auto;border-radius:17px;padding:24px;background:#fff;box-shadow:0 18px 64px #091c4333}
.yxd .step{font-size:12px;color:#345bd4;font-weight:600}.yxd h2{font-size:21px;color:#152c52;margin:4px 0 8px;font-weight:650}
.yxd p{margin:7px 0 12px;color:#50627c;overflow-wrap:anywhere}.yxd .warn{font-size:13px;color:#8a4d0d;background:#fff6e5;padding:10px;border-radius:8px}
.yxd .buttons,.yxd .choices{display:flex;gap:8px;flex-wrap:wrap;align-items:center}.yxd .buttons{justify-content:flex-end;margin-top:18px}
.yxd .choices{margin:13px 0}.yxd .choices [aria-pressed=true]{border-color:#345bd4;color:#284fc9;background:#edf3ff;font-weight:650}
.yxd input,.yxd textarea{font:inherit;color:inherit;background:#fff;border:1px solid #c9d8ec;border-radius:8px;padding:7px;accent-color:#345bd4}
.yxd input[type=number]{width:103px}.yxd textarea{resize:vertical;width:100%;margin-top:6px;font-size:14px}
.yxd .items{border-block:1px solid #dfe7f2;overflow:auto;max-height:32vh;margin-top:10px}
.yxd .items label{display:flex;align-items:center;gap:9px;padding:8px 2px;cursor:pointer}
.yxd .items label+label{border-top:1px solid #eef2f8}.yxd .items small{color:#53678a;white-space:nowrap;margin-left:auto}
.yxd [role=alert]{color:#b63c26}.yxd progress{accent-color:#345bd4;width:100%}.yxd iframe{display:block;flex:1;width:100%;min-height:0;border:0}
`

function Wizard({ project, intent, close, refresh }: { project: Project; intent: Intent; close: () => void; refresh: () => void }) {
  const id = project.projectId
  const [count, setCount] = useState(String(requestedCount(intent.prompt ?? '') ?? 12))
  const [focus, setFocus] = useState(intent.prompt ?? '')
  const [deck, setDeck] = useState<Deck>()
  const [error, setError] = useState('')
  const [stage, setStage] = useState<'choose' | 'writing' | 'plan' | 'drawing' | 'done'>(intent.photos ? 'plan' : 'choose')
  const [chosen, setChosen] = useState<number[]>([])
  const [progress, setProgress] = useState('')
  const [confirmed, setConfirmed] = useState(false)
  const [halt, setHalt] = useState(false)
  const busy = useRef(false)
  const stopped = useRef(false)
  const alive = useRef(true)
  function showPlan(d: Deck) {
    setDeck(d)
    setChosen(photoPlan(d.pages).filter(x => x.available && x.recommended).map(x => x.index))
    setStage('plan')
  }
  useEffect(() => {
    let stop = false
    alive.current = true
    void readDeck(id).then(d => {
      if (!stop) intent.photos ? showPlan(d) : setDeck(d)
    }).catch(e => { if (!stop) setError(message(e)) })
    return () => { alive.current = false; stop = true; stopped.current = true }
  }, [id])
  const existing = deck?.pages.some(p => !pending(p) || hasPhoto(p))
  const checkProject = async () => {
    if (id !== (await current()).projectId) throw new Error('当前项目已切换，请关闭窗口后重新确认项目。')
  }
  const write = async () => {
    if (!deck || !validCount(Number(count)) || busy.current || (existing && !confirmed)) return
    busy.current = true
    setStage('writing')
    setError('')
    try {
      await checkProject()
      if (!alive.current) return
      const result = await request('/study-photo-deck/enter', {
        projectId: id, pages: Number(count), focus, revision: deck.revision,
      }, 130000)
      if (!alive.current) return
      refresh()
      const next = await readDeck(id)
      if (!alive.current) return
      if (result.revision !== next.revision || next.pages.length !== Number(count)) throw new Error('工作台内容发生变化，请重新核对后再配图。')
      showPlan(next)
    } catch (e) {
      if (alive.current) { setError(message(e) + ' 请检查当前稿件后再决定是否重试。'); setStage('choose'); setConfirmed(false) }
    } finally { busy.current = false }
  }
  const plan = deck ? photoPlan(deck.pages) : []
  const draw = async () => {
    const jobs = plan.filter(j => j.available && chosen.includes(j.index))
    if (!deck || !jobs.length || busy.current) return
    busy.current = true
    stopped.current = false
    setError('')
    setStage('drawing')
    let revision = deck.revision
    let finished = 0
    try {
      for (const job of jobs) {
        if (stopped.current) break
        setProgress(`正在核对第 ${job.index + 1} 页`)
        await checkProject()
        if (stopped.current) break
        setProgress(`正在生成第 ${job.index + 1} 页 · ${job.label}（${finished + 1}/${jobs.length}）`)
        const r = await request(apiUrl(id, 'api/photos/generate'), {
          scene: job.scene, orientation: job.orientation, targetPage: job.index, expectedRevision: revision,
        }, 145000)
        if (!r.key || !r.revision || r.page !== job.index) throw new Error('未确认图片已贴到目标页，请先查看图库。')
        revision = r.revision
        finished++
        if (alive.current) refresh()
      }
    } catch (e) {
      if (alive.current) setError(`${message(e)} 已停止后续请求，未自动重试。请先核对图库及扣费。`)
    } finally {
      busy.current = false
      if (alive.current) {
        setProgress(`已完成 ${finished} / ${jobs.length} 张${finished < jobs.length ? '，其余未完成' : ''}。`)
        setStage('done')
      }
    }
  }
  const waiting = stage === 'writing' || stage === 'drawing'
  return <div className="shade"><div className="dialog" role="dialog" aria-modal="true" aria-label="设计 PPT">
    <div className="step">{stage === 'choose' || stage === 'writing' ? '1 / 2　页数与内容' : '2 / 2　逐页配图'}</div>
    {stage === 'choose' && <>
      <h2>这份 PPT 需要几页？</h2>
      <p>{project.name} · 含封面和封底</p>
      <div className="choices">{[12,20,30].map(n => <button key={n} aria-pressed={Number(count) === n} onClick={() => setCount(String(n))}>{n} 页</button>)}
        <label>自定义 <input aria-label="自定义页数" type="number" min={6} max={40} value={count} placeholder="6–40" onChange={e => setCount(e.target.value)} /></label></div>
      {!validCount(Number(count)) && <p role="alert">请填写 6 至 40 之间的整数。</p>}
      <label>设计要求<textarea rows={3} maxLength={800} value={focus} onChange={e => setFocus(e.target.value)} placeholder="可补充听众、活动安排和照片风格" /></label>
      <p>根据项目策划资料生成文案。下一步再选配图页，确认前不会调用生图。</p>
      {existing && <div className="warn"><label><input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)}/> 同意替换现有 {deck?.pageCount} 页文案、排版及配图位置。旧照片保留在图库。</label></div>}
    </>}
    {stage === 'plan' && deck && <>
      <h2>哪些页需要 AI 配图？</h2>
      <p>{heading(deck.pages[0]!)} · 共 {deck.pageCount} 页。已配图和待生成页会跳过。</p>
      <div className="choices"><button onClick={() => setChosen(plan.filter(j => j.available).map(j => j.index))}>全选可配图页</button><button onClick={() => setChosen([])}>清空选择</button></div>
      <div className="items">{plan.map(j => <label key={j.index} title={j.available ? j.scene : ''}>
        <input type="checkbox" disabled={!j.available} checked={chosen.includes(j.index)} onChange={e => setChosen(e.target.checked ? [...chosen, j.index] : chosen.filter(i => i !== j.index))}/>
        {j.index + 1}. {j.label}<small>{j.available ? j.recommended ? '建议配图' : '' : hasPhoto(deck.pages[j.index]!) ? '已有图片' : '待补文案'}</small>
      </label>)}</div>
      <p className="warn">已选 {chosen.length} 页，每页 1 张。AI 生成按张计费，实际费用以平台结算为准。可跳过配图。</p>
    </>}
    {waiting && <><h2>{stage === 'writing' ? `正在生成 ${count} 页文案` : '正在逐页配图'}</h2><progress/><p role="status">{progress || '正在读取项目资料并编排内容，请勿重复提交。'}</p></>}
    {stage === 'done' && <><h2>配图进度</h2><p>{progress}</p></>}
    {!deck && !error && <p>读取项目内容中…</p>}
    {error && <p role="alert">{error}</p>}
    <div className="buttons">
      {!waiting && <button onClick={close}>{stage === 'choose' ? '继续编辑原稿' : stage === 'plan' ? '跳过配图' : '回到工作台'}</button>}
      {stage === 'choose' && <button className="main" disabled={!deck || !validCount(Number(count)) || (existing && !confirmed)} onClick={() => void write()}>生成 {count} 页文案</button>}
      {stage === 'plan' && deck && <button className="main" disabled={!chosen.length} onClick={() => void draw()}>确认付费生成 {chosen.length} 张</button>}
      {stage === 'drawing' && <button disabled={halt} onClick={() => { stopped.current = true; setHalt(true) }}>{halt ? '已停止排队，等待当前图片' : '停止后续生图'}</button>}
    </div>
  </div></div>
}

let queued: Intent | undefined
const listeners = new Set<(intent: Intent) => void>()
function DeckPage() {
  const ink=typeof window!=='undefined'&&!!window.location&&new URLSearchParams(window.location.search).get('ink')!=='0'
  const [editing,edit]=useState(false)
  const [project, setProject] = useState<Project>()
  const [intent, setIntent] = useState<Intent>()
  const [error, setError] = useState('')
  const [reload, setReload] = useState(0)
  const [attempt, retry] = useState(0)
  useEffect(() => {
    const accept = (i: Intent) => { queued = undefined; setIntent(i) }
    listeners.add(accept)
    if (queued) accept(queued)
    return () => { listeners.delete(accept) }
  }, [])
  useEffect(() => {
    let stop = false
    let loading = false
    async function load() {
      if (loading) return
      loading = true
      try {
        const p = await current()
        if (stop) return
        setError('')
        setProject(p)
        if (p.projectId !== project?.projectId && project) setIntent(undefined)
      } catch (e) { if (!stop) setError(message(e)) } finally { loading = false }
    }
    void load()
    const timer = setInterval(() => void load(), 5000)
    return () => { stop = true; clearInterval(timer) }
  }, [project?.projectId, attempt])
  if (!project) return <div className="yxd"><style>{css}</style>{error ? <button onClick={() => retry(n => n + 1)}>{error} · 重新读取</button> : '正在载入 PPT 工作台…'}</div>
  const id = project.projectId
  const mismatch = intent?.projectId && intent.projectId !== id
  return <div className="yxd"><style>{css}</style>
    {ink&&!editing&&<section className="inkDeck"><h1>研学汇报</h1><button type="button" onClick={()=>edit(true)}>开始设计 →</button></section>}
    <div className="bar">{ink&&editing&&<button type="button" onClick={()=>edit(false)}>返回入口</button>}<span>{error || (mismatch ? '项目已切换，请核对后重新设计' : id ? project.name : '当前是草稿空间，请先在研学项目中选择项目，或点击“内容”手动生成。')}</span>
      {id && <><button onClick={() => setIntent({ projectId: id, photos: true })}>批量配图</button><button className="main" onClick={() => setIntent({ projectId: id })}>设计 PPT</button></>}
    </div>
    <iframe title="实景 PPT 工作区" src={apiUrl(id, '')} key={id + ':' + reload} allow="clipboard-write"/>
    {id && intent && !mismatch && <Wizard key={id} project={project} intent={intent} close={() => setIntent(undefined)} refresh={() => setReload(k => k + 1)} />}
  </div>
}

export function apply(ctx: Context) {
  const c = ctx as any
  const start = Date.now()
  const opened = new Map<string, number>()
  function open(intent: Intent) {
    queued = intent
    for (const listener of listeners) listener(intent)
    c.layout.selectPanel(DECK_PANEL_ID)
  }
  function ChatEntry({ useProjection, sessionId }: any) {
    const entry = useProjection('studyDeckEntry') as Entry | undefined
    useEffect(() => {
      if (!entry?.prompt || entry.sessionId !== sessionId || entry.time < start - 2000 ||
        Date.now() - entry.time > 60000 || (opened.get(sessionId) ?? -1) >= entry.seq) return
      opened.set(sessionId, entry.seq)
      open({ prompt: entry.prompt, projectId: entry.prompt.match(/\bp_[A-Za-z0-9]{1,40}\b/)?.[0] })
    }, [entry, sessionId])
    return null
  }
  ctx.effect(() => {
    const onEnter = (event: Event) => {
      const id = (event as CustomEvent).detail?.projectId
      if (typeof id === 'string' && /^p_[a-z0-9]{1,40}$/i.test(id)) open({ projectId: id })
    }
    window.addEventListener('study:enter-deck', onEnter)
    return () => window.removeEventListener('study:enter-deck', onEnter)
  }, 'study-deck: planning entry')
  c.slots.inject('conversation.composer.dock', () => c.slots.register({
    name: 'conversation.composer.dock', id: 'study-deck-entry', order: 3,
  }, ChatEntry))
  c.slots.inject('main', () => c.slots.register({ name: 'main', key: DECK_PANEL_ID }, DeckPage))
}
