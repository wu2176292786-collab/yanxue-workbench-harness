import { useEffect, useRef, useState } from 'react'
import { credits, liveDeck, localAction, pageLabels, type LiveDeck, type LocalAction } from './showcase-live.ts'

export function LiveShowcase({initial}:{initial:LiveDeck}) {
  const {project,artifact,version}=initial
  const params=new URLSearchParams({project,artifact,version})
  const api='/study-deck/api/showcase'
  const [deck,setDeck]=useState(initial)
  const [page,setPage]=useState(1)
  const [busy,setBusy]=useState(false)
  const [failed,setFailed]=useState(false)
  const [now,setNow]=useState(()=>Date.now())
  const [seen,setSeen]=useState<string[]>([])
  const pending=useRef<AbortController|null>(null)
  const p=deck.pages[page-1]
  const q=p.quote
  const expired=q && q.expiresAt*1000<=now
  useEffect(()=>{
    if (!q) return
    setNow(Date.now())
    const timer=window.setInterval(()=>setNow(Date.now()),1000)
    return ()=>window.clearInterval(timer)
  },[q])
  useEffect(()=>()=>pending.current?.abort(),[])
  async function update(action?:LocalAction) {
    if (pending.current || (failed && action)) return
    const command=action && localAction(deck,page,action)
    if (action && !command) return
    const controller=new AbortController()
    pending.current=controller
    setBusy(true)
    try {
      const response=await fetch(api+'?'+params,{method:command?'POST':'GET',
        ...(command?{body:JSON.stringify(command),headers:{'content-type':'application/json'}}:{}),
        credentials:'same-origin',cache:'no-store',redirect:'error',signal:controller.signal})
      const next=response.ok && liveDeck(await response.json(),initial)
      if (!next) throw Error()
      if (!controller.signal.aborted) {setDeck(next);setNow(Date.now());setFailed(false)}
    } catch { if (!controller.signal.aborted) setFailed(true) }
    finally {pending.current=null;if (!controller.signal.aborted) setBusy(false)}
  }
  const status=expired?pageLabels.expired:pageLabels[p.state]
  const key=(which:string,sha:string)=>[page,p.attempt,which,sha].join(':')
  function preview(which:'source'|'candidate',sha:string) {
    const id=key(which,sha)
    const label=which==='source'?'原页':'候选'
    return <figure key={id} style={{margin:0}}><figcaption>{label}</figcaption>
      <img alt={'第 '+page+' 页'+label} style={{width:'100%'}}
        src={api+'/page?'+params+'&mode=live&page='+page+'&which='+which+'&sha='+sha}
        onLoad={()=>setSeen(s=>s.includes(id)?s:[...s,id])}
        onError={()=>setSeen(s=>s.filter(x=>x!==id))} /></figure>
  }
  const sourceSeen=p.sourceSha&&seen.includes(key('source',p.sourceSha))
  return <section className="sp-card" aria-label="放映版制作">
    <div className="sp-day-head"><h4>制作放映版</h4>
      <button type="button" className="sp-btn small" disabled={busy} onClick={()=>void update()}>只查询进度</button></div>
    {failed ? <p role="alert">无法核对最新状态。请先查询进度，不要重复提交。若稿件已更新，请刷新展播。</p> : <>
      <p>每页单独核价，只有在工作台管理页批准后才会制作。保留原页不产生新的制作费。</p>
      <label>核对页面 <select value={page} disabled={busy} onChange={e=>setPage(Number(e.target.value))}>
        {deck.pages.map(row=><option key={row.number} value={row.number}>第 {row.number} 页 · {pageLabels[row.state]}</option>)}
      </select></label>
      <p role="status">第 {page} 页 · {status}</p>
      {q&&!expired&&!busy&&<p>本页 1 张 · {q.model} · 本次最多 {credits(q.maxCostMinor)} 积分。
        <a className="sp-btn small" href={q.managementPath} target="_blank" rel="noopener noreferrer"
          onClick={e=>{if (Date.now()>=q.expiresAt*1000) {e.preventDefault();setNow(Date.now())}}}>去管理页核对费用</a>
        返回后请点“只查询进度”。</p>}
      {expired&&<p>请先查询进度，核实是否已提交。</p>}
      <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(180px,1fr))',gap:12}}>
        {p.sourceSha&&preview('source',p.sourceSha)}
        {p.candidate&&preview('candidate',p.candidate.sha)}
      </div>
      {p.candidate?.verdict.state==='blocked'&&<p role="alert">候选页未通过核对，不能采用。请检查原页。</p>}
      {p.candidate?.verdict.findings.map((f,i)=><p key={i}>{f}</p>)}
      {p.decision&&<p>当前选择：{p.decision.picked==='source'?'保留原页':'采用候选'}</p>}
      <div className="sp-row-actions">
        {localAction(deck,page,'prepare')&&<button type="button" className="sp-btn small" disabled={busy}
          onClick={()=>void update('prepare')}>查看本页费用</button>}
        {localAction(deck,page,'source')&&<button type="button" className="sp-btn small" disabled={busy||!sourceSeen}
          onClick={()=>void update('source')}>已核对，保留原页</button>}
        {localAction(deck,page,'candidate')&&<button type="button" className="sp-btn small"
          disabled={busy||!sourceSeen||!seen.includes(key('candidate',p.candidate!.sha))}
          onClick={()=>void update('candidate')}>已核对，采用候选</button>}
        {deck.exported?<a className="sp-btn small" href={api+'/download?'+params+'&mode=live'} download>下载放映版 PPTX</a>:
          <button type="button" className="sp-btn small" disabled={busy||!localAction(deck,page,'export')}
            onClick={()=>void update('export')}>全部核对后合成放映版</button>}
      </div>
    </>}
  </section>
}
