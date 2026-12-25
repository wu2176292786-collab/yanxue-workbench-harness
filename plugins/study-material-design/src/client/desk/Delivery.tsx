import { useLayoutEffect, useRef, useState } from 'react'
import { PackageOpen } from 'lucide-react'
import type { DeskDoc } from './api.ts'
import { useDesk } from './context.tsx'
import { current, designAvailable, dimensions, itemLabel, items, type DeskItem } from './items.ts'
import { useImageReview } from './ImageReview.tsx'
import { sampleName } from './sampleName.ts'
import { downloadDesk } from './download.ts'
import type { Draft } from './useDraft.ts'

const labels = {locked:'已定稿',editing:'草稿',review:'待审稿',recheck:'终稿待复核',pending:'待设计'}
function status(doc:DeskDoc,i:DeskItem) {
  return i.status==='locked' && !doc.effectiveFinalIds?.includes(i.id) ? 'recheck' : i.status
}
export function filtered(doc:DeskDoc,filter:string) {
  return items(doc).filter(i=>!filter || status(doc,i)===filter)
}

export function Delivery({filter,change,dirty}:{filter:string;change:(value:string)=>void;dirty:Draft['changes']}) {
  const {doc} = useDesk()
  const [open,setOpen] = useState(false)
  return <>
    <select aria-label="筛选物料" value={filter} onChange={e=>change(e.target.value)}>
      <option value="">全部物料 · {items(doc).length}</option>
      {Object.entries(labels).map(([key,label])=><option key={key} value={key}>{label} · {filtered(doc,key).length}</option>)}
    </select>
    {doc.access.role==='owner' && <>
      <button type="button" className="md-primary" onClick={()=>setOpen(true)}>
        <PackageOpen size={16}/>打包审稿 / 定稿清单
      </button>
      {open && <DeliveryDialog filter={filter} dirty={dirty} close={()=>setOpen(false)}/>}
    </>}
  </>
}

