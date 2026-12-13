import { useEffect, useRef, useState } from 'react'

import { showcaseConflict } from './proposal-deck.ts'
import { LiveShowcase } from './LiveShowcase.tsx'
import { liveDeck, type LiveDeck, type DeckScope } from './showcase-live.ts'

type Page = {
  number: number; state: 'queued'|'preparing'|'submitted'|'uncertain'|'review'|'retryable'|'accepted'
  attempt: number; decisionVersion: number; problem?: string; sourceSha?: string
  candidate?: {sha:string; verdict:{state:'needs-review'|'blocked';findings:string[]}}
  decision?: {picked:'source'|'candidate'}
}
type Result = { mode:'offline'; job: null|{pages:Page[];exported:boolean;running:boolean} }
const names:Record<Page['state'],string>={queued:'等待排版',preparing:'正在排版',submitted:'正在处理',uncertain:'回执未确认',
  review:'待你确认',retryable:'可重试',accepted:'已确认'}

export function ShowcasePilot({project,artifact,version,pageCount,entry=false}:DeckScope & {entry?:boolean}) {
  const params=new URLSearchParams({project,artifact,version})
  const query='/study-deck/api/showcase?'+params
  const [live,setLive]=useState<LiveDeck|null>(null)
  const [data,set]=useState<Result|null>(null)
  const [error,setError]=useState('')
  const [recheck,setRecheck]=useState(0)
  const [page,setPage]=useState(1)
  const [busy,setBusy]=useState(false)
  const [opened,setOpened]=useState(false)
  const mutating=useRef(false)
  const change=useRef(0)
  const polling=opened&&!!data?.job?.running
  useEffect(()=>{
    const abort=new AbortController()
    const refresh=async ()=>{
      if(mutating.current) return
      const stamp=change.current
      try{
        const r=await fetch(query,{redirect:'error',credentials:'same-origin',cache:'no-store',signal:abort.signal})
        if(abort.signal.aborted||stamp!==change.current||mutating.current)return
        if(r.status===409){
          const body=await r.json().catch(()=>null)
          if(abort.signal.aborted||stamp!==change.current||mutating.current)return
          set(null);setLive(null);setError(showcaseConflict(body));return
        }
        // Unconfigured hosts intentionally return 404. Other failures must not
        // make a previously started task disappear without a way to query it.
        if(r.status===404){
          if(entry)setError('当前工作台还未开启整套美化，仍可下载可编辑稿。')
          return
        }
        if(!r.ok)throw Error()
        const result=await r.json() as Result
        if(abort.signal.aborted||stamp!==change.current||mutating.current)return
        if(result.mode==='offline')set(result)
        else if (!opened) {
          const next=liveDeck(result,{project,artifact,version,pageCount})
          if(!next)throw Error()
          setLive(next)
        }
      } catch {
        if(!opened&&!abort.signal.aborted&&stamp===change.current&&!mutating.current)
          setError('暂时无法查询放映版进度。请重新查询，不要重复提交。')
      }
    }
    void refresh()
    const timer=polling?window.setInterval(()=>void refresh(),1100):null
    return ()=>{abort.abort();if(timer!==null)window.clearInterval(timer)}
  },[query,polling,pageCount,recheck,entry])
  const perform=async (action:Record<string,unknown>)=>{
    if(live||mutating.current)return
    mutating.current=true;change.current++;setBusy(true);setError('')
    try{
      const r=await fetch(query,{method:'POST',credentials:'same-origin',headers:{'content-type':'application/json'},body:JSON.stringify(action)})
      const result=await r.json()
      if(!r.ok||result.mode!=='offline')throw Error(result.message||'试点暂不可用。')
      set(result)
    }catch(error){setError((error as Error).message)}
    finally{mutating.current=false;setBusy(false)}
  }
  if(live)return <LiveShowcase key={JSON.stringify([project,artifact,version,pageCount])} initial={live} entry={entry} />
  if(!data)return error?<div className="sp-callout warn" role="alert">{error}
    <button type="button" className="sp-btn small" onClick={()=>{setError('');setRecheck(n=>n+1)}}>重新查询</button>
  </div>:entry?<p role="status">正在查询美化进度和预计积分…</p>:null
  const job=data.job, item=job?.pages.find(p=>p.number===page)
  const approved=job?.pages.filter(p=>p.state==='accepted').length??0
  const image=(which:'source'|'candidate',sha:string)=>'/study-deck/api/showcase/page?'+params+'&page='+page+'&which='+which+'&sha='+sha
  const download='/study-deck/api/showcase/download?'+params
  const canChoose = item && !job?.exported && ['review','retryable','accepted'].includes(item.state)
  return <section className="sp-card" aria-label="生成放映版试点">
    <div className="sp-day-head"><h4>生成放映版</h4><small>离线试点：候选是原页，不调用生图</small>
      <button type="button" className="sp-btn small" onClick={()=>setOpened(v=>!v)} aria-expanded={opened}>{opened?'收起':'打开放映试点'}</button>
    </div>
    {opened&&<>
      {!job ? <><p>仅对指定合成稿试跑，最多三页。候选图与原页一样，用来验证流程，不是润色效果。</p>
        <button type="button" className="sp-btn small" disabled={busy} onClick={()=>{if(window.confirm('只用本机排版运行，不会调用生图。确定开始？'))void perform({action:'start',confirmOffline:true})}}>开始离线生成</button>
      </> : <>
        <p role="status">已确认 {approved} / {job.pages.length} 页{job.running?' · 正在处理':''}</p>
        <div className="sp-row-actions" aria-label="选择要审核的页">
          {job.pages.map(p=><button key={p.number} type="button" className="sp-btn small" aria-pressed={page===p.number}
            onClick={()=>{setPage(p.number);setError('')}}>第 {p.number} 页 · {names[p.state]}</button>)}
        </div>
        {!job.running&&job.pages.some(p=>['queued','preparing','submitted','uncertain'].includes(p.state))&&
          <button type="button" className="sp-btn small" disabled={busy} onClick={()=>void perform({action:'resume'})}>继续未完成的离线任务</button>}
        {item&&<>
          {item.problem&&<p role="status">{item.problem}</p>}
          <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(180px,1fr))',gap:12}}>
            <figure style={{margin:0}}><figcaption>第 {page} 页 · 原页</figcaption>
              {item.sourceSha&&<img style={{width:'100%'}} alt={'第 '+page+' 页原页'} src={image('source',item.sourceSha)} />}</figure>
            <figure style={{margin:0}}><figcaption>第 {page} 页 · 候选</figcaption>
              {item.candidate&&<img style={{width:'100%'}} alt={'第 '+page+' 页候选'} src={image('candidate',item.candidate.sha)} />}</figure>
          </div>
          {item.candidate?.verdict.findings.map((f,i)=><p key={i} className="sp-muted">{f}</p>)}
          {item.decision&&<p>当前选择：{item.decision.picked==='source'?'保留原页':'采用候选'}</p>}
          <div className="sp-row-actions">
            {canChoose&&item.candidate?.verdict.state==='needs-review'&&
              <button type="button" className="sp-btn small" disabled={busy} onClick={()=>void perform({action:'choose',picked:'candidate',page,sha:item.candidate!.sha,confirmReviewed:true,expectedAttempt:item.attempt,expectedDecisionVersion:item.decisionVersion})}>已核对，采用候选</button>}
            {canChoose&&item.sourceSha&&
              <button type="button" className="sp-btn small" disabled={busy} onClick={()=>void perform({action:'choose',picked:'source',page,sha:item.sourceSha,confirmReviewed:true,expectedAttempt:item.attempt,expectedDecisionVersion:item.decisionVersion})}>已核对，保留原页</button>}
            {!job.exported&&['review','retryable'].includes(item.state)&&item.attempt<3&&
              <button type="button" className="sp-btn small" disabled={busy} onClick={()=>void perform({action:'retry',page,expectedAttempt:item.attempt,expectedDecisionVersion:item.decisionVersion})}>只重做这一页</button>}
          </div>
        </>}
        {job.exported?<a className="sp-btn small" href={download} download>下载放映版 PPTX</a>:
          <button type="button" className="sp-btn small" disabled={busy||approved!==job.pages.length} onClick={()=>void perform({action:'export',expectedDecisions:job.pages.map(p=>p.decisionVersion)})}>合成放映版 PPTX</button>}
      </>}
      {error&&<p role="alert">{error}</p>}
    </>}
  </section>
}
