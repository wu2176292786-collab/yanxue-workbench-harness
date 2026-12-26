import { memberLabel } from './member.ts'
import { useState } from 'react'
import { useDesk } from './context.tsx'
import { current, items, itemLabel, type DeskItem } from './items.ts'

interface Stamp {itemId:string; version:number; authorId:string; createdAt:number}
type Confirmation = Stamp & ({reason:string} | {confirmer:string; confirmedAt:number; evidence:string})
interface Props {
  item:DeskItem
  version:number
  blocking:boolean
  disabled:boolean
  act(command:string,payload?:Record<string,unknown>):Promise<void>
}

const time = (n:number) => new Date(n).toLocaleString('zh-CN')
const local = (n:number) => new Date(n-new Date(n).getTimezoneOffset()*60000).toISOString().slice(0,16)
const by = (r:Stamp) => memberLabel(r)+' · '+time(r.createdAt)

export function FinalPanel({item,version,blocking,disabled,act}:Props) {
  const {doc}=useDesk()
  const [errors,setErrors]=useState<Record<string,string>>({})
  const record = <T extends Stamp,>(key:string) =>
    ((doc.state[key] ?? []) as T[]).findLast(r=>r.itemId===item.id && r.version===version)
  const confirmation=record<Confirmation>('schoolConfirmations')
  const lock=record('finalLocks')
  const reopen=record<Stamp & {nextItemId?:string;nextVersion:number;reason:string}>('finalReopens')
  const copy=items(doc).find(i=>i.id===reopen?.nextItemId)
  const latest=current(item)
  const owner=doc.access.role==='owner'
  const allowed=(owner || doc.access.role==='admin') && doc.access.canWrite && !item.removedAt &&
    latest.version===version && !latest.blocked
  const reviewing=allowed && item.status==='review'
  if (!confirmation && !lock && !reviewing) return null
  const proof=doc.proofs?.[item.id]
  const proofBlocked=proof?.version!==version || proof.blocked
  const changed=doc.factChanges?.[item.id]?.length
  const hint=(key:string)=>errors[key] && <small role="alert" id={'error-'+key}>{errors[key]}</small>
  const field=(name:string)=>({name,required:true,'aria-invalid':!!errors[name],
    'aria-describedby':errors[name]?'error-'+name:undefined})
  const label='第 '+version+' 版'
  return <section className="md-comments md-final" aria-label="终稿记录">
    <strong>{label}{lock?'已锁定':'确认凭据'}</strong>
    {confirmation && <>
      {'reason' in confirmation ? <p>旧版内部审稿 · {confirmation.reason}。缺少校方确认，不能正式交付或制版。</p> : <>
        <b>校方确认 · {confirmation.confirmer}</b>
        <small>{time(confirmation.confirmedAt)}</small>
        <p>{confirmation.evidence}</p>
      </>}
      <small>登记 {by(confirmation)}</small>
    </>}
    {lock && <small>锁定 {by(lock)}</small>}
    {reopen && <>
      <b>已重开为{copy ? itemLabel(copy) : '新副本'} · 第 {reopen.nextVersion} 版</b>
      <p>{reopen.reason}</p>
      <small>重开 {by(reopen)}</small>
    </>}
    {allowed && lock && !reopen && item.status==='locked' && <form onSubmit={e=>{
      e.preventDefault()
      void act('reopenFinal',{reason:new FormData(e.currentTarget).get('reason')})
    }}>
      <small>旧终稿将保留，重开后需重新送审和确认。</small>
      <input required maxLength={500} name="reason" aria-label="重开理由" placeholder="填写重开理由"/>
      <button disabled={disabled}>重开为新副本</button>
    </form>}
    {reviewing && <>
      {blocking && <small>请先处理阻断意见再锁定。</small>}
      {changed ? <small>资料已变更，请退回修改并复核。</small> : proofBlocked ? <small>请先处理校稿必改项和建议。</small> : confirmation && 'confirmer' in confirmation ?
        <button type="button" className="md-primary" disabled={disabled || blocking}
          onClick={()=>void act('lockFinal')}>锁定{label}终稿</button> : <>
        <form noValidate onChange={e=>{
          const field=e.target
          if (!(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement)) return
          const name=field.name
          if (errors[name]) setErrors({...errors,[name]:''})
        }} onSubmit={e=>{
          e.preventDefault()
          const form=e.currentTarget
          const data=new FormData(form)
          const confirmer=String(data.get('confirmer')).trim()
          const evidence=String(data.get('evidence')).trim()
          const confirmedAt=new Date(String(data.get('confirmedAt'))).getTime()
          const issues:Record<string,string>={}
          if (!confirmer) issues.confirmer='请填写校方确认人'
          if (!Number.isFinite(confirmedAt) || confirmedAt<Math.floor(latest.createdAt/60000)*60000 || confirmedAt>Date.now())
            issues.confirmedAt='请填写 '+time(latest.createdAt)+' 至现在之间的时间。更早的签字确认的是旧版，请让校方重新确认本版。'
          if (!evidence) issues.evidence='请填写线下凭据'
          setErrors(issues)
          const first=Object.keys(issues)[0]
          if (first) {
            const target=form.elements.namedItem(first)
            if (target instanceof HTMLElement) target.focus()
            return
          }
          void act('confirmSchool',{confirmer,evidence,confirmedAt})
        }}>
          <label>校方确认人（必填）<input {...field('confirmer')} maxLength={80} placeholder="填写实际确认人"/></label>
          {hint('confirmer')}
          <label>确认时间（必填）<input {...field('confirmedAt')} type="datetime-local"
            defaultValue={local(Date.now())} min={local(latest.createdAt)}/></label>
          <small>已填入当前时间，可改为校方实际确认的时间。本版保存于 {time(latest.createdAt)}，确认须在此之后。</small>
          {hint('confirmedAt')}
          <label>线下凭据（必填）<textarea rows={2} {...field('evidence')} maxLength={500}/></label>
          <small>例如：校方签字回执第 120 号，确认{label}。</small>
          {hint('evidence')}
          <button className="md-primary" disabled={disabled}>登记校方确认</button>
        </form>
      </>}
    </>}
  </section>
}
