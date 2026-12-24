import { useState, useSyncExternalStore } from 'react'
import { experts, type ExpertId } from '../shared/catalog.ts'
import { createExpertWorkbench } from './workbench.ts'

export const inject = ['slots', 'layout', 'sessions', 'uiWorkspace', 'workspaces']
const panel = 'study-experts'
const styles = `
.sx-center{height:100%;overflow:auto;background:#f5f8fc;color:#17263c;padding:clamp(22px,5vw,72px);box-sizing:border-box}
.sx-center h1{font-size:26px;font-weight:650;margin:0 0 8px}
.sx-center p{font-size:14px;line-height:1.65;color:#536780;margin:0}
.sx-cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,325px),1fr));max-width:1020px;gap:18px;margin-top:28px}
.sx-card{background:white;border:1px solid #dee7f1;padding:22px;border-radius:18px;align-self:start}
.sx-card button,.sx-dock button{cursor:pointer;border:0;background:transparent;color:inherit;font:inherit}
.sx-card button:hover,.sx-dock button:hover{text-decoration:underline}
.sx-card .sx-intro{text-align:left;display:block;padding:0;width:100%}
.sx-card strong{font-size:17px;font-weight:650;display:block;margin:9px 0}
.sx-card small{font-size:12px;color:#2157ac}
.sx-foot,.sx-dock{display:flex;align-items:center;gap:9px;flex-wrap:wrap}
.sx-foot{margin-top:22px;justify-content:space-between;font-size:13px}
.sx-card .sx-go{background:#225fd2;color:white;padding:8px 20px;border-radius:10px;font-size:14px}
.sx-card .sx-example{padding:12px;background:#f3f7ff;border-radius:8px;margin-top:14px}
.sx-dock{background:#edf4ff;color:#194eaa;padding:4px 9px;border-radius:10px;white-space:nowrap;gap:1px;font-size:13px}
.sx-dock button{padding:2px 4px}
`

export function apply(c: any) {
  const listeners = new Set<() => void>()
  const subscribe = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f) } }
  const update = () => { for (const fn of listeners) fn() }
  function current() {
    const {byId} = c.sessions.list.getSnapshot()
    return Object.keys(byId).find(id => byId[id]?.retainedBy?.mainView > 0)
  }
  function input(id: string) {
    const scope = c.sessions.scope(id)
    return scope?.get('conversation')?.input.for(scope)
  }
  const wb = createExpertWorkbench({
    current, input,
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
    return () => {
      style.remove()
      if (bridge.__studyExpertSubmission === wb.submission) delete bridge.__studyExpertSubmission
    }
  }, 'study-experts: composer')
  function Center() {
    const [detail, setDetail] = useState<ExpertId>()
    const [error, setError] = useState('')
    async function summon(id: ExpertId) {
      try {
        await wb.summon(id)
      } catch (e) {
        setError(e instanceof Error ? e.message : '召唤失败，请重试')
      }
    }
    return <section className="sx-center">
      <h1>研学专家</h1>
      <p>召唤后回到研学 Agent 工作台，原对话和草稿会保留。点击发送才开始工作。</p>
      {error && <p role="alert">{error}</p>}
      <div className="sx-cards">{(Object.keys(experts) as ExpertId[]).map(id => {
        const expert = experts[id]
        const toggle = () => setDetail(detail === id ? undefined : id)
        return <article key={id} className="sx-card">
          <button className="sx-intro" type="button" onClick={toggle} aria-expanded={detail === id}>
            <small>AI 专家 · {id === 'handbook-designer' ? '课程与手册' : '资源与排期'}</small>
            <strong>{expert.name}</strong>
            <span>{id === 'handbook-designer' ? '把活动方案变成分龄任务卡和观察记录页。' : '核对场馆人数上限，安排车辆与分组轮转。'}</span>
          </button>
          {detail === id && <p className="sx-example">{expert.prompt}</p>}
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
