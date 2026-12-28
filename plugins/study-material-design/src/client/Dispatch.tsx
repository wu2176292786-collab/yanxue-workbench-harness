import {useEffect,useMemo,useRef,useState,useSyncExternalStore} from 'react'
import {createPortal} from 'react-dom'
import {ArrowLeft,ArrowUp,ArrowRight,ArrowDown,ChevronDown,ChevronRight,Check,CheckCircle2,History,Plus,Pause,Feather,LoaderCircle,Copy,PenLine,Download,ScrollText,CalendarDays,Users,Coins,BookOpen,Palette,ShieldCheck,MessageCircle,PanelsTopLeft,CloudRain,Info} from 'lucide-react'
import {team,describe,type Entry} from '../team.ts'
import {recommend,batches,digest,scenarioReview} from '../dispatch.ts'
import {dispatchApi,type DispatchApi} from './dispatch-api.ts'
import {portrait} from './PlanReview.tsx'
import {dispatchCSS} from './dispatch-style.ts'
import {fields,rows,missions} from './mission.ts'
import {riverBird} from './ink.ts'
import {openDesk} from './desk/entry.ts'
import {InkBrand} from './InkDialogue.tsx'

type Source={state:{getSnapshot:()=>{draft:string};subscribe?:(notify:()=>void)=>()=>void}}
type Data=Awaited<ReturnType<DispatchApi['load']>>
type Plan={goal:string,ids:number[],step?:boolean,gate?:boolean}
const icons=[ScrollText,CalendarDays,Users,Coins,BookOpen,Palette,ShieldCheck]
const titles=['研学方案','课程行程表','分组与调度表','预算核对单','学生研学手册','物料设计单','安全与雨天预案']
const tags=['方案','课程','计调','报价','手册','物料','安全']
const names=(ids:number[])=>ids.map(i=>team[i].name).join('、')
const role=(e:Entry)=>team.findIndex(t=>t.role===e.role)
const content=(e:Entry)=>e.correction||[e.result?.reply,...rows(e).map(([k,t])=>fields[k]+'　'+t)].join('\n\n')
const promptOf=(e:Entry)=>e.question.split('\n'+team[role(e)].job)[0]
const message=(err:unknown)=>err instanceof Error?err.message:'连接异常，请核对记录'
function download(title:string,text:string){
 const a=document.createElement('a'),url=URL.createObjectURL(new Blob(['\uFEFF'+text],{type:'text/plain;charset=utf-8'}))
 a.href=url;a.download=title+'.txt';a.click();setTimeout(()=>URL.revokeObjectURL(url),2000)
}

export function DispatchDock({id,source,adapter,face=portrait}:{id:string,source?:Source,adapter?:DispatchApi,face?:(i:number)=>string}){
 const text=useSyncExternalStore(f=>source?.state.subscribe?.(f)??(()=>{}),()=>source?.state.getSnapshot().draft??'')
 const [opened,show]=useState(false)
 const ref=useRef<HTMLButtonElement>(null)
 useEffect(()=>{
   const open=(e:Event)=>{if((e as CustomEvent).detail===id){e.preventDefault();show(true)}}
   const clear=()=>show(false)
   window.addEventListener('study:dispatch',open)
   window.addEventListener('study:workspace-changed',clear)
   return ()=>{window.removeEventListener('study:dispatch',open);window.removeEventListener('study:workspace-changed',clear)}
 },[id])
 if(!id)return null
 return <>
  <style>{dispatchCSS}</style>
  <div className="yd-hint"><button type="button" ref={ref} onClick={()=>show(true)}>{recommend(text).length?'智能调度 · 核对分工':'专家共创'}</button></div>
  {opened&&createPortal(<River key={id} id={id} text={text} face={face} adapter={adapter} close={()=>{show(false);ref.current?.focus()}}/>,document.body)}
 </>
}

