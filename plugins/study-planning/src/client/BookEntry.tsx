import {useEffect,useState,useRef} from 'react'
import {createPortal} from 'react-dom'
import {planningApi,type Snapshot} from './api.ts'
import {openBook} from './book-workspace.ts'
export function BookEntry({snap}:{snap:Snapshot}){
  const [busy,setBusy]=useState(false),[error,setError]=useState('')
  const [loaded,setLoaded]=useState<Awaited<ReturnType<typeof openBook>>|null>(null)
  const frame=useRef<HTMLIFrameElement>(null)
  useEffect(()=>{
    if(!loaded||!frame.current)return
    const el=frame.current
    Object.assign(el,{bookContext:loaded.context})
    el.srcdoc=loaded.html
    const overflow=document.body.style.overflow
    document.body.style.overflow='hidden'
    return ()=>{document.body.style.overflow=overflow}
  },[loaded])
  async function launch(){
    if(busy)return
    setBusy(true);setError('')
    try{
      const books=await Promise.all((['student','teacher'] as const).map(x=>planningApi.handbook(snap.projectId,x)))
      setLoaded(await openBook(snap,books,()=>setLoaded(null)))
    }catch(e){setError(e instanceof Error?e.message:'加载失败，请重试')}
    finally{setBusy(false)}
  }
  return <div className="sp-card" style={{background:'#faf9f0',border:'1px solid #cad6c6',color:'#21463a'}}>
    <h4 style={{fontFamily:'STSong,serif',fontSize:19}}>手册设计与精修</h4>
    <p>依据第 {snap.revision} 版方案和两册已保存章节制作。精修稿按版本独立保存，正式登记和审核沿用原流程。</p>
    <button className="sp-btn" disabled={busy} style={{background:'#20543f',color:'white',minHeight:42}} onClick={()=>void launch()}>{busy?'正在读取方案和云端草稿…':'打开手册工作台 →'}</button>
    {error&&<p role="alert">{error}</p>}
    {loaded&&createPortal(<iframe title="研学手册编辑器" ref={frame} style={{position:'fixed',inset:0,width:'100%',height:'100dvh',border:0,zIndex:2147483599,background:'#faf9ee'}}/>,document.body)}
  </div>
}
