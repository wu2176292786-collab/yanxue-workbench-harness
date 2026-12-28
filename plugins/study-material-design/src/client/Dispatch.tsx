import {useEffect,useRef,useState,useSyncExternalStore} from 'react'
import {createPortal} from 'react-dom'
import {team,describe,type Entry} from '../team.ts'
import {recommend,batches,digest} from '../dispatch.ts'
import {dispatchApi,type DispatchApi} from './dispatch-api.ts'
import {portrait} from './PlanReview.tsx'
import {dispatchCSS} from './dispatch-style.ts'

type Source={state:{getSnapshot:()=>{draft:string};subscribe?:(notify:()=>void)=>()=>void}}
export function DispatchDock({id,source,adapter,face=portrait}:{id:string,source?:Source,adapter?:DispatchApi,face?:(i:number)=>string}){
  const draft=useSyncExternalStore(f=>source?.state.subscribe?.(f)??(()=>{}),()=>source?.state.getSnapshot().draft??'')
  const [opened,show]=useState(false)
  const [latest,save]=useState<Entry[]>([])
  const [summary,view]=useState(false)
  useEffect(()=>{
    const open=(e:Event)=>{if((e as CustomEvent).detail===id){e.preventDefault();show(true)}}
    const clear=()=>{save([]);show(false)}
    window.addEventListener('study:dispatch',open)
    window.addEventListener('study:workspace-changed',clear)
    return ()=>{window.removeEventListener('study:dispatch',open);window.removeEventListener('study:workspace-changed',clear)}
  },[id])
  const suggested=recommend(draft)
  if(!id)return null
  return <>
    <style>{dispatchCSS}</style>
    {(suggested.length>0||latest.length>0)&&<div className="yd-hint">
      {!!suggested.length&&<button type="button" onClick={()=>show(true)}>{suggested.length===1?'请'+team[suggested[0]].name:'智能调度 · 核对分工'} ›</button>}
      {!!latest.length&&<button type="button" onClick={()=>view(!summary)}>本轮成果 · {latest.length} {summary?'收起':'查看'}</button>}
    </div>}
    {summary&&latest.length>0&&<Summary entries={latest}/>}
    {opened&&createPortal(<Dispatch key={id} id={id} text={draft} face={face} adapter={adapter} close={()=>show(false)}
      finish={entries=>{save(entries);view(false)}}/>,document.body)}
  </>
}

function Summary({entries}:{entries:Entry[]}){
  const rows=digest(entries)
  const [copied,set]=useState('')
  const hints=describe(Object.assign({},...entries.map(e=>e.result?.pass)))
  const copy=()=>navigator.clipboard?.writeText(['研学协作草稿',hints,...rows.map(r=>r.name+' · '+r.flag+'　'+r.text)].join('\n'))
    .then(()=>set('已复制')).catch(()=>set('请手动复制'))
  return <div className="yd-summary"><b>成果汇总</b>
    {navigator.clipboard&&<button type="button" onClick={copy}>{copied||'复制摘要'}</button>}
    <p>{hints}</p>
    {rows.map(r=><p key={r.name}><strong>{r.name} · {r.flag}</strong>　{r.text}</p>)}
    <small>仅供项目组核对，未写入策划或代替审批。</small>
  </div>
}

function Reply({entry}:{entry:Entry}){
  const text=entry.result!.reply
  const letters=Array.from(text)
  const [n,set]=useState(0)
  useEffect(()=>{
    if(matchMedia('(prefers-reduced-motion: reduce)').matches){set(text.length);return}
    const start=performance.now()
    let raf=0
    const draw=(now:number)=>{
      const next=Math.ceil((now-start)/24)*2
      set(next)
      if(next<text.length)raf=requestAnimationFrame(draw)
    }
    raf=requestAnimationFrame(draw)
    return ()=>cancelAnimationFrame(raf)
  },[text])
  return <section data-chat-flow-kind="assistant-step"><div data-streaming={n<text.length||undefined}><div><div className="yd_markdown">{letters.slice(0,n).join('')}</div></div></div></section>
}

