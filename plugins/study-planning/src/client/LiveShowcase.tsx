import { useEffect, useRef, useState } from 'react'
import {
  batchEstimate, batchPriceFromCatalog, credits, generationFence, liveDeck, localAction, pageLabels, progressDelay,
  checkLabels, reviewDetails, reviewLevel, reviewQueue, reviewTarget, reviewTitles, showcaseProgress,
  type LiveDeck, type LivePage, type LocalAction, type ReviewCheck,
} from './showcase-live.ts'
import { showcaseConflict } from './proposal-deck.ts'

const api='/study-deck/api/showcase'

// Emphasize the differing span only; never fabricate a character on the
// shorter side of an insertion or deletion. Iterate by Unicode code point.
function highlight(text:string,other?:string) {
  if (!other || text===other) return text
  const a=Array.from(text),b=Array.from(other)
  const n=Math.min(a.length,b.length)
  let start=0,end=0
  while(start<n&&a[start]===b[start]) start++
  while(end<n-start&&a[a.length-end-1]===b[b.length-end-1]) end++
  if (start+end===a.length) return text
  return <>{a.slice(0,start).join('')}<mark style={{fontWeight:700,background:'#ffdf9c',color:'#73240c'}}>
    {a.slice(start,a.length-end).join('')}</mark>{a.slice(a.length-end).join('')}</>
}

function CheckRows({checks}:{checks:ReviewCheck[]}) {
  return <>{checks.map((c,i)=>c.kind==='text'&&c.status==='uncertain'&&!c.expected ?
    <strong key={i}>请对照原页核实文字和版式。</strong>:
    <div key={i} style={{overflowWrap:'anywhere',paddingBlock:3}}>
      <strong>{checkLabels[c.kind]} · {c.status==='changed'?'疑似变动':c.status==='uncertain'?'未能核实':
        c.status==='protected'?'已沿用原稿':'识别一致'}</strong>
      <div>原稿：{c.expected ? highlight(c.expected,c.status==='changed'?c.observed:undefined) : '请查看原页'}</div>
      {(c.status==='changed'||c.status==='uncertain')&&
        <div>美化后：{c.observed ? highlight(c.observed,c.status==='changed'?c.expected:undefined) : '未能读清，请放大核对'}</div>}
    </div>)}</>
}

function ReviewNotes({row}:{row:LivePage}) {
  if (!row.candidate) return null
  const {verdict}=row.candidate
  const details=reviewDetails(row)
  const blocked=verdict.state==='blocked'
  const verified=[...details.protected,...details.matched]
  return <div style={{display:'grid',gap:6}}>
    {blocked&&<p role="alert" style={{color:'var(--sp-red)'}}>这张图不能采用。请保留原页，或在可重做时重新生成。</p>}
    {!!details.warnings.length&&<div className="sp-callout warn" style={{display:'block',maxHeight:200,overflowY:'auto'}}>
      <CheckRows checks={details.warnings}/>
    </div>}
    {!verdict.checks?.length&&!blocked&&<p className="sp-callout warn">本页未完成自动比对。请核对日期、人数、金额和安全提示。</p>}
    {verdict.findings.map((f,i)=><p className={blocked?'sp-form-error':'sp-muted'} key={i} style={{overflowWrap:'anywhere'}}>{f}</p>)}
    {!!verified.length&&<details>
      <summary style={{cursor:'pointer'}}>沿用原稿 {details.protected.length} 项 · 识别一致 {details.matched.length} 项，仍需核对整页</summary>
      <CheckRows checks={verified}/>
    </details>}
  </div>
}

