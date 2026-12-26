import {useEffect,useRef,useState} from 'react'
import {ApiError} from '../pages/api.ts'
import type {DeskDoc} from './api.ts'
import {useDesk} from './context.tsx'
import {checklist,setPayload,type Choice,type Plan} from './preparation.ts'
import {formatNames} from './formats.ts'

type Preview=NonNullable<DeskDoc['previewSet']> & {
  revision:number
  payload:ReturnType<typeof setPayload>
}
type Batch={
  requestId:string
  revision:number
  payload:Preview['payload']
  previewId:string
  remaining:Plan
}
type Local={plan:Plan;pending?:Batch;resume?:boolean}
type Receipt={requestId:string;actorId:string;itemIds:string[]}
const key=(doc:DeskDoc)=>'desk.preparation.v1.'+JSON.stringify([doc.access.actorId,doc.projectId])

// 先重新取得有权限的项目文档。浏览器只保留本标签页的清单输入和原批请求，不缓存画面或素材。
function restore(doc:DeskDoc):Local|undefined {
  if (!doc.access.canWrite) return
  try {
    const entry:Local=JSON.parse(sessionStorage.getItem(key(doc)) ?? 'null')
    if (entry?.plan?.edits && entry.plan.extra.every(r=>Object.hasOwn(formatNames,r.materialId))) return entry
  } catch { /* 本机存储不可用时仍允许免费试排。 */ }
}
export const resumePreparation=(doc:DeskDoc)=>!!restore(doc)?.resume

function remaining(plan:Plan,rows:Choice[]):Plan {
  const next:Plan={edits:{},extra:[]}
  for (const row of rows) {
    if (row.picked && !row.later) continue
    const extra=plan.extra.find(e=>e.key===row.key)
    if (extra) next.extra.push(extra)
    next.edits[row.key]={...plan.edits[row.key],picked:row.picked,later:false}
  }
  return next
}

export function usePreparation() {
  const {doc,run,reload}=useDesk()
  const [local,setLocal]=useState<Local>(()=>restore(doc) ?? {plan:{edits:{},extra:[]}})
  const {plan,pending}=local
  const {rows,linked,separate}=checklist(doc,plan)
  const selected=rows.filter(r=>r.picked && !r.later)
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const [message,setMessage]=useState('')
  const [preview,setPreview]=useState<Preview>()
  const lock=useRef(false)
  function store(next:Local) {
    try {sessionStorage.setItem(key(doc),JSON.stringify(next))}
    catch {
      setError('本机无法保留批次，请允许浏览器存储后再保存。')
      return false
    }
    setLocal(next)
    return true
  }
  const update=(plan:Plan)=>{
    const next={...local,plan}
    if (!store(next)) setLocal(next)
  }
  const receipt=pending && (doc.state.setReceipts as Receipt[] | undefined)?.find(
    r=>r.requestId===pending.requestId && r.actorId===doc.access.actorId &&
      r.itemIds.length===pending.payload.rows.length)
  useEffect(()=>{
    if (!receipt || !pending) return
    const plan=pending.remaining
    const count=checklist(doc,plan).rows.filter(r=>r.picked).length
    if (!store({plan,resume:count>0})) return
    setError('')
    setMessage('回执已核实，已保存 '+receipt.itemIds.length+' 件。'+(count?'还剩 '+count+' 件，请核对下一批。':''))
  },[receipt,pending])
  const compare=async()=>{
    if (lock.current || pending) return
    lock.current=true
    setBusy(true)
    setError('')
    try {
      const payload=setPayload(doc,plan,selected,'neutral')
      const next=await run('previewSet',payload)
      if (!next.previewSet?.previewId || next.previewSet.items.length!==selected.length)
        throw Error('未取得完整预览，请重新核对。')
      setPreview({...next.previewSet,payload,revision:next.revision})
    } catch (e) {
      setError(e instanceof Error ? e.message : '试排失败，请重新核对。')
      await reload().catch(()=>{})
    } finally {lock.current=false;setBusy(false)}
  }

  const save=async()=>{
    if (lock.current || (!pending && !preview)) return
    const batch=pending ?? {
      requestId:crypto.randomUUID(),revision:preview!.revision,previewId:preview!.previewId,
      payload:preview!.payload,remaining:remaining(plan,rows),
    }
    setPreview(undefined)
    setError('')
    setMessage('')
    if (!store({plan,pending:batch,resume:true})) return
    lock.current=true
    setBusy(true)
    try {
      const {payload,revision,requestId,previewId}=batch
      await run('createSet',{...payload,requestId,previewId},revision)
    } catch (e) {
      // 只有明确拒绝的批次才能释放。连接错误、超时和服务端异常都要保留原请求。
      if (e instanceof ApiError && [400,409,422].includes(e.status)) {
        store({plan,resume:true})
        setError(e.message+'。已保留选择，请核对最新资料并重新预览。')
        await reload().catch(()=>{})
      }
    } finally {lock.current=false;setBusy(false)}
  }
  const verify=async()=>{
    setBusy(true)
    setError('')
    try {await reload()} catch {setError('暂时无法查询，请恢复网络后重查。')}
    finally {setBusy(false)}
  }
  return {plan,rows,linked,separate,selected,update,compare,preview,save,verify,busy,pending,error,message,
    close:()=>setPreview(undefined)}
}
