import {useState} from 'react'
import {DeskDialog} from './DeskDialog.tsx'
import {current,itemLabel,items,statusLabel} from './items.ts'
import {useDesk} from './context.tsx'

export function Reschedule({close,changed,facts,dirty}:{close():void;changed():void;facts():void;dirty:Record<string,unknown>}){
  const {doc,run}=useDesk()
  const [brief]=useState(doc.brief)
  const date=brief?.fields.activityDate.value||''
  const [value,set]=useState(date)
  const [busy,wait]=useState(false)
  const [error,warn]=useState('')
  const affected=items(doc).filter(i=>current(i).design.date?.trim())
  const eligible=doc.access.canWrite&&['owner','admin'].includes(doc.access.role)
  const ready=eligible&&!!value.trim()&&value.trim()!==date&&brief?.version===doc.brief?.version&&!Object.keys(dirty).length
  async function apply(){
    if(!ready||busy)return
    wait(true)
    try{
      await run('saveBrief',{version:brief?.version,edits:{activityDate:value.trim()},confirm:true,onlyDate:true})
      changed()
    } catch(e){warn(e instanceof Error?e.message:'简报保存失败');wait(false)}
  }
  return <DeskDialog title="项目改期" close={close} busy={busy}>
    <p>当前日期　{date||'暂无日期'}</p>
    <label>新的活动日期<input value={value} maxLength={80} placeholder="例如 2027-04-16 至 2027-04-18" onChange={e=>set(e.target.value)}/></label>
    <p>仅核准设计简报的日期，不改项目原资料。下一步逐件选择是否同步。</p>
    {affected.map(i=><div className="dw-affected" key={i.id}><strong>{itemLabel(i)}</strong>
      <small>{current(i).design.date}　{statusLabel(doc,i)}　{dirty[i.id]?'请先保存':i.status==='locked'?'保留终稿，需重开':i.status==='review'?'需先退回':current(i).design.date!==date?'手改待核对':'可复核'}</small></div>)}
    {!eligible&&<p>仅项目负责人可以核准日期。</p>}
    {!!Object.keys(dirty).length&&<p>还有本地修改，请先保存。</p>}
    {error&&<p role="alert">{error}</p>}
    <div className="md-tools"><button onClick={facts} disabled={busy}>查看完整简报</button>
      <button className="md-primary" disabled={!ready||busy} onClick={()=>void apply()}>核准日期，逐件复核</button></div>
  </DeskDialog>
}
