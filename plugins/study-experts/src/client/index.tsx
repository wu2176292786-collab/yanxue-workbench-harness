import { useState, useSyncExternalStore } from 'react'
import { catalogPath, type ExpertCard } from '../shared/catalog.ts'
import { createExpertWorkbench } from './workbench.ts'

export const inject = ['slots', 'layout', 'sessions', 'uiWorkspace', 'workspaces']
const panel = 'study-experts'
const styles = `
.sx-center{height:100%;overflow:auto;background:#f5f8fc;color:#17263c;padding:clamp(22px,5vw,72px);box-sizing:border-box}
.sx-center h1{font-size:26px;font-weight:650;margin:0 0 8px}
.sx-center p{font-size:14px;line-height:1.65;color:#536780;margin:0}
.sx-filter{margin-top:20px;display:flex;align-items:center;gap:16px;flex-wrap:wrap}
.sx-filter input{color:inherit;background:white;border:1px solid #d1deed;border-radius:12px;padding:10px 14px;font:inherit;font-size:14px;width:min(100%,340px)}
.sx-filter button{color:#2157ac;cursor:pointer;border:0;background:none}
.sx-cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,325px),1fr));max-width:1020px;gap:18px;margin-top:16px}
.sx-card{background:white;border:1px solid #dee7f1;padding:22px;border-radius:18px;display:flex;flex-direction:column}
.sx-card button,.sx-dock button{cursor:pointer;border:0;background:transparent;color:inherit;font:inherit}
.sx-card button:hover,.sx-dock button:hover{text-decoration:underline}
.sx-card .sx-intro{text-align:left;display:block;padding:0;width:100%}
.sx-card img{float:left;margin-right:14px}
.sx-card .sx-description{display:block;clear:both;line-height:1.6;padding:8px 0 12px;font-size:14px;color:#485f78}
.sx-tags{display:flex;gap:6px;flex-wrap:wrap;padding-bottom:18px}
.sx-tags span{font-size:12px;color:#416080;background:#f0f5fa;border-radius:6px;padding:4px 8px}
.sx-card strong{font-size:17px;font-weight:650;display:block;margin:9px 0}
.sx-card small{font-size:12px;color:#2157ac}
.sx-foot,.sx-dock{display:flex;align-items:center;gap:9px;flex-wrap:wrap}
.sx-foot{margin-top:auto;justify-content:space-between;font-size:13px}
.sx-card .sx-go{background:#225fd2;color:white;padding:8px 20px;border-radius:10px;font-size:14px}
.sx-card .sx-example{display:block;text-align:left;font-size:13px;line-height:1.6;color:#194eaa;padding:10px;background:#f3f7ff;border-radius:8px;margin:0 0 8px}
.sx-card .sx-example:last-of-type{margin-bottom:18px}
.sx-dock{background:#edf4ff;color:#194eaa;padding:4px 9px;border-radius:10px;white-space:nowrap;gap:1px;font-size:13px}
.sx-dock button{padding:2px 4px}
`