function Reply({entry,fresh}:{entry:Entry,fresh:boolean}){
 const text=entry.result?.reply||entry.reason||'等待回读'
 const letters=useMemo(()=>typeof Intl.Segmenter==='function'?Array.from(new Intl.Segmenter('zh').segment(text),v=>v.segment):Array.from(text),[text])
 const [n,set]=useState(fresh?0:letters.length)
 useEffect(()=>{
   if(!fresh||matchMedia('(prefers-reduced-motion: reduce)').matches){set(letters.length);return}
   const start=performance.now(),duration=Math.min(3200,letters.length*29)
   let raf=0
   function draw(now:number){
    const next=Math.ceil(letters.length*(now-start)/duration)
    set(next)
    if(next<letters.length)raf=requestAnimationFrame(draw)
   }
   raf=requestAnimationFrame(draw)
   return ()=>cancelAnimationFrame(raf)
 },[text,fresh,letters.length])
 const live=n<letters.length
 return <section data-chat-flow-kind="assistant-step"><div data-streaming={live||undefined}><div><div className="river_markdown">{letters.slice(0,n).join('')}{live&&<i className="nib"/>}</div></div></div></section>
}

function River({id,text,face,adapter,close}:{id:string,text:string,face:(i:number)=>string,adapter?:DispatchApi,close:()=>void}){
 const alive=useRef(true),lock=useRef(false),stop=useRef(false),pin=useRef(true)
 const [api]=useState(()=>adapter??dispatchApi(id,()=>alive.current))
 const [data,load]=useState<Data>()
 const [thread,threadTo]=useState(()=>crypto.randomUUID() as string)
 const [menu,show]=useState(''),[pane,setPane]=useState('chat'),[draft,type]=useState(text),[manual,assign]=useState<number|null>(null)
 const [plan,propose]=useState<Plan>(),[queue,keep]=useState<Plan>(),[busy,start]=useState<number[]>([])
 const [paused,pause]=useState(false),[error,warn]=useState(''),[checked,ack]=useState(''),[saving,save]=useState(false)
 const [focus,select]=useState<number|null>(null),[edit,write]=useState<string|null>(null),[toast,tell]=useState(''),[scrolled,jump]=useState(false)
 const scroll=useRef<HTMLDivElement>(null),paper=useRef<HTMLDivElement>(null),input=useRef<HTMLTextAreaElement>(null)
 const fresh=useRef(new Set<string>()),waiting=useRef<Plan|undefined>(undefined),root=useRef<HTMLDivElement>(null)
 const project=data?.project,facts=project?.facts,snapshot=data?.snapshot,room=snapshot?.room
 const history=(room?.history??[]).filter(e=>e.thread&&role(e)>=0)
 const threads=[...new Set(history.map(e=>e.thread!).reverse())]
 const entries=history.filter(e=>e.thread===thread)
 const historic=entries.some(e=>e.stamp!==room?.stamp)
 const docs=team.map(t=>entries.findLast(e=>e.role===t.role&&e.state==='done'&&e.result))
 const current=docs.filter((e):e is Entry=>!!e)
 const count=current.length,total=new Set([...docs.flatMap((d,i)=>d?[i]:[]),...(plan?.ids??queue?.ids??[])]).size||team.length,last=room?.history.at(-1),uncertain=last?.state==='uncertain'
 const blocked=historic||last?.state==='running'||(uncertain&&checked!==last?.id)
 const working=!!busy.length,parallel=snapshot?.dispatch===1
 const pending=historic?undefined:plan??queue
 const liveTitle=working?paused?'本组后暂停':'协作中':error?'需核对':historic?'历史版本 · 只读':plan?'等你确认':queue?queue.gate?'等你确认':'已暂停':count?'已汇总':'就绪'
 const review=scenarioReview(entries,current)
 const report=()=>[historic?'旧版资料 · 仅供回看':review,project?.name+' · 项目协作草稿',describe(Object.assign({},...current.map(e=>e.result?.pass))),...current.map(e=>titles[role(e)]+' · '+team[role(e)].name+'\n'+content(e)),'仅供内部核对，未写入策划或代替审批。'].join('\n\n')
 const notice=(t:string)=>tell(t)
 useEffect(()=>{if(toast){const h=setTimeout(()=>tell(''),2900);return()=>clearTimeout(h)}},[toast])
 function bottom(){const el=scroll.current;pin.current=true;jump(false);if(el)el.scrollTop=el.scrollHeight}
 function open(i:number|null){
   if(edit!==null&&focus!==i){notice('请先保存或取消编辑');setPane('work');return}
   select(i);setPane('work');show('');if(paper.current)paper.current.scrollTop=0
 }
 function switchTo(key:string){
   if(working||saving||edit!==null){notice('请先结束当前操作');return}
   fresh.current.clear();threadTo(key);select(null);type('');show('');assign(null);keep(undefined);propose(undefined);pause(false);setPane('chat');pin.current=true
 }
 async function sync(){
   if(lock.current)return
   lock.current=true
   try{
    const res=await api.load(data?.project.projectId)
    if(!alive.current)return
    if(data&&res.project.projectId!==data.project.projectId){close();return}
    load(res);warn('');ack('')
    if(data&&(res.snapshot.room.version!==data.snapshot.room.version||res.snapshot.room.stamp!==data.snapshot.room.stamp)){keep(undefined);propose(undefined);select(null);write(null)}
   }catch(e){if(alive.current)warn(message(e))}
   finally{lock.current=false}
 }
 useEffect(()=>{
   alive.current=true
   void sync()
   const esc=(e:KeyboardEvent)=>{if(e.key==='Escape'){show('');e.stopPropagation()}}
   const outside=(e:PointerEvent)=>{if(!(e.target as Element).closest('.popover,.anchor'))show('')}
   document.addEventListener('pointerdown',outside);document.addEventListener('keydown',esc,true)
   const siblings=[...document.body.children].filter((x):x is HTMLElement=>x instanceof HTMLElement&&x!==root.current&&!x.inert&&x.contains(document.querySelector('[data-conversation-content]')))
   siblings.forEach(x=>{x.inert=true})
   root.current?.focus()
   const resize=()=>{const v=window.visualViewport;if(root.current&&v){root.current.style.height=v.height+'px';root.current.style.top=v.offsetTop+'px'}}
   window.visualViewport?.addEventListener('resize',resize);resize()
   return()=>{alive.current=false;stop.current=true;siblings.forEach(x=>{x.inert=false});document.removeEventListener('keydown',esc,true);document.removeEventListener('pointerdown',outside);window.visualViewport?.removeEventListener('resize',resize)}
 },[])
 useEffect(()=>{
  const e=scroll.current
  if(!e)return
  const align=()=>{if(pin.current&&e.clientHeight)bottom()}
  const ro=new ResizeObserver(align);ro.observe(e);ro.observe(e.firstElementChild!);align()
  return()=>ro.disconnect()
 },[pane,thread,entries.length,working,plan,queue,error])
 function choose(i:number|null){if(historic){notice('请先按最新资料新建对话');return}assign(i);show('');setPane('chat');requestAnimationFrame(()=>input.current?.focus())}
 function prepare(value=draft,who=manual){
   const q=value.trim()
   if(historic||!q||!data||saving||error||waiting.current)return
   if(edit!==null){open(focus);notice('请先处理正在编辑的内容');return}
   if(q.length>220){notice('需求请控制在 220 字内');return}
   const selected=who!==null?[who]:recommend(q,snapshot?.done)
   const carry=who===null&&!/只做|只要|仅|取消其余|不用|不做|不要|跳过/.test(q)?queue?.ids??[]:[]
   const ids=[...new Set([...selected,...carry])]
   const goal=queue&&q!==queue.goal&&who===null&&carry.length?queue.goal.slice(0,Math.max(0,205-q.length))+'。补充要求：'+q:q
   const request={goal:goal.slice(-220),ids,step:queue?.step}
   if(working){
     waiting.current={...request,ids:selected,gate:Boolean(carry.length)}
     stop.current=true;pause(true);notice('本组结束后核对新要求，已发出的请求仍会计费')
   }else propose(request)
   type('');assign(null);show('');pin.current=true;setPane('chat')
 }
 async function run(next:Plan){
  if(lock.current||!data||!next.ids.length||blocked||error||edit!==null||!next.goal.trim())return
  lock.current=true;stop.current=false;pause(false);pin.current=true
  propose(undefined);keep(next);show('');setPane('chat')
  let base=data.snapshot
  const done=entries.filter(e=>e.state==='done')
  const groups=batches(next.ids,base.dispatch===1)
  let remaining=next.ids
  try{
   for(const [index,ids] of groups.entries()){
    if(!alive.current||stop.current)break
    start(ids)
    const result=await api.run(data.project,base,ids,next.goal,done,checked||undefined,thread)
    if(!alive.current)return
    base=result.snapshot;load({...data,snapshot:base});ack('')
    const ok=result.rows.filter(e=>e.state==='done'&&e.result)
    for(const e of ok){fresh.current.add(e.id);done.push(e)}
    remaining=remaining.filter(i=>!ok.some(e=>role(e)===i))
    const gate=ids[0]<4&&groups[index+1]?.[0]>=4
    keep(remaining.length?{...next,ids:remaining,gate}:undefined)
    if(ok.length!==ids.length)throw Error('本组有未确认的结果，已保留完成的草稿。请先核对积分和协同记录')
    if(gate||next.step||stop.current||!remaining.length)break
   }
  }catch(e){if(alive.current)warn(message(e)+'。已停止，未自动重试。')}
  finally{
   lock.current=false
   if(alive.current){
    start([]);pause(false)
    if(waiting.current){
     const q=waiting.current
     waiting.current=undefined
     propose({...q,gate:false,ids:[...new Set([...q.ids,...(q.gate?remaining:[])])]})
     notice('已暂停，请确认调整后的分工。')
    }
   }
  }
 }
 async function revise(e:Entry){
  if(!data||!edit?.trim()||lock.current)return
  lock.current=true;save(true)
  try{
   const fresh=await api.revise(data.project,data.snapshot,e.id,edit)
   if(alive.current){load({...data,snapshot:fresh});write(null);notice('已保存到云端协同草稿')}
  }catch(err){notice(message(err));warn('保存未确认，请复制修改后再同步。')}
  finally{lock.current=false;if(alive.current)save(false)}
 }
 const selected=focus!==null?docs[focus]:undefined
 const pick=(key:string)=>show(menu===key?'':key)
 const summary=digest(current)
 const flight=(ids:number[],key:string,live=false)=><div key={key} className={live?'flight':'flight past'}><i/><img src={riverBird} alt=""/><span>{names(ids)}接手</span><i/></div>
 const people=menu==='roster'||menu==='pick'?<div className={'popover expertlist '+(menu==='roster'?'roster':'')}>
  <button onClick={()=>choose(null)}><Feather/>自动调度{manual===null&&<Check/>}</button>
  {team.map((t,i)=><button key={t.role} onClick={()=>choose(i)}><img className="person" src={face(i)} alt=""/><span>{t.name}<small>{missions[i].action} · {titles[i]}</small></span>{manual===i&&<Check/>}</button>)}
 </div>:null
 const resolve=(item:Plan)=>batches(item.ids,parallel).map(names).join(' → ')
 const lastGoal=entries.length?promptOf(entries.at(-1)!):''
 const hero=project?.name||(error?'尚未进入项目':'正在核对项目')
 const needProject=!data&&!!error
 const chooser=(mode:'create'|'pick')=>{
   close()
   requestAnimationFrame(()=>window.dispatchEvent(new CustomEvent('study:choose-project',{detail:mode})))
 }
 async function connect(){
   const resolve=(window as Window & {__studyExpertProject?: (id:string,live:()=>boolean,attach:boolean)=>Promise<Data['project']>}).__studyExpertProject
   if(!resolve||lock.current)return
   try{await resolve(id,()=>alive.current,true);if(alive.current)await sync()}
   catch(ex){warn(message(ex))}
 }
 async function transfer(e:Entry,desk=false){
   if(historic||working||saving||lock.current||!data)return
   lock.current=true
   try{
     const current=await api.load(data.project.projectId)
     if(!alive.current)return
     if(current.snapshot.room.version!==room?.version||current.snapshot.room.stamp!==e.stamp||
        !current.snapshot.room.history.some(x=>x.id===e.id))throw Error('草稿已更新，请先同步')
     if(desk){close();openDesk(data.project.projectId);return}
     const event=new CustomEvent('study:expert-board',{cancelable:true,detail:{id,project:data.project.projectId,role:e.role,entry:e.id}})
     if(window.dispatchEvent(event))throw Error('策划工作台暂未就绪')
     close()
   }catch(ex){warn(message(ex));setPane('chat')}
   finally{lock.current=false}
 }
 const newRun=()=>switchTo(crypto.randomUUID())
 const replay=(t:string)=>history.find(e=>e.thread===t)!
 const switchBack=()=>{
   if(edit!==null||saving){notice('请先保存或取消编辑');setPane('work');return}
   if(working){stop.current=true;pause(true);notice('本组完成后可返回，不会继续派发');return}
   close()
 }
 return <div id="river50" tabIndex={-1} ref={root} onKeyDown={e=>e.stopPropagation()}>
  <div className="stage" data-pane={pane}>
   <header className="mast">
    <button className="headback" onClick={switchBack} aria-label="返回普通对话" title="返回普通对话"><ArrowLeft/></button>
    <div className="brand"><InkBrand/></div><span className="title">研学 Agent 工作台</span>
    <div className="nav">
     <button className="anchor" aria-label="最近对话" onClick={()=>pick('recent')}><History/><span>最近对话</span></button>
     <button className="dark" onClick={newRun}><Plus/>新对话</button>
     {menu==='recent'&&<div className="popover history"><h3>本项目共创记录</h3>
       {!threads.length&&<p className="notes">本项目还没有共创记录</p>}
       {threads.map(t=><button key={t} onClick={()=>switchTo(t)}><MessageCircle/><span>{new Date(replay(t).at).toLocaleString('zh-CN')}<small>{replay(t).stamp!==room?.stamp?'旧版 · ':''}{promptOf(replay(t))}</small></span>{t===thread&&<Check/>}</button>)}
     </div>}
    </div>
   </header>
   <div className="tabs"><button aria-pressed={pane==='chat'} onClick={()=>setPane('chat')}><MessageCircle/>对话</button><button aria-pressed={pane==='work'} onClick={()=>setPane('work')}><PanelsTopLeft/>成果 <b>{count}</b></button></div>
   <div className="columns">
    <main className="conversation">
     <div className="bar"><h2>专家对话</h2><span className="status" role="status"><i className={working?'pulse':''}/>{liveTitle}</span><div className="spacer"/>
      <button className="anchor group" aria-label="查看协作专家" aria-expanded={menu==='roster'} onClick={()=>pick('roster')}><span>{[0,1,2,4].map(i=><img className="person" alt="" key={i} src={face(i)}/>)}</span>七位专家<ChevronDown/></button>
      {menu==='roster'&&people}
     </div>
     <div className="scroll" ref={scroll} data-conversation-scroll="" onScroll={e=>{const el=e.currentTarget;pin.current=el.scrollHeight-el.clientHeight-el.scrollTop<55;jump(!pin.current)}}>
      <div className="feed">
      {!entries.length&&!pending&&!error&&<div className="empty">
       <div className="brand"><InkBrand/></div>
       <h3>{data?'这次研学，想先做什么？':'正在核对会话与项目…'}</h3>
       {data&&<><p>已关联 · {hero}</p>
        {['请七位专家协作，完成整套研学草案','先排半天课程，核对分组和转场','只做学生研学手册，设计一页观察任务'].map(q=><button key={q} onClick={()=>prepare(q,null)}>{q}<ArrowRight/></button>)}
        {!!threads.length&&<button onClick={()=>switchTo(threads[0])}><History/>查看上次共创成果<ChevronRight/></button>}
       </>}
      </div>}
      {entries.map((e,k)=>{
       const i=role(e),prev=entries[k-1],ids=entries.filter(r=>r.run===e.run).map(role)
       return <div key={e.id} style={{display:'contents'}}>
        {(!prev||promptOf(prev)!==promptOf(e))&&<div className="mine"><div>{promptOf(e)}</div></div>}
        {prev?.run!==e.run&&flight(ids,e.id)}
        <article><img className="person" alt="" src={face(i)}/><div><b>{team[i].name}</b><span className="tag">{tags[i]}</span>
         <Reply entry={e} fresh={fresh.current.has(e.id)}/>
         {docs[i]?.id===e.id&&<button className="fold" onClick={()=>open(i)}>{e.correction?'已校订 · ':''}查看{titles[i]} <ChevronRight/></button>}
        </div></article>
       </div>
      })}
      {pending&&pending.goal!==lastGoal&&<div className="mine"><div>{pending.goal}</div></div>}
      {working&&flight(busy,'live'+busy.join(),true)}
      {busy.map(i=><div className="working" key={i}><img className="person" src={face(i)} alt=""/><b>{team[i].name}</b><span>{missions[i].action}中</span><i/></div>)}
      {paused&&<p className="notes">已暂停后续交接。当前请求已发出，完成后仍会计费。</p>}
       {needProject&&<div className="empty guide">
       <div className="brand"><InkBrand/></div>
       <h3>先确定这次研学的项目</h3>
       <p role="alert">{error}</p>
       {error.includes('尚未关联')&&<button className="dark" onClick={()=>void connect()}>关联当前项目<ArrowRight/></button>}
       <button onClick={()=>chooser('pick')}>选择已有项目<ChevronRight/></button>
       <button onClick={()=>chooser('create')}>新建研学项目<Plus/></button>
       <button onClick={()=>void sync()}>重新同步<History/></button>
      </div>}
      {error&&!needProject&&<div role="alert"  className="error">{error}<button onClick={()=>void sync()} disabled={edit!==null}>重新同步</button></div>}
      {last?.state==='running'&&!working&&<p className="notes">本项目还有任务在执行。<button onClick={()=>void sync()}>同步进度</button></p>}
      {uncertain&&<label className="notes"><input type="checkbox" checked={checked===last?.id} onChange={e=>ack(e.target.checked?last.id:'')}/> 我已核对上一笔积分流水，重新执行可能另计费</label>}
      {pending&&!working&&!error&&<article><div className="agent"><InkBrand/></div><div>
       <b>研学 Agent</b>
       {plan?<><div className="river_markdown">{plan.ids.length?'我建议这样分工，你可以直接调整。':'请选择需要的专家，或补充具体要求。'}</div>
        <div className="pickroles">{team.map((t,i)=><button key={i} aria-pressed={plan.ids.includes(i)} onClick={()=>propose({...plan,ids:plan.ids.includes(i)?plan.ids.filter(j=>j!==i):[...plan.ids,i]})}>{plan.ids.includes(i)&&<Check/>}{tags[i]}</button>)}</div>
       </>:<div className="river_markdown">{queue?.gate?'前面的草稿已就绪。请核对后再继续交接。':'已暂停，继续处理剩下的任务吗？'}</div>}
       <div className="notes">{resolve(pending)}<br/>共 {pending.ids.length} 次文本调用，按实际用量扣积分。{batches(pending.ids,parallel).some(g=>g.length>1)?'同组并行。':''}</div>
       <div className="choices">
        <button className="dark" disabled={!!blocked||!pending.ids.length||saving||edit!==null} onClick={()=>void run(pending)}>{plan?'确认分工，开始协作':queue?.gate?'确认并继续':'继续协作'}<ArrowRight/></button>
        {plan?<button onClick={()=>{type(plan.goal);propose(undefined);input.current?.focus()}}>修改需求</button>:<button onClick={()=>{keep(undefined);pause(false)}}>结束本轮</button>}
        {plan&&<label className="notes"><input type="checkbox" checked={!!plan.step} onChange={e=>propose({...plan,step:e.target.checked})}/> 每组后等我确认</label>}
       </div>
      </div></article>}
      {!pending&&!working&&!error&&!!count&&<div className="decision">
        {review&&<p className="notes">{review}</p>}
        <b>{count} 份协作草稿已汇总</b><p>{describe(Object.assign({},...current.map(e=>e.result?.pass)))||'请逐项核对，未自动写入策划。'}</p>
        <button className="dark" onClick={()=>open(count===1?role(current[0]):7)}>查看成果 <ArrowRight/></button>
        {!historic&&<button onClick={()=>prepare('按本项目天气变化核对安全预案',6)}><CloudRain/>核对雨天预案</button>}
      </div>}
      </div>
     </div>
     {historic&&<div className="composer"><p className="notes">项目资料已更新。旧稿仅供查看和导出。</p><button className="dark" onClick={newRun}>按最新资料新建对话</button></div>}
     {!needProject&&!historic&&<div className="composer">
      {scrolled&&<button className="jump" onClick={bottom}><ArrowDown/>回到最新</button>}
      <div className="write">
       <textarea ref={input} aria-label="给专家发消息" value={draft} maxLength={220} onChange={e=>type(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.nativeEvent.isComposing){e.preventDefault();prepare()}}}
        placeholder={working?'可补充新要求，完成本组后暂停…':manual===null?'说说你的想法，例如“改成半天，60 名学生”':'请'+team[manual].name+'处理…'}/>
       <div className="tools"><button className="anchor" aria-expanded={menu==='pick'} onClick={()=>pick('pick')}><Feather/>{manual===null?'自动调度':team[manual].name}<ChevronDown/></button>
        {menu==='pick'&&people}<div className="spacer"/>
        {working&&<button disabled={paused} onClick={()=>{stop.current=true;pause(true)}}><Pause/>{paused?'已暂停':'暂停'}</button>}
        <button className="send" disabled={!draft.trim()||!data||saving||!!error||!!waiting.current} aria-label="发送" onClick={()=>prepare()}><ArrowUp/></button>
       </div>
      </div>
     </div>}
    </main>
    <aside>
     <div className="bar"><h2>项目成果</h2><div className="spacer"/><button disabled={!count||edit!==null} onClick={()=>download(hero+'-内部草稿',report())}><Download/>导出草稿</button></div>
     <div className="paper" ref={paper}>
     {needProject?<div className="guide-note">选定项目后，这里将展示协作进度与成果。</div>:focus===null?<><section className="hero"><small>{facts?.school||'研学项目'}</small><h1>{hero}</h1><div>{facts?.activityDate}{facts?.headcount?<> <i/>{facts.headcount} 人</>:null} {data&&<><i/>已关联</>}</div></section>
       <div className="meter"><span>协作进度</span><div><i style={{width:count/total*100+'%'}}/></div><strong>{count} / {total}</strong></div>
       <section className="sheets">{team.map((r,i)=>{
        const I=icons[i],e=docs[i],active=busy.includes(i)
        return <button key={i} className={active?'now':e?'ready':''} onClick={()=>{if(e)open(i);else if(working)notice(active?'正在处理':'等待交接');else{choose(i);if(!draft)type('请准备'+titles[i])}}}>
         <span className="docicon"><I/></span><span className="name"><b>{titles[i]}</b><small>{e?e.correction||digest([e])[0].text:r.name}</small></span>
         <span className={'flag '+(e?'yes':'')}>{active?<><LoaderCircle className="spin"/>处理中</>:e?<><CheckCircle2/>{e.correction?'已校订':'已起草'}</>:pending?.ids.includes(i)?'待接手':'未开始'}</span><ChevronRight/>
        </button>
       })}</section>
       <div className="footnote"><Info/>{historic?"历史版本 · 仅供回看":"云端协同草稿供内部核对，不代替正式审批。"}</div>
      </>:<div className="reading">
       <div className="bar"><button disabled={edit!==null} onClick={()=>open(null)}><ArrowLeft/>全部成果</button><div className="spacer"/>
        {edit===null?<>{!historic&&selected&&snapshot?.revisionEdits&&<button disabled={working||saving||!!blocked} onClick={()=>write(content(selected))}><PenLine/>编辑</button>}
        <button aria-label="复制" onClick={()=>navigator.clipboard?.writeText(selected?content(selected):report()).then(()=>notice('已复制')).catch(()=>notice('请选中文字复制'))}><Copy/></button>
        {selected&&<button aria-label="导出本份" onClick={()=>download(titles[focus],content(selected))}><Download/></button>}</>:selected&&<><button disabled={saving} onClick={()=>write(null)}>取消</button><button className="dark" disabled={!edit.trim()||saving} onClick={()=>void revise(selected)}>保存修改</button></>}
       </div>
       {edit!==null?<textarea aria-label="编辑草稿" className="draft" value={edit} disabled={saving} onChange={e=>write(e.target.value)} maxLength={2400}/>:selected?<>
         <div className="leaf"><h2>{titles[focus]}</h2><small>{historic?'历史版本 · ':''}{team[focus].name} · {selected.correction?'已校订':'内部草稿'} · 策划 V{selected.result?.revision}</small>
          {selected.correction?<p>{selected.correction}</p>:<><p>{selected.result?.reply}</p>{rows(selected).map(([k,v])=><div key={k}><h3>{fields[k]}</h3><p>{v}</p></div>)}</>}
         </div>{!historic&&<button className="follow" onClick={()=>choose(focus)}><Feather/>继续问{team[focus].name}</button>}
         {!working&&!historic&&<div className="choices">
          <button onClick={()=>void transfer(selected)}>送入策划 · 预览修改<ArrowRight/></button>
          {focus===5&&<button onClick={()=>void transfer(selected,true)}>打开丹青阁</button>}
          <small>核对后再写入。{selected.correction?'校订文本请对照原字段手动核对。':''}</small>
         </div>}
        </>:<div className="leaf"><h2>成果汇总</h2><small>{historic?'历史版本 · ':''}{hero} · 内部草稿</small>
         {review&&<p className="notes">{review}</p>}
         {current.map((e,k)=><div key={e.id}><h3><button className="part" onClick={()=>open(role(e))}>{titles[role(e)]} · {e.correction?'已校订':summary[k].flag}<ChevronRight/></button></h3><p>{e.correction||summary[k].text}</p></div>)}
        </div>}
      </div>}
     </div>
    </aside>
   </div>
  </div>
  {toast&&<div role="status" className="toast">{toast}</div>}
 </div>
}
