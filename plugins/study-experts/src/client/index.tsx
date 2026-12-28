import { InkPicker,pickerCSS } from './InkPicker.tsx'
import { ExampleDialog, exampleCss } from './ExampleDialog.tsx'
import {ExpertLink,instruction} from './TaskCard.tsx'
import {createFlight,roles,expertKeys} from './flight.js'
import {FILM_STYLE} from './filmStyle.ts'
import {portrait} from './portraits.ts'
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

const tasks:Record<string,string[]>={
 'planning-designer':['定路线','把学校要求、人数和预算发给我。我会比较路线，排出一天的行程，列清还要跟校方确认的事。','路线 预算 选址 行程 方案'],
 'course-designer':['编课程','告诉我学生的年级和参观点。我会设计现场任务，写清学生怎么做、老师怎么评价。','教案 活动 实验 教学'],
 'handbook-designer':['写手册','给我课程安排，我会把每一站写成学生任务页，配上记录栏、教师讲解词和带队提示。','学生手册 教师手册 记录表 教师版 学生版'],
 'resource-coordinator':['排车分组','把人数、场地容量和开放时间给我。我会排车辆、用餐和分组轮转，找出赶不上的转场。','大巴 分组 场馆 调度 交通 餐饮'],
 'cost-estimator':['算费用','给我人数和已有单价，我会分项算出总成本和每名学生的费用，标出待询价项，拟一份校方报价。','多少钱 预算 算账 收费 人均'],
 'safety-reviewer':['查风险','发来行程和应急预案，我会逐站找风险，列出缺少的材料和出发前要整改的事项。','安全 检查 应急 风险'],
 'material-designer':['做物料','告诉我活动主题和使用场景。我会列出海报、胸牌、队旗的尺寸和数量，和你定好画风再逐件设计。','做海报 画图 印刷 海报 胸牌 队旗 排版 横幅']
}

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
  const useInk=typeof window!=='undefined' && !!window.location && new URLSearchParams(window.location.search).get('ink')!=='0'
  const invoked = new Map<string,string>()
  const requested = new Map<string,{role:string;sequence:number}>()
  let sequence=0
  let movie:ReturnType<typeof createFlight>|undefined
  let pendingFlight:number|undefined
  const cancel=()=>{if(pendingFlight!==undefined)window.clearTimeout(pendingFlight);movie?.destroy();movie=undefined}
  const film=()=>movie??(movie=createFlight(portrait))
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
    style.textContent = styles+(useInk?FILM_STYLE+exampleCss+pickerCSS:'')
    const stageChange=(e:Event)=>{
      const {stage,projectId,rev,preview}=(e as CustomEvent).detail??{}
      if(!Number.isInteger(stage)||stage<0||stage>5||!projectId)return
      const session=current()
      if(document.querySelector('.sp-root')?.getAttribute('data-ink-project')!==projectId)return
      cancel()
      if(preview){ film().preview(stage,{rev});return }
      const target=expertKeys[roles[stage+1]!]
      if(!session || (target&&!wb.handoff(session,target)))return
      if(target)invoked.set(session,target)
      update()
      pendingFlight=window.setTimeout(()=>{
        if(current()===session&&document.querySelector('.sp-root')?.getAttribute('data-ink-project')===projectId&&!document.hidden)film().send(stage,{rev})
      },matchMedia('(prefers-reduced-motion: reduce)').matches?0:950)
    }
    const teamFilm=(e:Event)=>{
      const {id,from,to}=(e as CustomEvent).detail??{}
      const a=expertKeys.indexOf(from),b=expertKeys.indexOf(to)
      if(!id||current()!==id||a<0||b<0||a===b)return
      cancel()
      film().send(Math.max(0,roles.indexOf(a)),{},{from:a,to:b})
    }
    if(useInk){
      window.addEventListener('study:team-film',teamFilm)
      window.addEventListener('study:stage-confirmed',stageChange)
      window.addEventListener('study:workspace-changed',cancel)
    }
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
      cancel()
      window.removeEventListener('study:team-film',teamFilm)
      window.removeEventListener('study:stage-confirmed',stageChange)
      window.removeEventListener('study:workspace-changed',cancel)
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
    const ink = typeof window !== 'undefined' && window.location && new URLSearchParams(window.location.search).get('ink')!=='0'
    const visible = cards.filter(card =>
      [card.name, card.category, card.profession, card.description, ...card.tags,...(ink && tasks[card.id]||[])].some(text =>
        text.toLowerCase().includes(query.trim().toLowerCase())))
    const [error, setError] = useState('')
    async function summon(id: string, example?:number) {
      try {
        const session=current()
        const prev=session&&wb.selected(session)
        const from=prev && typeof prev==='object' && 'id' in prev?expertKeys.indexOf(String(prev.id)):-1
        const boardOnly=useInk&&example===undefined&&!!instruction(id)
        await wb.summon(id,example,undefined,boardOnly)
        const active=current()
        if(active&&useInk){
          invoked.set(active,id)
          if(boardOnly)requested.set(active,{role:id,sequence:++sequence})
          else requested.delete(active)
          update()
        }
        const to=expertKeys.indexOf(id)
        if(useInk&&session===current()&&from>=0&&to>=0&&from!==to){
          cancel()
          film().send(Math.max(0,roles.indexOf(from)),{},{from,to})
        }
      } catch (e) {
        setError(e instanceof Error ? e.message : '召唤失败，请重试')
      }
    }
    if(ink) return <section className="guild31" aria-label="研学专家">

  <div className="gframe">
   <div className="ghead"><h1>群英谱</h1>
    <label><svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.65"><circle cx="10" cy="10" r="7"/><path d="M15 15L22 22"/></svg><input type="search" placeholder="搜索专家或任务，如排车、做海报" aria-label="搜索专家或任务" value={query} onChange={e=>setQuery(e.target.value)}/></label>
    <button onClick={refresh} aria-label="刷新目录" title="刷新目录"><svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.7"><path d="M20 11a8 8 0 1 0-1.4 6M20 4v7h-7"/></svg></button>
   </div>
   {status&&<p role="status">{status}</p>}{error&&<p role="alert">{error}</p>}
   {!status&&!visible.length&&<div role="status">没找到相关专家。<button onClick={()=>setQuery('')}>查看全部</button></div>}
   <div className="ggrid">{visible.map(c=>{
    const [verb,desc]=tasks[c.id]||[c.category,c.description]
    const open=detail===c.id, toggle=()=>setDetail(open?undefined:c.id)
    return <article key={c.id} className={'gcard '+(c.id==='planning-designer'?'lead':'')} data-id={c.id}>
     <button className="gtop" aria-haspopup="dialog" aria-expanded={open} onClick={toggle}>
      <img src={portrait(c.id,c.avatar)} alt=""/>
      <span><small>{verb}</small><strong>{c.name}</strong></span>
     </button>
     <p>{desc}</p>
     <div className="gtags">{c.tags.map(t=><span key={t}>{t}</span>)}</div>
     <div className="gfoot"><button aria-haspopup="dialog" aria-expanded={open} onClick={toggle}>{open?'收起示例':'查看示例'} <i/></button>
     <button className="gcta sx-go" aria-label={'开始任务 · '+c.name} onClick={()=>summon(c.id)}>开始任务 <span aria-hidden="true">↗</span></button></div>
     {open&&<ExampleDialog card={c} dismiss={()=>setDetail(undefined)} pick={i=>void summon(c.id,i)}/>}
    </article>
   })}</div>
  </div>
 </section>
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
            <img src={portrait(id,expert.avatar)} alt="" width="52" height="52" />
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
  function Dock(props:{sessionId?:string;session?:{sessionId?:string}}) {
    const sessionId=props.sessionId??props.session?.sessionId??current()??''
    const selected = useSyncExternalStore(subscribe, () => wb.selected(sessionId), () => undefined)
    const {cards,status}=useSyncExternalStore(subscribe,snapshot,snapshot)
    const card=selected&&'id' in selected?cards.find(card=>card.id===selected.id):undefined
    function choose(key:string){
      if(!sessionId||current()!==sessionId)throw Error('当前会话已切换，请重新选择')
      const from=card?expertKeys.indexOf(card.id):-1,to=expertKeys.indexOf(key)
      // Explicit selection stays in this composer and never sends or opens the task board.
      wb.summon(key,0,undefined,true)
      requested.delete(sessionId)
      invoked.set(sessionId,key)
      update()
      if(from>=0&&to>=0&&from!==to){
        cancel()
        film().send(Math.max(0,roles.indexOf(from)),{},{from,to})
      }
    }
    function action(key:string){
      if(key==='dispatch'&&sessionId&&current()===sessionId){
        if(window.dispatchEvent(new CustomEvent('study:dispatch',{cancelable:true,detail:sessionId})))throw Error('当前会话尚未就绪')
        return
      }
      const owner=wb.selected(sessionId)
      if(!card||current()!==sessionId||!owner||!('id' in owner)||owner.id!==card.id)throw Error('请重新选择当前会话的专家')
      if(key==='fill'){
        const state=input(sessionId)?.state.getSnapshot()
        if(!state||state.draft.trim()||state.attachmentIds?.length||(state.phase&&state.phase!=='plain'))throw Error('输入框已有内容，请先处理草稿。')
        void wb.summon(card.id,0,instruction(card.id))
      }else if(key==='results'){
        const unhandled=window.dispatchEvent(new CustomEvent('study:open-expert-result',{cancelable:true,detail:{id:sessionId,role:card.id}}))
        if(unhandled)throw Error('项目服务未就绪，请稍后再试。')
      }else{
        window.dispatchEvent(new CustomEvent('study:task-pane',{detail:{sessionId,view:key}}))
      }
    }
    return <div className="sx-dock">
      {useInk&&sessionId?<InkPicker key={sessionId} card={card} cards={cards} status={status} choose={choose} action={action} catalog={()=>c.layout.selectPanel(panel)}/>:
        <button type="button" onClick={()=>c.layout.selectPanel(panel)} title={selected?.name??'选择专家'}><span>{selected?.name??'＋ 选择专家'}</span></button>}
      {selected && <button type="button" aria-label="移除专家" onClick={() => { wb.remove(sessionId); invoked.delete(sessionId); requested.delete(sessionId); update() }}>×</button>}
    </div>
  }
  function Mission(props:{sessionId?:string;session?:{sessionId?:string};input?:{draft?:string}}){
    const id=props.sessionId??props.session?.sessionId??current()??''
    const selected=useSyncExternalStore(subscribe,()=>wb.selected(id),()=>undefined)
    const request=useSyncExternalStore(subscribe,()=>requested.get(id),()=>undefined)
    const invokedId=useSyncExternalStore(subscribe,()=>invoked.get(id),()=>undefined)
    if(!id||!selected||!('id' in selected))return null
    const card=catalog.cards.find(c=>c.id===selected.id)
    if(!card)return null
    const active=()=>{const owner=wb.selected(id);return current()===id&&!!owner&&'id' in owner&&owner.id===selected.id}
    return <ExpertLink key={id+':'+selected.id} id={id} card={card} attach={invokedId===selected.id}
      sequence={request?.sequence}
      autoOpen={consume=>{
        if(!request||request.role!==selected.id||requested.get(id)!==request)return false
        if(consume)requested.delete(id)
        return true
      }}
      active={active}/>
  }
  if(useInk)c.slots.inject('conversation.input.dock',()=>c.slots.register({
    name:'conversation.input.dock',id:'study-expert-mission',order:5,
  },Mission))
  c.slots.inject('main', () => c.slots.register({name:'main', key:panel}, Center))
  c.slots.inject('conversation.input.left', () => c.slots.register({
    name:'conversation.input.left', id:'study-expert-picker', order:1,
  }, Dock))
}