export function LiveShowcase({initial,entry=false}:{initial:LiveDeck;entry?:boolean}) {
  const {project,artifact,version}=initial
  const params=new URLSearchParams({project,artifact,version})
  const [deck,setDeck]=useState(initial)
  const [selected,setPage]=useState<number>()
  const page=reviewTarget(deck,selected)
  const download=useRef<HTMLAnchorElement>(null)
  const requestedDownload=useRef(false)
  const [busy,setBusy]=useState(false)
  const [failures,setFailures]=useState(0)
  const [hasBatch,setHasBatch]=useState(!!initial.batch)
  const [conflict,setConflict]=useState('')
  const [quote,setQuote]=useState<{key:string;price:number}>()
  const [quoteAttempt,setQuoteAttempt]=useState(0)
  const [quoteFailed,setQuoteFailed]=useState(false)
  const [seen,setSeen]=useState<string[]>([])
  const [failedImages,setFailedImages]=useState<string[]>([])
  const [reloadImages,setReloadImages]=useState(0)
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
  useEffect(()=>{
    if(!deck.exported || !requestedDownload.current || !download.current)return
    // Only an explicit, successful export starts the download. Mounting a
    // saved deck, reconnecting or polling must never start one.
    requestedDownload.current=false
    download.current.click()
  },[deck.exported])
  const canGenerate=!unavailable && !!localAction(deck,page,'generate') && !(entry&&batch)
  const canRetry=!!localAction(deck,page,'retry')
  const singlePrice=p.maxCostMinor??unitPrice
  const needsQuote=!!redo || ((canGenerate||canRetry) && p.maxCostMinor===undefined) ||
    (!!localAction(deck,page,'batch') && batchEstimate(deck)===undefined)
  useEffect(()=>{
    if (!needsQuote) return
    const abort=new AbortController()
    const timeout=window.setTimeout(()=>{abort.abort();setQuoteFailed(true)},12000)
    setQuoteFailed(false)
    setQuote(undefined)
    void fetch('/__yx/credits/pricing',{credentials:'same-origin',cache:'no-store',redirect:'error',signal:abort.signal})
      .then(async response=>{
        if(!response.ok)throw Error()
        const price=batchPriceFromCatalog(await response.json())
        if(price===undefined)throw Error()
        if(!abort.signal.aborted)setQuote({key:quoteKey,price})
      }).catch(()=>{if(!abort.signal.aborted)setQuoteFailed(true)})
      .finally(()=>window.clearTimeout(timeout))
    return ()=>{window.clearTimeout(timeout);abort.abort()}
  },[needsQuote,quoteAttempt,quoteKey])
  useEffect(()=>{
    if (busy || conflict || delay===null) return
    // The server owns the queue, even after this tab closes. Never replay a
    // POST on a timer, on reconnect, or when reopening the same presentation.
    const timer=window.setTimeout(()=>void update(),delay)
    return ()=>window.clearTimeout(timer)
  },[busy,conflict,delay,deck,failures])

  async function update(action?:LocalAction) {
    if (pending.current || (locked && action)) return
    if (action==='batch' && estimate===undefined) return
    if (action==='generate' && (!canGenerate || singlePrice===undefined)) return
    if (action==='redo' && (unitPrice===undefined || !sourceSeen || !candidateSeen)) return
    if (action==='candidate' && (!sourceSeen || !candidateSeen) || action==='source' && !sourceSeen) return
    if (action==='retry' && singlePrice===undefined) return
    const command=action && localAction(deck,page,action)
    if (action && !command) return
    if (action==='redo'||action==='retry'||action==='generate') setPage(page)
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
      if(action==='export' && next.exported)requestedDownload.current=true
      // Choose the next page only after the decision is stored, not at click
      // time. Never change a user's selected page during a background refresh.
      if((action==='candidate'||action==='source')&&next.pages[page-1].state==='accepted'){
        setPage(current=>current!==undefined && current!==page ? current :
          next.pages.every(row=>row.state==='accepted') ? page : undefined)
      }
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
    return <figure key={id+':'+reloadImages} style={{margin:0,minWidth:0}}><figcaption>{label} · 点击放大</figcaption>
      <a href={src} onClick={()=>setPage(page)} target="_blank" rel="noopener noreferrer" aria-label={'放大查看第 '+page+' 页'+label}>
        <img alt={'第 '+page+' 页'+label} style={{width:'100%',display:'block',borderRadius:8,aspectRatio:'16 / 9',objectFit:'contain',border:'1px solid var(--sp-line)'}} src={src}
          onLoad={()=>{setSeen(s=>s.includes(id)?s:[...s,id]);setFailedImages(s=>s.filter(x=>x!==id))}}
          onError={()=>{setSeen(s=>s.filter(x=>x!==id));setFailedImages(s=>s.includes(id)?s:[...s,id])}} />
      </a></figure>
  }
  const sourceSeen=p.sourceSha&&seen.includes(key('source',p.sourceSha))
  const candidateSeen=p.candidate&&seen.includes(key('candidate',p.candidate.sha))
  const {groups,ordered}=reviewQueue(deck)
  const nextReview=ordered.find(row=>row.number!==page)
  const imageFailed=!!(p.sourceSha&&failedImages.includes(key('source',p.sourceSha)) ||
    p.candidate&&failedImages.includes(key('candidate',p.candidate.sha)))
  const edition=progress.allEnhanced?'全套美化放映版':progress.adopted?'混合放映版（含原页）':'放映版（全部保留原页）'
  const untouched=entry&&batch?.state==='idle'&&batch.queued===deck.pageCount
  const summary=<span>已采用美化图 {progress.adopted} 页 · 保留原页 {progress.original} 页</span>
  const downloadLink=<a ref={download} className="sp-btn primary" href={api+'/download?'+params+'&mode=live'} download>下载{edition} PPTX</a>
  const batchStart=batch&&localAction(deck,page,'batch')&&
    <div className="sp-callout" style={{flexWrap:'wrap'}}>
      <div>
        <strong>{batch.queued} 页{estimate!==undefined?' · 预计 '+credits(estimate)+' 积分' :quoteFailed?' · 暂未取得当前单价':' · 正在查询预计积分…'}</strong>
        <p>按成功生成的图片张数扣积分，另存放映版，保留可编辑原稿。</p>
      </div>
      <button type="button" className="sp-btn primary" disabled={locked || estimate===undefined} onClick={()=>void update('batch')}>
        {batch.queued===deck.pageCount?(entry?'美化整套 PPT':'一键美化整套 PPT'):'继续美化未生成的 '+batch.queued+' 页'}
      </button>
      {quoteFailed&&estimate===undefined&&<button type="button" className="sp-btn small" onClick={()=>setQuoteAttempt(n=>n+1)}>重新查询积分单价</button>}
    </div>
  if(entry&&deck.exported)return <div className="sp-callout" style={{flexWrap:'wrap'}}>{summary}{downloadLink}</div>
  if(untouched&&(!unconfirmed||busy)&&!failures&&!conflict)return <>{batchStart}</>
  return <section className="sp-card" aria-label="放映版制作" style={{display:'grid',gridTemplateColumns:'minmax(0,1fr)',gap:10}}>
    <div className="sp-day-head"><h4>制作放映版 · {deck.pageCount} 页</h4>
      <button type="button" className="sp-btn small" disabled={busy} onClick={()=>void update()}>只查询进度</button></div>
    {conflict ? <p role="alert">{conflict}</p> : failures ? <p role="alert">暂时无法核对进度，正在重新查询。不会自动重复提交。</p> :
      unconfirmed&&!busy&&<p role="alert">还没收到这次提交的结果，正在查询。请勿重复提交。</p>}
    {unavailable&&<p role="status">整套美化暂不可用，正在重新查询。已完成的页面仍可核对。</p>}
    {batchStart}
    {entry&&!batch&&!deck.exported&&!unavailable&&<p className="sp-muted">当前仅支持单页美化，暂未开启整套美化。</p>}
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
    <p aria-live="polite">{summary} · 未确认 {progress.remaining} 页</p>
    {!deck.exported&&ordered.length>0&&<div role="group" aria-label="按风险核对页面" style={{display:'grid',gap:6}}>
      {(['changed','uncertain','failed','inspect'] as const).map(level=>{
        const rows=groups[level]
        if(!rows.length)return null
        const color=level==='changed'||level==='failed'?'red':level==='uncertain'?'orange':'blue'
        return <div key={level} style={{display:'flex',alignItems:'center',gap:6,minWidth:0}}>
          <span className={'sp-chip '+color} style={{flexShrink:0}}>{reviewTitles[level]} {rows.length} 页</span>
          <div style={{display:'flex',gap:4,overflowX:'auto',padding:'2px 3px'}}>
            {rows.map(row=><button key={row.number} type="button" aria-pressed={row.number===page}
              aria-label={'第 '+row.number+' 页 · '+reviewTitles[level]} className={'sp-btn small'+(row.number===page?' primary':'')}
              onClick={()=>setPage(row.number)}>{row.number}</button>)}
          </div>
        </div>
      })}
    </div>}
    <div className="sp-row-actions" style={{justifyContent:'flex-start',alignItems:'center'}}>
      <label style={{minWidth:0}}>核对页面 <select value={page} style={{maxWidth:'100%'}} onChange={e=>setPage(Number(e.target.value))}>
        {deck.pages.map(row=>{
          const level=reviewLevel(row)
          return <option key={row.number} value={row.number}>第 {row.number} 页 · {
            row.state==='ready'&&batch?.state==='running'?'排队中':row.canRetry&&row.state==='blocked'?'可重试':
            level?reviewTitles[level]:pageLabels[row.state]
          }</option>
        })}
      </select></label>
      {nextReview&&<button type="button" className="sp-btn small" onClick={()=>setPage(nextReview.number)}>下一处待核对 · 第 {nextReview.number} 页</button>}
    </div>
    {p.state==='blocked'&&!deck.exported&&<div className="sp-callout warn" style={{flexWrap:'wrap',alignItems:'center'}}>
      <div>
        <strong>第 {page} 页未生成</strong>
        <p>{canRetry
          ? singlePrice!==undefined?'可重新生成本页。预计 '+credits(singlePrice)+' 积分，成功后扣除。':
            quoteFailed?'可重新生成本页，暂未取得当前单价。':'可重新生成本页，正在查询预计积分…'
          : batch?.state==='running'||batch?.state==='waiting'?'还有页面在生成或核对回执，当前不能重新生成。'
          : p.attempt>=3?'本页已达生成次数上限，可以核对并保留原页。':'当前不能重新生成，可以核对并保留原页。'}</p>
      </div>
      {canRetry&&<button type="button" className="sp-btn primary" disabled={locked||singlePrice===undefined}
        aria-label={'重新生成第 '+page+' 页（1 张）'} onClick={()=>void update('retry')}>重新生成</button>}
      {canRetry&&quoteFailed&&singlePrice===undefined&&<button type="button" className="sp-btn small"
        onClick={()=>setQuoteAttempt(n=>n+1)}>重新查询积分单价</button>}
    </div>}
    {canGenerate&&<div>
      {singlePrice!==undefined?'本页生成 1 张，预计 '+credits(singlePrice)+' 积分，成功后扣除。':
        quoteFailed?'暂未取得当前单价。':'正在查询单页预计积分…'}
      {quoteFailed&&singlePrice===undefined&&<button type="button" className="sp-btn small" onClick={()=>setQuoteAttempt(n=>n+1)}>重新查询积分单价</button>}
    </div>}
    <div aria-label="原页与美化图对照" style={{display:'grid',gridTemplateColumns:p.candidate?'repeat(2,minmax(0,1fr))':'1fr',gap:10}}>
      {p.sourceSha&&preview('source',p.sourceSha)}
      {p.candidate&&preview('candidate',p.candidate.sha)}
    </div>
    {imageFailed&&<div role="alert" className="sp-callout warn">图片没有加载完整，请重新查看。
      <button type="button" className="sp-btn small" onClick={()=>{setSeen([]);setFailedImages([]);setReloadImages(n=>n+1)}}>重新加载图片</button>
    </div>}
    <ReviewNotes key={'notes:'+page+':'+p.attempt} row={p}/>
    {redo&&<div key={'redo:'+page+':'+p.attempt} className="sp-callout" style={{flexWrap:'wrap'}}>
      <span>文字或数字有误？按原稿重做会替换当前候选，原页保留。
        {unitPrice!==undefined?'成功生成 1 张，按当前单价另扣 '+credits(unitPrice)+' 积分。':'成功生成另按 1 张计费，暂未取得当前单价。'}
      </span>
      <button type="button" className="sp-btn small" disabled={locked||unitPrice===undefined||!sourceSeen||!candidateSeen}
        onClick={()=>void update('redo')}>只重做第 {page} 页</button>
      {quoteFailed&&unitPrice===undefined&&<button type="button" className="sp-btn small" onClick={()=>setQuoteAttempt(n=>n+1)}>重新查询积分单价</button>}
    </div>}
    {p.decision&&<p>当前选择：{p.decision.picked==='source'?'保留原页':'采用美化图'}</p>}
    <div key={page+':'+p.attempt} className="sp-row-actions">
      {canGenerate&&<button type="button" className="sp-btn small" disabled={locked||singlePrice===undefined}
        onClick={()=>void update('generate')}>生成第 {page} 页</button>}
      {localAction(deck,page,'source')&&<button type="button" className="sp-btn small" disabled={locked||!sourceSeen}
        onClick={()=>void update('source')}>已核对，保留原页</button>}
      {localAction(deck,page,'candidate')&&<button type="button" className="sp-btn small"
        disabled={locked||!sourceSeen||!candidateSeen}
        onClick={()=>void update('candidate')}>已核对，采用候选</button>}
    </div>
    {deck.exported?<div className="sp-callout" style={{flexWrap:'wrap'}}>{summary}{downloadLink}</div>:
      progress.remaining===0&&<div className="sp-callout" style={{flexWrap:'wrap'}}>
        <div><strong>确认导出 · {edition}</strong><p>{summary}，可编辑原稿保留。</p></div>
        <button type="button" className="sp-btn primary" disabled={locked||!localAction(deck,page,'export')}
          onClick={()=>void update('export')}>合成并下载放映版</button>
      </div>}
    {progress.remaining>0&&!deck.exported&&<p className="sp-muted">所有页面确认后即可下载；未核实的页面不会自动采用。</p>}
  </section>
}
