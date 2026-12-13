import { useCallback, useEffect, useRef, useState } from 'react'

import { a5ArtLabels, a5PriceMinor, decodeA5Art, type Slot, type View } from './student-a5-art.ts'

export function StudentA5Illustrations({projectId,planningRevision,draftRevision}:{
  projectId:string;planningRevision:number;draftRevision:number;
}) {
  const endpoint='/study/api/projects/'+encodeURIComponent(projectId)+'/planning/student-a5/art'
  const [view,setView]=useState<View|null>(null)
  const [price,setPrice]=useState<number>()
  const [busy,setBusy]=useState(false)
  const [notice,setNotice]=useState('')
  const lock=useRef(false)
  const generation=useRef(0)
  const refresh=useCallback(async (signal?:AbortSignal)=>{
    const r=await fetch(endpoint,{credentials:'same-origin',cache:'no-store',redirect:'error',signal})
    if(r.status===404)return null
    if(!r.ok)throw Error('暂时无法刷新插画。')
    const data=decodeA5Art(await r.json(),planningRevision,draftRevision)
    if(!data)throw Error('手册已更新，请刷新校样。')
    return data
  },[endpoint,planningRevision,draftRevision])
  const quote=useCallback(async(signal?:AbortSignal)=>{
    const response=await fetch('/__yx/credits/pricing',{credentials:'same-origin',cache:'no-store',redirect:'error',signal})
    return response.ok?a5PriceMinor(await response.json()):undefined
  },[])
  useEffect(()=>{
    const revision=++generation.current, abort=new AbortController()
    setView(null);setPrice(undefined);setNotice('');setBusy(false);lock.current=false
    void refresh(abort.signal).then(next=>{
      if(abort.signal.aborted||generation.current!==revision)return
      setView(next)
      if(next?.available)void quote(abort.signal).then(p=>{if(!abort.signal.aborted)setPrice(p)}).catch(()=>{})
    }).catch(()=>{})
    return ()=>abort.abort()
  },[refresh,quote])
  async function act(s:Slot, action:'generate'|'reconcile'|'decision', extra:Record<string,unknown>={}) {
    if(lock.current)return
    const revision=generation.current
    lock.current=true;setBusy(true);setNotice('')
    try {
      const r=await fetch(endpoint+'/'+action,{
        method:'POST',credentials:'same-origin',cache:'no-store',redirect:'error',
        headers:{'content-type':'application/json'},
        body:JSON.stringify({expectedPlanningRevision:planningRevision,expectedDraftRevision:draftRevision,slot:s.slot,...extra}),
      })
      if(!r.ok) {
        const e=await r.json().catch(()=>null)
        if(e?.error==='student_a5_price_changed')setPrice(await quote().catch(()=>undefined))
        throw Error(typeof e?.message==='string'?e.message:'请求未确认，请先查询进度。')
      }
      await r.body?.cancel()
      const next=await refresh()
      if(generation.current===revision)setView(next)
    } catch(e) {
      if(generation.current===revision){
        setNotice(e instanceof Error && e.message !== 'Failed to fetch'?e.message:'没有收到结果，请查询原任务，不要重做。')
        void refresh().then(next=>{if(generation.current===revision)setView(next)}).catch(()=>{})
      }
    } finally {
      if(generation.current===revision){lock.current=false;setBusy(false)}
    }
  }
  if(!view)return null
  return <section className="sp-card" aria-label="插画美化">
    <h4>插画美化</h4>
    <p>按张生成，只美化插画。题目、安全提示和学生填写区保留原样。</p>
    {view.available && <p>{price ? '每张预计 '+price/1_000_000+' 积分，成功生成后按现有积分规则扣除。' : '暂未取得积分报价，不能开始生成。'}</p>}
    {!view.available && <p>暂不能生成新图，可以查看已有插画。</p>}
    {view.status.map(s=><div className="sp-row" key={s.slot}>
      <div><strong>{s.slot==='cover'?'封面':'第 '+s.page+' 页插画'}</strong> · {a5ArtLabels[s.state]}</div>
      {s.digest && (s.state==='review'||s.state==='accepted') && <a href={endpoint+'/image/'+s.digest+'?slot='+encodeURIComponent(s.slot)} target="_blank" rel="noreferrer">查看插画</a>}
      {view.available && price && s.canGenerate && <button className="sp-btn small" disabled={busy} onClick={()=>void act(s,'generate',{expectedAttempt:s.attempt,expectedPriceMinor:price})}>{s.attempt?'单张重做':'生成插画'}</button>}
      {s.state==='pending'&&<button className="sp-btn small" disabled={busy} onClick={()=>void act(s,'reconcile')}>查询进度</button>}
      {s.state==='review'&&s.digest&&<button className="sp-btn small" disabled={busy} onClick={()=>void act(s,'decision',{choice:'adopt',digest:s.digest})}>采用插画</button>}
      {(s.state==='idle'||s.state==='review'||s.state==='accepted')&&<button className="sp-btn small" disabled={busy} onClick={()=>void act(s,'decision',{choice:'omit'})}>保留无图</button>}
    </div>)}
    {notice&&<p role="status">{notice}</p>}
  </section>
}