export function apply(c: any) {
  const listeners = new Set<() => void>()
  const subscribe = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f) } }
  const update = () => { for (const fn of listeners) fn() }
  let catalog: {cards: ExpertCard[]; status: string} = {cards:[], status:'正在加载专家…'}
  const snapshot = () => catalog
  let pending = false
  let disposed = false
  async function refresh() {
    if (pending || disposed) return
    pending = true
    try {
      const response = await fetch(catalogPath, {credentials:'same-origin', cache:'no-cache', signal:AbortSignal.timeout(8000)})
      if (!response.ok) throw new Error()
      const cards: ExpertCard[] = await response.json()
      if (!Array.isArray(cards)) throw new Error()
      if (disposed) return
      if (!catalog.status && JSON.stringify(cards) === JSON.stringify(catalog.cards)) return
      catalog = {cards, status:cards.length ? '' : '暂无可用专家'}
    } catch {
      if (disposed) return
      catalog = {cards:catalog.cards, status:'专家目录更新失败，请稍后刷新'}
    } finally {
      pending = false
    }
    update()
  }
  function current() {
    const {byId} = c.sessions.list.getSnapshot()
    return Object.keys(byId).find(id => byId[id]?.retainedBy?.mainView > 0)
  }
  function input(id: string) {
    const scope = c.sessions.scope(id)
    return scope?.get('conversation')?.input.for(scope)
  }
  const wb = createExpertWorkbench({
    current, input, cards: () => catalog.cards,
    get storage() { return window.sessionStorage },
    showChat() { c.layout.selectPanel(null); update() },
    async openBlank(prepare) {
      const { items } = c.workspaces.list.getSnapshot()
      if (items.length !== 1) throw new Error('请先在研学 Agent 工作台选择工作区')
      await c.uiWorkspace.openWorkspace(items[0].workspaceId, prepare)
      update()
    },
  })
  c.effect(() => {
    const style = document.createElement('style')
    style.textContent = styles
    document.head.appendChild(style)
    const bridge = window as Window & { __studyExpertSubmission?: typeof wb.submission }
    bridge.__studyExpertSubmission = wb.submission
    void refresh()
    const timer = window.setInterval(() => {
      if (!document.hidden) void refresh()
    }, 5000)
    window.addEventListener('focus', refresh)
    return () => {
      disposed = true
      window.clearInterval(timer)
      window.removeEventListener('focus', refresh)
      style.remove()
      if (bridge.__studyExpertSubmission === wb.submission) delete bridge.__studyExpertSubmission
    }
  }, 'study-experts: composer')
  function Center() {
    const {cards, status} = useSyncExternalStore(subscribe, snapshot, snapshot)
    const [query, setQuery] = useState('')
    const [detail, setDetail] = useState<string>()
    const visible = cards.filter(card =>
      [card.name, card.category, card.profession, card.description, ...card.tags].some(text =>
        text.toLowerCase().includes(query.trim().toLowerCase())))
    const [error, setError] = useState('')
    async function summon(id: string, example = 0) {
      try {
        await wb.summon(id, example)
      } catch (e) {
        setError(e instanceof Error ? e.message : '召唤失败，请重试')
      }
    }
    return <section className="sx-center">
      <h1>研学专家</h1>
      <p>召唤后回到研学 Agent 工作台，原对话和草稿会保留。点击发送才开始工作。</p>
      <div className="sx-filter">
        <input type="search" placeholder="搜索专家或任务，例如分组轮转" aria-label="搜索专家或任务"
          value={query} onChange={e => setQuery(e.target.value)} />
        <button type="button" onClick={() => void refresh()}>刷新目录</button>
      </div>
      {status && <p role="status">{status}</p>}
      {error && <p role="alert">{error}</p>}
      {!visible.length && !status && <p>没有匹配的专家，试试其他关键词。</p>}
      <div className="sx-cards">{visible.map(expert => {
        const {id} = expert
        const toggle = () => setDetail(detail === id ? undefined : id)
        return <article key={id} className="sx-card">
          <button className="sx-intro" type="button" onClick={toggle} aria-expanded={detail === id}>
            <img src={expert.avatar} alt="" width="52" height="52" />
            <small>AI 专家 · {expert.category}</small>
            <strong>{expert.name}</strong>
            <span className="sx-description">{expert.description}</span>
          </button>
          <div className="sx-tags">{expert.tags.map(tag => <span key={tag}>{tag}</span>)}</div>
          {detail === id && <>
            <p>{expert.profession} · 选择示例召唤，保留已有草稿</p>
            {expert.quickPrompts.map((prompt, index) =>
              <button type="button" className="sx-example" key={prompt} onClick={() => summon(id, index)}>{prompt}</button>)}
          </>}
          <div className="sx-foot"><button onClick={toggle}>{detail === id ? '收起示例' : '查看示例'}</button>
            <button type="button" className="sx-go" aria-label={'召唤' + expert.name} onClick={() => summon(id)}>召唤</button>
          </div>
        </article>
      })}</div>
    </section>
  }
  function Dock({sessionId}: {sessionId: string}) {
    const selected = useSyncExternalStore(subscribe, () => wb.selected(sessionId), () => undefined)
    return <div className="sx-dock">
      <button type="button" onClick={() => c.layout.selectPanel(panel)}>{selected?.name ?? '＋ 选择专家'}</button>
      {selected && <button type="button" aria-label="移除专家" onClick={() => { wb.remove(sessionId); update() }}>×</button>}
    </div>
  }
  c.slots.inject('main', () => c.slots.register({name:'main', key:panel}, Center))
  c.slots.inject('conversation.input.left', () => c.slots.register({
    name:'conversation.input.left', id:'study-expert-picker', order:1,
  }, Dock))
}
