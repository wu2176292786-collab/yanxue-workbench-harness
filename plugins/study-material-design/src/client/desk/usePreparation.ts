import {items,type DeskItem} from './items.ts'
import {visuals} from './visual.ts'
import {themes} from './coast.ts'
import {useEffect,useRef,useState} from 'react'
import {ApiError} from '../pages/api.ts'
import {preparationKey,type DeskDoc} from './api.ts'
import {useDesk} from './context.tsx'
import {checklist,isCard,setPayload,type Choice,type Plan} from './preparation.ts'
import {formatNames} from './formats.ts'

type Preview=NonNullable<DeskDoc['previewSet']> & {
  glyphs?:DeskDoc['glyphs']
  themeName:string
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

// 先重新取得有权限的项目文档。浏览器只保留本标签页的清单输入和原批请求，不缓存画面或素材。
function restore(doc:DeskDoc,single:boolean):Local|undefined {
  try {
    const entry:Local=JSON.parse(sessionStorage.getItem(preparationKey(doc,single)) ?? 'null')
    if ((doc.access.canWrite || entry?.pending) && entry?.plan?.edits && entry.plan.extra.every(r=>Object.hasOwn(formatNames,r.materialId))) return entry
  } catch { /* 本机存储不可用时仍允许免费预览。 */ }
}
export const resumePreparation=(doc:DeskDoc)=>restore(doc,false)?.resume ? 'brief' :
  restore(doc,true)?.resume ? 'add' : undefined

function remaining(plan:Plan,rows:Choice[]):Plan {
  const next:Plan={edits:{},extra:[],theme:plan.theme,basis:plan.basis}
  for (const row of rows) {
    if (row.picked && !row.later) continue
    const extra=plan.extra.find(e=>e.key===row.key)
    if (extra) next.extra.push(extra)
    next.edits[row.key]={...plan.edits[row.key],picked:row.picked,later:false}
  }
  return next
}

export function usePreparation(onCreated?: (item:DeskItem)=>void) {
  const {doc,run,reload,pickedFormat}=useDesk()
  const single=!!onCreated
  const initial:Plan={edits:{},extra:[],single:single?'add:'+(pickedFormat??'poster'):undefined}
  const [local,setLocal]=useState<Local>(()=>{
    const saved=restore(doc,single)
    if (!saved || !single || !pickedFormat || saved.pending) return saved ?? {plan:initial}
    return {...saved,plan:{...saved.plan,single:initial.single}}
  })
  const {plan,pending}=local
  const {rows,linked,separate,available}=checklist(doc,plan)
  const visual=visuals(doc).at(-1)
  // 起稿默认沿用项目方向。还没有主视觉时，负责人可直接采用一张方向卡，保存时一并确认。
  const cards=!visual && ['owner','admin'].includes(doc.access.role) ? doc.directions ?? [] : []
  const chosen=plan.basis===(visual?.version ?? 0) ? plan.theme : undefined
  const theme=(isCard(chosen) && !cards.some(c=>c.template===chosen) ? undefined : chosen)
    ?? (visual ? 'visual' : cards[0]?.template ?? 'neutral')
  const direction=visual ? visual.name+' · 第 '+visual.version+' 版' : ''
  const themeName=theme==='visual'?direction:isCard(theme)?cards.find(c=>c.template===theme)!.name:theme==='neutral'?'基础排版':themes[Number(theme)]?.name ?? ''
  const selected=rows.filter(r=>r.picked && !r.later)
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const [message,setMessage]=useState('')
  const [preview,setPreview]=useState<Preview>()
  useEffect(()=>{
    if (!doc.access.canWrite) setPreview(undefined)
  },[doc.access.canWrite])
  const lock=useRef(false)
  function store(next:Local) {
    try {sessionStorage.setItem(preparationKey(doc,single),JSON.stringify(next))}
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
    if (onCreated) {
      if (!store({plan:initial})) return
      const item=items(doc).find(i=>i.id===receipt.itemIds[0])
      if (item) onCreated(item)
      else setMessage('原批次已保存，此稿已移除，请返回总览核对。')
      return
    }
    const plan=pending.remaining
    const count=checklist(doc,plan).rows.filter(r=>r.picked).length
    if (!store({plan,resume:count>0})) return
    setError('')
    setMessage('回执已核实，已保存 '+receipt.itemIds.length+' 件。'+(count?'还剩 '+count+' 件，请核对下一批。':''))
  },[receipt,pending])
  const compare=async()=>{
    if (!doc.access.canWrite || lock.current || pending) return
    lock.current=true
    setBusy(true)
    setError('')
    try {
      const payload=setPayload(doc,plan,selected,theme)
      const next=await run('previewSet',payload)
      if (!next.previewSet?.previewId || next.previewSet.items.length!==selected.length)
        throw Error('未取得完整预览，请重新核对。')
      setPreview({...next.previewSet,glyphs:next.glyphs,payload,themeName,revision:next.revision})
    } catch (e) {
      setError(e instanceof Error ? e.message : '预览失败，请重新核对。')
      await reload().catch(()=>{})
    } finally {lock.current=false;setBusy(false)}
  }

  const save=async()=>{
    if (!doc.access.canWrite || lock.current || (!pending && !preview)) return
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
  return {plan,available,visual,cards,theme,direction,rows,linked,separate,selected,update,compare,preview,save,verify,busy,pending,error,message,
    close:()=>setPreview(undefined)}
}
