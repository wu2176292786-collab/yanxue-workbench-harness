import { useDesk } from './context.tsx'
import { current, itemLabel, type DeskItem } from './items.ts'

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
const by = (r:Stamp) => r.authorId+' · '+time(r.createdAt)

export function FinalPanel({item,version,blocking,disabled,act}:Props) {
  const {doc}=useDesk()
  const record = <T extends Stamp,>(key:string) =>
    ((doc.state[key] ?? []) as T[]).findLast(r=>r.itemId===item.id && r.version===version)
  const confirmation=record<Confirmation>('schoolConfirmations')
  const lock=record('finalLocks')
  const reopen=record<Stamp & {nextItemId?:string;nextVersion:number;reason:string}>('finalReopens')
  const copy=((doc.state.items ?? []) as DeskItem[]).find(i=>i.id===reopen?.nextItemId)
  const latest=current(item)
  const owner=doc.access.role==='owner'
  const allowed=(owner || doc.access.role==='admin') && doc.access.canWrite && !item.removedAt &&
    latest.version===version && !latest.blocked
  const reviewing=allowed && item.status==='review'
  if (!confirmation && !lock && !reviewing) return null
  const proofBlocked=doc.proofs?.[item.id]?.blocked!==false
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
      <b>已重开为{copy ? itemLabel(copy)+' ': ''}第 {reopen.nextVersion} 版</b>
      <p>{reopen.reason}</p>
      <small>重开 {by(reopen)}</small>
    </>}
    {allowed && lock && !reopen && item.status==='locked' && <form onSubmit={e=>{
      e.preventDefault()
      void act('reopenFinal',{reason:new FormData(e.currentTarget).get('reason')})
    }}>
      <small>原件保持锁定，副本需重新送审和确认。</small>
      <input required maxLength={500} name="reason" aria-label="重开理由" placeholder="填写重开理由"/>
      <button disabled={disabled}>重开为新副本</button>
    </form>}
    {reviewing && <>
      {blocking && <small>请先处理阻断意见再锁定。</small>}
      {proofBlocked ? <small>请先处理校稿必改项和建议。</small> : confirmation && 'confirmer' in confirmation ?
        <button type="button" className="md-primary" disabled={disabled || blocking}
          onClick={()=>void act('lockFinal')}>锁定{label}终稿</button> : <>
        <form onSubmit={e=>{
          e.preventDefault()
          const data=new FormData(e.currentTarget)
          void act('confirmSchool',{confirmer:data.get('confirmer'),evidence:data.get('evidence'),
            confirmedAt:new Date(String(data.get('confirmedAt'))).getTime()})
        }}>
          <label>校方确认人<input required name="confirmer" maxLength={80} placeholder="填写实际确认人"/></label>
          <label>确认时间<input required name="confirmedAt" type="datetime-local"/></label>
          <textarea rows={2} required name="evidence" aria-label="线下凭据" maxLength={500} placeholder="线下回执编号或凭据说明"/>
          <button className="md-primary" disabled={disabled}>登记校方确认</button>
        </form>
      </>}
    </>}
  </section>
}
