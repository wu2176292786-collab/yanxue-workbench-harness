import { useCallback, useEffect, useRef, useState } from 'react'

import { slotLabel, a5PriceMinor, decodeA5Art, type Slot, type View } from './student-a5-art.ts'

type Action = (s:Slot,action:'generate'|'reconcile'|'decision',extra?:Record<string,unknown>)=>void
export function StudentA5ArtSlot({s,endpoint,busy,available,price,act}:{
  s:Slot; endpoint:string; busy:boolean; available:boolean; price?:number; act:Action
}) {
  return <div className="sp-row">
    <div><strong>{s.slot==='cover'?'封面':'第 '+s.page+' 页插画'}</strong> · {slotLabel(s)}</div>
    {s.digest && (s.state==='review'||s.state==='accepted') && <a href={endpoint+'/image/'+s.digest+'?slot='+encodeURIComponent(s.slot)} target="_blank" rel="noreferrer">查看插画</a>}
    {available && price && s.canGenerate && <button className="sp-btn small" disabled={busy} onClick={()=>act(s,'generate',{expectedAttempt:s.attempt,expectedPriceMinor:price})}>{s.attempt?'单张重做':'生成插画'}</button>}
    {s.state==='pending'&&<>
      <button className="sp-btn small" disabled={busy} onClick={()=>act(s,'reconcile')}>查询进度</button>
      {!s.skipArt&&<button className="sp-btn small" disabled={busy} onClick={()=>act(s,'decision',{choice:'skip-pending',expectedAttempt:s.attempt})}>保留无图</button>}
    </>}
    {s.state==='review'&&s.digest&&<button className="sp-btn small" disabled={busy} onClick={()=>act(s,'decision',{choice:'adopt',digest:s.digest})}>采用插画</button>}
    {!s.skipArt&&(s.state==='idle'||s.state==='review'||s.state==='accepted')&&<button className="sp-btn small" disabled={busy} onClick={()=>act(s,'decision',{choice:'omit'})}>保留无图</button>}
  </div>
}

export function StudentA5Illustrations({projectId,planningRevision,draftRevision}:{
  projectId:string;planningRevision:number;draftRevision:number;
}) {
  const endpoint='/study/api/projects/'+encodeURIComponent(projectId)+'/planning/student-a5/art'
  const [view,setView]=useState<View|null>(null)
  const [price,setPrice]=useState<number>()
  const [busy,setBusy]=useState(false)
  const [notice,setNotice]=useState('')
  const [reload,requestReload]=useState(0)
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
    }).catch(e=>{if(!abort.signal.aborted&&generation.current===revision)setNotice(e instanceof Error&&e.message==='手册已更新，请刷新校样。'?e.message:'未能核对插画状态，未提交生成。')})
    return ()=>{abort.abort();generation.current++}
  },[refresh,quote,reload])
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
        if(e?.error==='student_a5_price_changed'){
          const nextPrice=await quote().catch(()=>undefined)
          if(generation.current===revision)setPrice(nextPrice)
        }
        throw Error(typeof e?.message==='string'?e.message:'请求未确认，请先查询进度。')
      }
      await r.body?.cancel()
      const next=await refresh()
      if(generation.current===revision)setView(next)
    } catch(e) {
      if(generation.current===revision){
        // A lost response must not leave an enabled button for the old attempt.
        const next=await refresh().catch(()=>null)
        if(generation.current!==revision)return
        setView(next)
        const original=next?.status.find(slot=>slot.slot===s.slot)
        setNotice(original?.state==='pending' ? '已保留原任务，未重新提交。' :
          e instanceof Error && e.message !== 'Failed to fetch'?e.message:'未能确认结果，请重新读取原任务，不要重复提交。')
      }
    } finally {
      if(generation.current===revision){lock.current=false;setBusy(false)}
    }
  }
  if(!view)return notice?<div className="sp-callout warn" role="alert">{notice}
    <button className="sp-btn small" disabled={busy} onClick={()=>requestReload(n=>n+1)}>重新读取插画</button>
  </div>:null
  return <section className="sp-card" aria-label="插画美化">
    <h4>插画美化</h4>
    <p>按张生成，只美化插画。题目、安全提示和学生填写区保留原样。</p>
    {view.available && <p>{price ? '每张预计 '+price/1_000_000+' 积分，成功生成后按现有积分规则扣除。' : '暂未取得积分报价，不能开始生成。'}</p>}
    {!view.available && <p>暂不能生成新图，可以查看已有插画。</p>}
    {view.status.map(s=><StudentA5ArtSlot key={s.slot} s={s} endpoint={endpoint}
      available={view.available} busy={busy} price={price} act={act}/>)}
    {notice&&<p role="status">{notice}</p>}
  </section>
}
