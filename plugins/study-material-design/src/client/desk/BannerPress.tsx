import { useLayoutEffect, useRef, useState } from 'react'
import { request } from '../pages/api.ts'
import { useDesk } from './context.tsx'
import { downloadDesk } from './download.ts'
import { current, itemSize, type DeskItem } from './items.ts'

interface Job {
  id?:string
  state:'idle'|'queued'|'running'|'ready'|'failed'|'cancelled'
  progress:number
  expiresAt?:number
  error?:string
}

export function BannerPress({item}:{item:DeskItem}) {
  const {doc} = useDesk()
  const [job,setJob] = useState<Job>()
  const [confirmed,setConfirmed] = useState(false)
  const [busy,setBusy] = useState(false)
  const [error,setError] = useState('')
  const session = useRef<AbortController|null>(null)
  const {w,h} = itemSize(item)
  const version = current(item).version
  const target = {itemId:item.id,version}
  const call = (action:'status'|'submit',signal:AbortSignal)=>request<Job>(
    '/api/projects/'+encodeURIComponent(doc.projectId)+'/studio/desk/press/'+action,{
      method:'POST',signal,cache:'no-store',credentials:'same-origin',redirect:'error',
      headers:{'content-type':'application/json'},
      body:JSON.stringify({...target,actorId:doc.access.actorId,revision:doc.revision,
        ...(action==='submit'?{confirmed,bleedMm:3}:{})}),
    })
  const failed = (err:unknown)=>setError(err instanceof Error?err.message:'制版暂不可用，请稍后重试')

  useLayoutEffect(()=>{
    const ctrl = new AbortController()
    session.current = ctrl
    setConfirmed(false)
    setBusy(false)
    setJob(undefined)
    setError('')
    void call('status',ctrl.signal).then(result=>{
      if (!ctrl.signal.aborted) setJob(result)
    }).catch(err=>{if (!ctrl.signal.aborted) failed(err)})
    return ()=>ctrl.abort()
  },[doc,item.id,version])

  useLayoutEffect(()=>{
    if (error || (job?.state!=='queued' && job?.state!=='running')) return
    const ctrl = new AbortController()
    const timer = setTimeout(()=>{
      void call('status',ctrl.signal).then(result=>{
        if (!ctrl.signal.aborted) setJob(result)
      }).catch(err=>{if (!ctrl.signal.aborted) failed(err)})
    },1200)
    return ()=>{clearTimeout(timer);ctrl.abort()}
  },[job,error,doc,item.id,version])

  async function act() {
    const signal = session.current!.signal
    setBusy(true)
    try {
      if (job?.state==='ready') {
        await downloadDesk(doc,'press/pdf',{...target,jobId:job.id},
          String(item.number).padStart(3,'0')+'-条幅-第'+version+'版-印刷-1比10-按1000%输出.pdf',signal)
      } else {
        const result = await call('submit',signal)
        if (!signal.aborted) setJob(result)
      }
    } catch (err) {
      if (!signal.aborted) failed(err)
    } finally {
      if (!signal.aborted) setBusy(false)
    }
  }

  if (error) return <p role="alert">{error}</p>
  if (!job) return <small>正在核对条幅制版条件…</small>
  return <div className="md-final" style={{display:'grid',gap:8,marginTop:16}}>
    <strong>条幅制版 · 第 {version} 版</strong>
    <span>净尺寸 {w} × {h} cm，四边各延展 3 mm 出血</span>
    <small>单页 RGB · 含出血 {item.sizeIndex===8?'35451 × 2971':'23640 × 2085'} px · 成品约 75 PPI</small>
    <b>页框 1∶10，按 1000% 输出</b>
    <small>关闭适合纸张，按 TrimBox 裁切。仅生成文件，未送厂。面料与颜色需另行打样。</small>
    {item.sizeIndex===8 && <small>达到目标像素不代表原图细节已恢复。</small>}
    {job.id && <small>任务 {job.id}</small>}
    {job.state==='idle' && <>
      <label style={{display:'flex',alignItems:'center',gap:8}}>
        <input type="checkbox" checked={confirmed} style={{width:'auto'}} disabled={busy}
          onChange={e=>setConfirmed(e.target.checked)}/>
        已核对平面稿、字体、出血和倍率，无模拟效果图
      </label>
      <button className="md-primary" type="button" disabled={busy || !confirmed}
        onClick={()=>void act()}>{busy?'正在准备条幅…':'提交条幅制版'}</button>
    </>}
    {job.state==='queued' && <span role="status">已排队，等待制版</span>}
    {job.state==='running' && <span role="status">制版中 · {job.progress}%</span>}
    {job.state==='ready' && <>
      <small>规格检查通过{job.expiresAt?' · 可下载至 '+new Date(job.expiresAt).toLocaleString('zh-CN'):''}</small>
      <button className="md-primary" type="button" disabled={busy} onClick={()=>void act()}>
        {busy?'正在核对文件…':'下载印刷 PDF'}
      </button>
    </>}
    {['failed','cancelled'].includes(job.state) && <p role="alert">{job.error || '制版已停止'}。可继续使用原制版和审稿 PNG。</p>}
  </div>
}