function DeliveryDialog({filter,dirty,close}:{filter:string;dirty:Draft['changes'];close:()=>void}) {
  const {doc,reload} = useDesk()
  const [snapshot] = useState(doc)
  const [expanded,setExpanded] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)
  const pending = useRef<AbortController|null>(null)
  const [busy,setBusy] = useState(false)
  const [error,setError] = useState('')
  const rows = filtered(snapshot,expanded?'':filter)
  const reason = (item:DeskItem) => {
    const saved = current(item)
    if (dirty[item.id]) return '本地修改尚未保存'
    if (snapshot.proofs?.[item.id]?.externalBlocked) return '含禁出信息，请先清除'
    if (snapshot.factChanges?.[item.id]?.length || status(snapshot,item)==='recheck') return '请先核对资料与版本'
    if (!saved.version) return '请先保存首版'
    if (saved.blocked || !designAvailable(snapshot,saved.design)) return '素材不可用'
    return ''
  }
  const available = rows.filter(i=>!reason(i))
  const images = useImageReview()
  const [ids,selectIds] = useState(()=>available.map(i=>i.id))
  const setIds = (next:string[])=>{images.reset();selectIds(next)}
  const selected = rows.filter(i=>ids.includes(i.id))
  const finals = selected.filter(i=>status(snapshot,i)==='locked')
  const stale = doc!==snapshot
  const disabled = busy || stale || !!error || selected.some(reason)
  useLayoutEffect(()=>{
    const modal = dialog.current!
    modal.showModal()
    return ()=>{modal.close();pending.current?.abort()}
  },[])
  useLayoutEffect(()=>()=>pending.current?.abort(),[doc])

  async function save(final:boolean) {
    const request = new AbortController()
    pending.current = request
    setBusy(true)
    try {
      const lines = (final?finals:selected).map(i=>({
        itemId:i.id,version:current(i).version,status:status(snapshot,i),
        ...(final?{}:images.payload(i))
      }))
      await downloadDesk(snapshot,'bundle',{mode:final?'final':'review',lines},
        final?'定稿清单.csv':'物料审稿包.zip',request.signal)
    } catch (e) {
      if (!request.signal.aborted) setError(e instanceof Error ? e.message : '下载失败')
    } finally {
      if (!request.signal.aborted) setBusy(false)
    }
  }
  return <dialog className="md-delivery" aria-label="交付中心" ref={dialog} onCancel={close}>
    <style>{`
      .md-delivery{width:min(830px,90vw);padding:16px 22px;border:0;border-radius:18px;background:var(--md-paper);color:inherit;box-shadow:0 16px 90px #12275235}
      .md-delivery::backdrop{background:#0b1d426b}
      .md-delivery section{max-height:50vh;overflow:auto;border-block:1px solid var(--md-line)}
      .md-delivery label{display:grid;align-items:center;gap:8px;grid-template-columns:auto 1fr 1fr 1.5fr;cursor:pointer;padding:12px 6px}
      .md-delivery section>div+div{border-top:1px solid var(--md-line)}
      .md-delivery label:has(:checked){background:#245bea08}
      .md-delivery input{accent-color:#245bea;width:17px;height:17px}
      .md-delivery b{color:var(--md-accent)}
      @media(max-width:700px){.md-delivery label{grid-template-columns:auto 1fr 1fr}.md-delivery label>small{grid-column:2/-1}}
    `}</style>
    <div className="md-tools">
      <strong>交付中心 · {snapshot.project.name}</strong>
      <button type="button" onClick={close}>关闭交付</button>
    </div>
    <small>每件导出一张带标记的审稿 PNG，禁止送印。胸牌仅含母版，手册仅含封面。</small>
    <div className="md-tools">
      <strong>已选 {selected.length} / {rows.length} 件</strong>
      {!!filter && !expanded && <button type="button" disabled={disabled} onClick={()=>setExpanded(true)}>显示全部 {items(snapshot).length} 件</button>}
      <button type="button" disabled={disabled} onClick={()=>setIds(available.map(i=>i.id))}>全选可交付件</button>
      <button type="button" disabled={disabled} onClick={()=>setIds([])}>清空</button>
    </div>
    <section>
      {!rows.length && <p>当前筛选没有物料</p>}
      {rows.map(i=>{
        const state = status(snapshot,i)
        const checked = ids.includes(i.id)
        return <div key={i.id}>
          <label>
            <input type="checkbox" disabled={disabled || !!reason(i)} checked={checked}
              onChange={()=>setIds(checked ? ids.filter(id=>id!==i.id) : [...ids,i.id])}/>
            <span>{itemLabel(i)}<small>{dimensions(i)} · {i.quantity} 份</small></span>
            <span>第 {current(i).version} 版 · <b>{labels[state]}</b>
              {snapshot.proofs?.[i.id]?.blocked && <small>有必改项</small>}
            </span>
            <small>{reason(i) || sampleName(i)}</small>
          </label>
          {checked && !stale && images.controls(i,disabled)}
        </div>
      })}
    </section>
    {(stale || error) ? <div role="alert">{error || '项目已更新'}，请重新确认范围和版本。
      <button type="button" onClick={()=>void reload().then(close).catch(()=>setError('刷新失败'))}>刷新后重新选择</button>
    </div> : <>
      <div className="md-tools">
        <span style={{marginRight:'auto'}}>含草稿 {selected.filter(i=>i.status==='editing').length} 件 · 有效定稿 {finals.length} 件</span>
        <button type="button" disabled={disabled || !finals.length} onClick={()=>void save(true)}>导出定稿清单 · {finals.length} 件</button>
        <button type="button" className="md-primary" disabled={disabled || !selected.length || selected.some(images.pending)} onClick={()=>void save(false)}>
          {busy?'正在核对权限与版本…':'下载审稿包 · '+selected.length+' 件'}
        </button>
      </div>
      <small>审稿包包含所选样张和清单。定稿清单只列勾选的有效终稿，不含图片。</small>
    </>}
  </dialog>
}
