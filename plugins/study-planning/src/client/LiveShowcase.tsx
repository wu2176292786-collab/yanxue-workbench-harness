import { useEffect, useRef, useState } from 'react'
import {
  batchEstimate, batchPriceFromCatalog, credits, generationFence, liveDeck, localAction, pageLabels, progressDelay,
  showcaseProgress, type LiveDeck, type LocalAction,
} from './showcase-live.ts'
import { showcaseConflict } from './proposal-deck.ts'

const api='/study-deck/api/showcase'

export function LiveShowcase({initial}:{initial:LiveDeck}) {
  const {project,artifact,version}=initial
  const params=new URLSearchParams({project,artifact,version})
  const [deck,setDeck]=useState(initial)
  const [page,setPage]=useState(1)
  const [busy,setBusy]=useState(false)
  const [failures,setFailures]=useState(0)
  const [hasBatch,setHasBatch]=useState(!!initial.batch)
  const [conflict,setConflict]=useState('')
  const [quote,setQuote]=useState<{key:string;price:number}>()
  const [quoteAttempt,setQuoteAttempt]=useState(0)
  const [quoteFailed,setQuoteFailed]=useState(false)
  const [seen,setSeen]=useState<string[]>([])
  const pending=useRef<AbortController|null>(null)
  const fence=useRef<ReturnType<typeof generationFence>>(null)
  const progress=showcaseProgress(deck)
  const batch=deck.batch
  const p=deck.pages[page-1]
  const redo=localAction(deck,page,'redo')
  // Re-query the current price for a new candidate rather than reusing
  // a quote from when the whole deck began rendering.
  const quoteKey=redo ? [page,p.attempt,p.decisionVersion,p.candidate!.sha].join(':') : 'batch'
  const unitPrice=quote?.key===quoteKey ? quote.price : undefined
  const officialEstimate=unitPrice&&batch ? unitPrice*batch.queued : undefined
  const estimate=batchEstimate(deck)??(Number.isSafeInteger(officialEstimate)?officialEstimate:undefined)
  const unconfirmed=!!fence.current
  const locked=busy || !!failures || !!conflict || unconfirmed
  // A temporarily unavailable gateway can omit batch capabilities. Do not
  // silently switch a running batch to a new, billable per-page request.
  const unavailable=hasBatch && !batch && !deck.exported
  const delay=progressDelay(deck,failures,unconfirmed||unavailable)

  useEffect(()=>()=>{pending.current?.abort();pending.current=null},[])
  const batchOn=!!batch && !deck.exported
  useEffect(()=>{
    if (!batchOn) return
    const abort=new AbortController()
    setQuoteFailed(false)
    setQuote(undefined)
    void fetch('/__yx/credits/pricing',{credentials:'same-origin',cache:'no-store',redirect:'error',signal:abort.signal})
      .then(async response=>{
        if(!response.ok)throw Error()
        const price=batchPriceFromCatalog(await response.json())
        if(price===undefined)throw Error()
        if(!abort.signal.aborted)setQuote({key:quoteKey,price})
      }).catch(()=>{if(!abort.signal.aborted)setQuoteFailed(true)})
    return ()=>abort.abort()
  },[batchOn,quoteAttempt,quoteKey])
  useEffect(()=>{
    if (busy || conflict || delay===null) return
    // The server owns the queue, even after this tab closes. Never replay a
    // POST on a timer, on reconnect, or when reopening the same presentation.
    const timer=window.setTimeout(()=>void update(),delay)
    return ()=>window.clearTimeout(timer)
  },[busy,conflict,delay,deck,failures])

  async function update(action?:LocalAction) {
    if (pending.current || (locked && action)) return
    if (unavailable && action==='generate' || action==='batch' && estimate===undefined) return
    if (action==='redo' && (unitPrice===undefined || !sourceSeen || !candidateSeen)) return
    const command=action && localAction(deck,page,action)
    if (action && !command) return
    if (action) fence.current=generationFence(deck,page,action)
    const controller=new AbortController()
    pending.current=controller
    const timeout=window.setTimeout(()=>controller.abort(),30000)
    setBusy(true)
    try {
      const response=await fetch(api+'?'+params,{method:command?'POST':'GET',
        ...(command?{body:JSON.stringify(command),headers:{'content-type':'application/json'}}:{}),
        credentials:'same-origin',cache:'no-store',redirect:'error',signal:controller.signal})
      const body=await response.json()
      if (pending.current!==controller) return
      if (response.status===409 || (response.status===503 && body?.code==='showcase_not_dispatched')) {
        // Rejected by the host before dispatch. Re-read before any new action.
        if (command) fence.current=null
        setConflict(showcaseConflict(body))
        return
      }
      const next=response.ok && liveDeck(body,initial)
      if (!next) throw Error()
      if (fence.current && !fence.current(next)) fence.current=null
      if (next.batch) setHasBatch(true)
      setDeck(next);setFailures(0);setConflict('')
    } catch { if (pending.current===controller) setFailures(n=>n+1) }
    finally {
      window.clearTimeout(timeout)
      if (pending.current===controller) {pending.current=null;setBusy(false)}
    }
  }

  const key=(which:string,sha:string)=>[page,p.attempt,which,sha].join(':')
  function preview(which:'source'|'candidate',sha:string) {
    const id=key(which,sha)
    const label=which==='source'?'原页':'美化候选'
    const src=api+'/page?'+params+'&mode=live&page='+page+'&which='+which+'&sha='+sha
    return <figure key={id} style={{margin:0}}><figcaption>{label}</figcaption>
      <a href={src} target="_blank" rel="noopener noreferrer" aria-label={'放大查看第 '+page+' 页'+label}>
        <img alt={'第 '+page+' 页'+label} style={{width:'100%'}} src={src}
          onLoad={()=>setSeen(s=>s.includes(id)?s:[...s,id])}
          onError={()=>setSeen(s=>s.filter(x=>x!==id))} />
      </a></figure>
  }
  const sourceSeen=p.sourceSha&&seen.includes(key('source',p.sourceSha))
  const candidateSeen=p.candidate&&seen.includes(key('candidate',p.candidate.sha))
  const nextReview=[...deck.pages.slice(page),...deck.pages.slice(0,page-1)]
    .find(row=>row.state==='review'||row.state==='blocked')
  const edition=progress.allEnhanced?'全套美化放映版':progress.adopted?'混合放映版（含原页）':'放映版（全部保留原页）'
  return <section className="sp-card" aria-label="放映版制作">
    <div className="sp-day-head"><h4>制作放映版 · {deck.pageCount} 页</h4>
      <button type="button" className="sp-btn small" disabled={busy} onClick={()=>void update()}>只查询进度</button></div>
    {conflict ? <p role="alert">{conflict}</p> : failures ? <p role="alert">暂时无法核对进度，正在重新查询。不会自动重复提交。</p> :
      unconfirmed&&!busy&&<p role="alert">还没收到这次提交的结果，正在查询。请勿重复提交。</p>}
    {unavailable&&<p role="status">整套美化暂不可用，正在重新查询。已完成的页面仍可核对。</p>}
    {!deck.exported&&<p>按成功生成的图片张数扣积分。核对后另存放映版，保留可编辑原稿。</p>}
    {batch&&localAction(deck,page,'batch')&&
      <div className="sp-callout" style={{flexWrap:'wrap'}}>
        <span>本次逐页生成 {batch.queued} 张{estimate!==undefined?'，按当前单价预计 '+credits(estimate)+' 积分':'，暂未取得当前单价'}。</span>
        <button type="button" className="sp-btn primary" disabled={locked || estimate===undefined} onClick={()=>void update('batch')}>
          {batch.queued===deck.pageCount?'一键美化整套 PPT':'继续美化未生成的 '+batch.queued+' 页'}
        </button>
        {quoteFailed&&estimate===undefined&&<button type="button" className="sp-btn small" onClick={()=>setQuoteAttempt(n=>n+1)}>重新查询积分单价</button>}
      </div>}
    {batch&&!deck.exported&&<>
      <div role="status">
        {batch.state==='running'?'正在逐页美化':batch.state==='waiting'?'正在核对出图结果':
          batch.state==='blocked'?'部分页面需要处理':'处理进度'}：{batch.completed} / {batch.total} 页已处理
        {batch.active>0?' · 生成中 '+batch.active+' 页':''}
        {batch.queued>0?' · 未开始 '+batch.queued+' 页':''}
        {batch.failed>0?' · 失败 '+batch.failed+' 页':''}
        {batch.uncertain>0?' · 结果未确认 '+batch.uncertain+' 页':''}
        <progress aria-label="已处理页数" value={batch.completed} max={batch.total} style={{display:'block',width:'100%',accentColor:'var(--sp-accent)'}} />
      </div>
      {batch.uncertain>0&&<p className="sp-callout warn">正在查询未确认的页面，不会重复生图。请稍后查看。</p>}
    </>}
    <p>已采用美化图 {progress.adopted} 页 · 保留原页 {progress.original} 页 · 待核对 {progress.remaining} 页</p>
    <div className="sp-row-actions" style={{justifyContent:'flex-start'}}>
      <label>核对页面 <select value={page} style={{maxWidth:'100%'}} onChange={e=>setPage(Number(e.target.value))}>
        {deck.pages.map(row=><option key={row.number} value={row.number}>第 {row.number} 页 · {
          row.state==='ready'&&batch?.state==='running'?'排队中':row.canRetry&&row.state==='blocked'?'可重试':pageLabels[row.state]
        }</option>)}
      </select></label>
      {nextReview&&<button type="button" className="sp-btn small" onClick={()=>setPage(nextReview.number)}>下一处待核对 · 第 {nextReview.number} 页</button>}
    </div>
    {!unavailable&&(localAction(deck,page,'generate')||localAction(deck,page,'retry'))&&p.maxCostMinor!==undefined&&
      <p>本页生成 1 张，预计最多 {credits(p.maxCostMinor)} 积分。</p>}
    <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(240px,100%),1fr))',gap:12}}>
      {p.sourceSha&&preview('source',p.sourceSha)}
      {p.candidate&&preview('candidate',p.candidate.sha)}
    </div>
    {p.candidate?.verdict.state==='blocked'&&<p role="alert">候选页未通过核对，不能采用。请检查原页。</p>}
    {p.candidate?.verdict.findings.map((f,i)=><p key={i}>{f}</p>)}
    {redo&&<div className="sp-callout" style={{flexWrap:'wrap'}}>
      <span>文字或数字有误？按原稿重做会替换当前候选，原页保留。
        {unitPrice!==undefined?'成功生成 1 张，按当前单价另扣 '+credits(unitPrice)+' 积分。':'成功生成另按 1 张计费，暂未取得当前单价。'}
      </span>
      <button type="button" className="sp-btn small" disabled={locked||unitPrice===undefined||!sourceSeen||!candidateSeen}
        onClick={()=>void update('redo')}>只重做第 {page} 页</button>
      {quoteFailed&&unitPrice===undefined&&<button type="button" className="sp-btn small" onClick={()=>setQuoteAttempt(n=>n+1)}>重新查询积分单价</button>}
    </div>}
    {p.decision&&<p>当前选择：{p.decision.picked==='source'?'保留原页':'采用美化图'}</p>}
    <div className="sp-row-actions">
      {!unavailable&&localAction(deck,page,'generate')&&<button type="button" className="sp-btn small" disabled={locked}
        onClick={()=>void update('generate')}>生成第 {page} 页</button>}
      {localAction(deck,page,'retry')&&<button type="button" className="sp-btn small" disabled={locked}
        onClick={()=>void update('retry')}>仅重试第 {page} 页（1 张）</button>}
      {localAction(deck,page,'source')&&<button type="button" className="sp-btn small" disabled={locked||!sourceSeen}
        onClick={()=>void update('source')}>已核对，保留原页</button>}
      {localAction(deck,page,'candidate')&&<button type="button" className="sp-btn small"
        disabled={locked||!sourceSeen||!candidateSeen}
        onClick={()=>void update('candidate')}>已核对，采用候选</button>}
      {deck.exported?<a className="sp-btn primary" href={api+'/download?'+params+'&mode=live'} download>下载{edition} PPTX</a>:
        <button type="button" className="sp-btn small" disabled={locked||!localAction(deck,page,'export')}
          onClick={()=>void update('export')}>{progress.remaining?'全部核对后合成放映版':'合成'+edition}</button>}
    </div>
  </section>
}
