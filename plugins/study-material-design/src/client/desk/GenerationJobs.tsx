import { useState, useEffect } from 'react'
import type { DeskContextValue } from './context.tsx'
import { quotes } from './quotes.ts'

const labels={
  succeeded:'模拟完成', unknown:'待核实，禁止重发', queued:'排队中', dispatched:'已派单',
  processing:'处理中', failed:'明确失败', cancelled:'已取消',
}
interface Job {
  id:string
  quoteId:string
  lineId:string
  itemId:string|null
  version:number
  createdAt:number
  status:keyof typeof labels
  timeline?: {at:number; status:keyof typeof labels}[]
  reason?:string
  results:string[]
  receiptId?:string
  cost:number
  visualVersion:number
  actorId:string
  receivedAmount?:number
  candidateReason?:string
  checks?:{amount:number|null;at:number}[]
}
interface Charge {id:string; jobId:string; amount:number}

type Props = Pick<DeskContextValue,'doc'|'run'|'reload'> & {entry:'desk'|'studio'; dirty?:boolean}

export function GenerationJobs({doc,run,reload,entry,dirty}:Props) {
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const history=quotes(doc.state)
  const q=history.at(-1)
  const jobs=(doc.state.jobs ?? []) as Job[]
  const library=(doc.state.resultLibrary ?? []) as {resultId:string;adoptedBy:string}[]
  const ledger=(doc.state.testLedger ?? []) as Charge[]
  const line=q?.status==='approved' ? q.lines[0] : undefined
  const available=line && !jobs.some(j=>j.lineId===line.id)
  const active=jobs.some(j=>['queued','dispatched','processing'].includes(j.status))
  const blocked=available && (q!.cap>(doc.generation?.balance ?? 0) ||
    jobs.some(j=>q!.lines.some(l=>l.itemId===j.itemId) && ['queued','dispatched','processing','unknown'].includes(j.status)))
  const [offline,setOffline]=useState(false)
  useEffect(()=>{
    if (!active || !doc.generation?.canQuote) return
    let live=true
    const lost=()=>setOffline(true)
    const sync=()=>{ void reload().then(()=>{if(live)setOffline(false)},()=>{if(live)lost()}) }
    const timer=window.setInterval(sync,800)
    window.addEventListener('online',sync)
    window.addEventListener('offline',lost)
    return ()=>{
      live=false
      window.clearInterval(timer)
      window.removeEventListener('online',sync)
      window.removeEventListener('offline',lost)
    }
  },[active,reload,doc.generation?.canQuote])
  if (!doc.generation?.canQuote || (!jobs.length && !available)) return null

  const perform=async (command?:string,payload:Record<string,unknown>={})=>{
    setBusy(true)
    setError('')
    try {
      if (command) await run(command,payload)
      else await reload()
    } catch (err) {
      setError((err instanceof Error ? err.message : '连接中断')+'。请先刷新任务核对结果。')
    } finally {setBusy(false)}
  }
  const content=<>
    {(available || active || jobs.some(j=>j.status==='unknown')) &&
      <p>改稿、锁定或移除后，已派单任务仍按回执结算。迟到结果只归原版本，撤权后隐藏。</p>}
    {active && <p role="status">{offline?'离线，任务进度暂未同步，重连后自动查询':'可关闭页面，后台将继续执行。已派单以实际回执为准，不保证退款。'}</p>}
    {available && q?.mode==='batch' ? <div>
      {entry==='studio' && q.lines.map(l=><p key={l.id}>{l.name} · 第 {l.version} 版 · {l.spec} · {l.model} · {l.quantity} 张 · {l.cost} 分</p>)}
      <button type="button" className="md-primary" disabled={busy||dirty||blocked}
        onClick={()=>void perform('submitBatch',{quoteId:q.id,lineIds:q.lines.map(l=>l.id),entry})}>
        提交整套模拟生成 · {q.lines.length} 件 · 上限 {q.cap} 分</button>
    </div> : available && <p>
      {line.name} · 第 {line.version} 版 · {line.spec} · {line.quantity} {q?.mode==='text'?'条':'张'} · 上限 {line.cost} 测试积分
      {' '}<button type="button" className="md-primary" disabled={busy||dirty||blocked}
        onClick={()=>void perform('submitGeneration',{quoteId:q!.id,lineId:line.id,entry})}>{q?.mode==='text'?'提交模拟文案':'提交模拟生成'}</button>
    </p>}
    <button type="button" disabled={busy} onClick={()=>void perform()}>刷新任务</button>
    {error && <p role="alert">{error}</p>}
    {blocked && <p role="alert">请检查余额及执行中、待核实的任务。</p>}
    {jobs.slice().sort((a,b)=>b.createdAt-a.createdAt).map(j=>{
      const batch=history.find(h=>h.id===j.quoteId)
      const source=batch?.lines.find(l=>l.id===j.lineId)
      const held=['dispatched','processing','unknown'].includes(j.status)
      const charge=ledger.find(c=>c.jobId===j.id)
      return <article key={j.id} style={{paddingBlock:10,borderBottom:'1px solid #d9e2f2'}}>
        <strong>{source?.name} · 第 {j.version} 版 · {labels[j.status]}</strong>
        {j.reason && <p>{j.reason}</p>}
        {j.status==='queued' && <button type="button" disabled={busy} onClick={()=>void perform('cancelBatchJob',{jobId:j.id})}>取消排队</button>}
        {j.status==='failed' && batch && source && entry==='desk' && !active && !available && q?.status!=='pending' &&
          <button type="button" disabled={busy||dirty} onClick={()=>void perform('quoteGeneration',{
            mode:batch.mode,visualVersion:batch.visualVersion,lines:[source],
          })}>仅此件重新报价</button>}
        {batch?.mode==='batch' && <div>批次 {batch.id}</div>}
        {j.timeline && <small>{j.timeline.map(e=>labels[e.status]+' '+new Date(e.at).toLocaleTimeString('zh-CN')).join(' → ')}</small>}
        <div>任务 {j.id}</div>
        <small>批准行 {j.lineId}</small>
        {j.receiptId && <div>模拟回执 {j.receiptId}</div>}
        {j.status==='unknown' && <div>
          {j.receivedAmount!==undefined && <p role="alert">已收到 {j.results.length} {batch?.mode==='text'?'条':'张'}候选。回执 {j.receivedAmount} 分与批准 {j.cost} 分不符，费用待核实。</p>}
          {j.checks?.at(-1)?.amount===null && <small>未查到回执，稍后再核对。</small>}
          {doc.generation?.canApprove ? <button type="button" disabled={busy}
            onClick={()=>void perform('reconcileGeneration',{jobId:j.id})}>核对模拟回执</button> : '请由预算授权人核对回执'}
        </div>}
        {j.candidateReason && <p>{j.candidateReason} · 仅保留原版本候选</p>}
        {j.status==='succeeded' && j.results.length>0 && <small>生成发起人 {j.actorId}
          {j.visualVersion>0 && ' · 主视觉第 '+j.visualVersion+' 版'}</small>}
        {j.status==='succeeded' && j.results.map((id,i)=>{
          const saved=library.find(e=>e.resultId===id)
          const url='/study/api/projects/'+encodeURIComponent(doc.projectId)+'/studio/desk/results/'+encodeURIComponent(id)
          if (batch?.mode==='text') return <div key={id}>
            <a href={url} download={'模拟文案-'+id+'.txt'}>下载模拟文案建议</a>
          </div>
          return <div key={id} style={{display:'flex',flexWrap:'wrap',alignItems:'center',gap:8,marginBlock:6}}>
            <img src={url} width={84} height={56} alt="隔离测试色卡"/>
            <a href={url} download={'模拟样图-'+id+'.png'}>下载模拟样图 {i+1} · {id}</a>
            {saved ? <small>项目结果库 · 已入库 · 采纳人 {saved.adoptedBy}</small> :
              j.candidateReason==='' && <button type="button" disabled={busy||dirty}
                onClick={()=>void perform('adoptGeneration',{jobId:j.id,resultId:id,itemId:j.itemId,version:j.version})}>
                采纳入库</button>}
          </div>
        })}
        {charge ? <small>流水 {charge.id} · 已扣 {charge.amount} 测试积分</small>
          : held ? <small>尚未扣款，预留 {j.cost} 测试积分</small> : <small>未扣款，未占额</small>}
      </article>
    })}
  </>
  return entry==='studio' ? <details className="md-jobs"
    style={{flex:'0 0 auto',maxHeight:'45%',overflow:'auto',padding:10,overflowWrap:'anywhere'}}>
    <summary>{doc.project.name} · 已批准的模拟生成与任务 · 仅限隔离测试</summary>
    {content}
  </details> : <section className="md-jobs" style={{marginTop:12}}>{content}</section>
}

export {labels as jobStatusLabels, type Job, type Charge}