const reasons=['梳理需求与活动主线','设计课程和学生任务','核对车辆、分组与容量','核算预算，列出待询价项','编写学生任务与导读','整理物料规格与用量','列出风险和待整改项']
type Loaded=Awaited<ReturnType<DispatchApi['load']>>
function Dispatch({id,text,close,adapter,face,finish}:{id:string,text:string,close:()=>void,adapter?:DispatchApi,face:(i:number)=>string,finish:(entries:Entry[])=>void}){
  const dialog=useRef<HTMLDialogElement>(null)
  const alive=useRef(true),lock=useRef(false),stop=useRef(false)
  const [api]=useState(()=>adapter??dispatchApi(id,()=>alive.current))
  const [loaded,load]=useState<Loaded>()
  const [error,warn]=useState('')
  const [goal,edit]=useState(text)
  const [chosen,pick]=useState<number[]>()
  const [records,set]=useState<Entry[]>([])
  const [busy,began]=useState<number[]>([])
  const [paused,pause]=useState(false)
  const [step,mode]=useState(false)
  const paper=useRef<HTMLDivElement>(null)
  const follow=useRef(true)
  const [checked,check]=useState('')
  const last=loaded?.snapshot.room.history.at(-1)
  const uncertain=last?.state==='uncertain'
  const blocked=last?.state==='running'||(uncertain&&last?.id!==checked)
  const parallel=loaded?.snapshot.dispatch===1
  const ids=chosen??recommend(goal,loaded?.snapshot.done)
  const groups=batches(ids,parallel)
  const remaining=groups.filter(g=>g.some(i=>!records.some(e=>e.role===team[i].role)))
  const started=!!(records.length||busy.length)
  const done=started&&!remaining.length
  const count=remaining.flat().length
  const at=remaining[0]?.[0]
  const needsCheck=at>=4&&records.some(e=>team.slice(0,4).some(t=>t.role===e.role))&&!records.some(e=>team.slice(4).some(t=>t.role===e.role))
  useEffect(()=>{
    alive.current=true
    const el=dialog.current!
    el.showModal()
    let cancelled=false
    api.load().then(data=>{if(!cancelled)load(data)}).catch(e=>{if(!cancelled)warn(e.message)})
    return ()=>{cancelled=true;alive.current=false;el.close()}
  },[api])
  useEffect(()=>{
    const el=paper.current
    if(!el||!started)return
    const align=()=>{if(follow.current)el.scrollTop=el.scrollHeight}
    align()
    const observer=new MutationObserver(align)
    observer.observe(el,{subtree:true,childList:true,characterData:true})
    return ()=>observer.disconnect()
  },[started,busy,done])
  async function start(){
    if(!loaded||blocked||lock.current||!count||error||!goal.trim()||goal.length>220)return
    lock.current=true;stop.current=false;follow.current=true;pause(false)
    let base=loaded.snapshot
    const entries=[...records]
    try{
      for(const group of remaining){
        if(!alive.current||stop.current)break
        const from=entries.at(-1)?.role
        began(group)
        if(from)window.dispatchEvent(new CustomEvent('study:team-film',{detail:{id,from,to:team[group[0]].role}}))
        const result=await api.run(loaded.project,base,group,goal.trim(),entries,checked||undefined)
        if(!alive.current)return
        base=result.snapshot
        entries.push(...result.rows.filter(e=>e.state==='done'&&e.result))
        check('')
        set([...entries]);load({...loaded,snapshot:base});finish([...entries])
        if(result.rows.some(e=>e.state!=='done'||!e.result))throw Error('部分结果未确认，已保留成功的草稿')
        const next=groups[groups.indexOf(group)+1]
        if(step||stop.current||(group[0]<4&&next?.[0]>=4))break
      }
    }catch(e){if(alive.current)warn((e instanceof Error?e.message:'连接异常')+'。已停止，请核对协同记录和积分。')}
    finally{lock.current=false;if(alive.current)began([])}
  }
  const quit=()=>{if(lock.current){stop.current=true;pause(true)}else close()}
  return <dialog className="yd" aria-label="专家智能调度" ref={dialog} onCancel={e=>{e.preventDefault();quit()}}>
    <div className="yd-inner">
      <header><button type="button" aria-label={busy.length?'暂停交接':'关闭调度'} onClick={quit}>{busy.length?'Ⅱ':'×'}</button>
        <h2>{done?'群英合卷':started?'专家接力':'专家分工'}</h2>
        <small>{loaded?.project.name??'核对当前项目'}{adapter?' · 示例演练':''}</small>
      </header>
      <div className="yd-paper" data-conversation-scroll="" ref={paper} onScroll={e=>{
        const el=e.currentTarget
        follow.current=el.scrollHeight-el.scrollTop-el.clientHeight<60
      }}>
        {!started?<><textarea aria-label="协同目标" value={goal} onChange={e=>{edit(e.target.value);pick(undefined)}} placeholder="比如，帮我策划一场古桥研学活动" rows={3} maxLength={220}/>
          <div className="yd-guide">按需求推荐，可点选调整 · {parallel?'同组同时处理':'当前服务逐岗处理'}</div>
          {!!loaded?.snapshot.done?.length&&<small>已确认阶段默认跳过，可手动补选。</small>}
          <div className="yd-people">{team.map((job,i)=>{
            const selected=ids.includes(i)
            return <button type="button" key={job.role} aria-pressed={selected} onClick={()=>pick(selected?ids.filter(x=>x!==i):[...ids,i])}>
              <img alt="" src={face(i)}/><span><b>{job.name}</b><small>{reasons[i]}</small></span>
              <i>{selected?groups.findIndex(g=>g.includes(i))+1:'＋'}</i></button>
          })}</div>
          {uncertain&&<label><input type="checkbox" checked={checked===last?.id} onChange={e=>check(e.target.checked?last!.id:'')}/> 已核对上一笔积分流水，重新执行可能另计费</label>}
          <label><input type="checkbox" checked={step} onChange={e=>mode(e.target.checked)}/> 每组结束后等我确认</label>
        </>:<>
          <div className="yd-guide">{goal}</div>
          <progress max={ids.length} value={records.length}/>
          {records.map(e=>{
            const i=team.findIndex(t=>t.role===e.role)
            return <div className="yd-turn" key={e.id}><b><img src={face(i)} alt=""/>{team[i].name}</b>
              <Reply entry={e}/>
              {!!Object.keys(e.result?.draft??{}).length&&<details><summary>查看草稿</summary>{Object.entries(e.result!.draft!).map(([k,v])=><p key={k}>{fieldNames[k]??k}　{v}</p>)}</details>}
            </div>
          })}
          {busy.map(i=><div className="yd-turn" key={i}><b><img alt="" src={face(i)}/>{team[i].name} · 正在处理</b>{reasons[i]}</div>)}
          {done&&<Summary entries={records}/>}
        </>}
      </div>
      <div className="yd-controls" aria-live="polite">
        {error?<span role="alert">{error}</span>:done?<span>已完成 {records.length} 项 · 待核对</span>:busy.length?<span>{paused?'本组完成后暂停':busy.map(i=>team[i].name).join('、')+' 正在处理'}</span>:
          <span>{goal.length>220?'请将任务缩短至 220 字以内':!count?'请选一位专家':needsCheck?'请核对上方草稿，再继续交接':!loaded?'正在读取项目':blocked?(uncertain?'请先核对上一笔积分':'本项目仍在处理，请稍后重开'):('下一组 · '+remaining[0].map(i=>team[i].name).join('、'))}
          <small>{adapter?'示例数据':'按实际文本调用扣积分'} · {step?'本组 '+(remaining[0]?.length??0):'剩余最多 '+count} 次</small></span>}
        <button type="button" className="yd-main" disabled={!!busy.length?paused:!error&&!done&&(blocked||!loaded||!count||!goal.trim()||goal.length>220)}
          onClick={error||done||busy.length?quit:start}>{error?'关闭':done?'回到对话':busy.length?'暂停交接':needsCheck?'确认并继续':started?'继续交接':adapter?'开始演练':'确认执行'}</button>
      </div>
    </div>
  </dialog>
}
const fieldNames:Record<string,string>={notes:'需求摘要',background:'课程背景',teachers:'带队教师',departure:'出发地',transportPref:'交通',title:'课程名称',objective:'目标',activity:'活动',assessment:'评价',startAt:'开始',endAt:'结束',name:'名称',capacity:'数量或容量',note:'说明',unit:'单位',tasks:'学生任务',intro:'导读',preparation:'活动准备',summary:'风险摘要',problem:'风险',fix:'整改'}
