import { useState } from 'react'
import type { DeskContextValue } from './context.tsx'
import { quotes } from './quotes.ts'

interface Job {
  id:string
  quoteId:string
  lineId:string
  itemId:string|null
  version:number
  status:'succeeded'|'unknown'
  results:string[]
  receiptId?:string
  cost:number
}
interface Charge {id:string; jobId:string; amount:number}

type Props = Pick<DeskContextValue,'doc'|'run'|'reload'> & {entry:'desk'|'studio'; dirty?:boolean}

export function GenerationJobs({doc,run,reload,entry,dirty}:Props) {
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const history=quotes(doc.state)
  const q=history.at(-1)
  const jobs=(doc.state.jobs ?? []) as Job[]
  const ledger=(doc.state.testLedger ?? []) as Charge[]
  const line=q?.status==='approved' && q.mode!=='batch' ? q.lines[0] : undefined
  const available=line && !jobs.some(j=>j.lineId===line.id)
  const blocked=available && jobs.some(j=>j.itemId===line.itemId && j.status==='unknown')
  if (!doc.generation?.canQuote || (!jobs.length && !available)) return null

  const perform=async (submit:boolean)=>{
    setBusy(true)
    setError('')
    try {
      if (submit && q && line) await run('submitGeneration',{quoteId:q.id,lineId:line.id,entry})
      else await reload()
    } catch (err) {
      setError((err instanceof Error ? err.message : '连接中断')+'。请先刷新任务核对结果。')
    } finally {setBusy(false)}
  }
  const content=<>
    {available && <p>
      {line.name} · 第 {line.version} 版 · {line.spec} · {line.quantity} 张 · 上限 {line.cost} 测试积分
      {' '}<button type="button" className="md-primary" disabled={busy||dirty||blocked}
        onClick={()=>void perform(true)}>提交模拟生成</button>
    </p>}
    <button type="button" disabled={busy} onClick={()=>void perform(false)}>刷新任务</button>
    {error && <p role="alert">{error}</p>}
    {jobs.slice().reverse().map(j=>{
      const source=history.find(h=>h.id===j.quoteId)?.lines.find(l=>l.id===j.lineId)
      const charge=ledger.find(c=>c.jobId===j.id)
      return <article key={j.id} style={{paddingBlock:10,borderBottom:'1px solid #d9e2f2'}}>
        <strong>{source?.name} · 第 {j.version} 版 · {j.status==='unknown'?'待核实，禁止重发':'模拟完成'}</strong>
        <div>任务 {j.id}</div>
        <small>批准行 {j.lineId}</small>
        {j.receiptId && <div>模拟回执 {j.receiptId}</div>}
        {j.results.map((id,i)=>{
          const url='/study/api/projects/'+encodeURIComponent(doc.projectId)+'/studio/desk/results/'+encodeURIComponent(id)
          return <div key={id} style={{display:'flex',alignItems:'center',gap:8,marginBlock:6}}>
            <img src={url} width={84} height={56} alt="隔离测试色卡"/>
            <a href={url} download={'模拟样图-'+id+'.png'}>下载模拟样图 {i+1} · {id}</a>
          </div>
        })}
        {charge ? <small>流水 {charge.id} · 已扣 {charge.amount} 测试积分</small>
          : <small>尚未扣款，预留 {j.cost} 测试积分</small>}
      </article>
    })}
  </>
  return entry==='studio' ? <details className="md-jobs"
    style={{flex:'0 0 auto',maxHeight:'45%',overflow:'auto',padding:10,overflowWrap:'anywhere'}}>
    <summary>{doc.project.name} · 已批准的模拟生成与任务 · 仅限隔离测试</summary>
    {content}
  </details> : <section className="md-jobs" style={{marginTop:12}}>{content}</section>
}
