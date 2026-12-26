import { BannerPress } from './BannerPress.tsx'
import { pressLimit } from './PressNotice.tsx'
import { useLayoutEffect, useRef, useState } from 'react'
import { PackageOpen } from 'lucide-react'
import type { DeskDoc } from './api.ts'
import { useDesk } from './context.tsx'
import { current, needsDeliveryReview, designAvailable, dimensions, itemLabel, items, type DeskItem } from './items.ts'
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

export function Delivery({open,setOpen,filter,change,dirty}:{open:boolean;setOpen(open:boolean):void;filter:string;change:(value:string)=>void;dirty:Draft['changes']}) {
  const {doc} = useDesk()
  return <>
    <select aria-label="筛选物料" value={filter} onChange={e=>change(e.target.value)}>
      <option value="">全部物料 · {items(doc).length}</option>
      {Object.entries(labels).map(([key,label])=><option key={key} value={key}>{label} · {filtered(doc,key).length}</option>)}
    </select>
    {doc.access.role==='owner' && doc.access.canWrite ? <>
      <button type="button" onClick={()=>setOpen(true)}>
        <PackageOpen size={16}/>交付中心 · 打包审稿 / 定稿清单
      </button>
      {open && <DeliveryDialog filter={filter} dirty={dirty} close={()=>setOpen(false)}/>}
    </> : <small>请项目所有者下载文件并登记交付。</small>}
  </>
}

function DeliveryDialog({filter,dirty,close}:{filter:string;dirty:Draft['changes'];close:()=>void}) {
  const {doc,reload,run} = useDesk()
  const records=(doc.state.deliveries ?? []) as {itemId:string;version:number;recipient:string;createdAt:number}[]
  const [snapshot] = useState(doc)
  const [ready,setReady] = useState<Record<string,boolean>>({})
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
    if (needsDeliveryReview(snapshot,item)) return '请先核对资料与版本'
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
  const printable = finals.filter(i=>!pressLimit(snapshot,i) && !reason(i))
  const readyCount = printable.filter(i=>ready[i.id]).length
  const disabled = busy || stale || !!error || selected.some(reason)
  useLayoutEffect(()=>{
    const modal = dialog.current!
    modal.showModal()
    return ()=>{modal.close();pending.current?.abort()}
  },[])
  useLayoutEffect(()=>()=>pending.current?.abort(),[doc])

  async function record(recipient:string) {
    setBusy(true)
    try {
      await run('recordDelivery',{
        expectedActorId:snapshot.access.actorId,recipient,
        lines:finals.map(i=>({itemId:i.id,version:current(i).version,status:'locked'}))
      },snapshot.revision)
      close()
    } catch (e) {
      setError(e instanceof Error ? e.message : '登记结果待核实，请先刷新查看记录')
    } finally {setBusy(false)}
  }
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
      .md-delivery{box-sizing:border-box;max-height:92vh;overflow:auto;overflow-wrap:anywhere}
      .md-delivery .md-exports{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(205px,100%),1fr));gap:10px;margin-top:14px}
      .md-delivery .md-exports>div{background:var(--md-soft);border-radius:10px;padding:12px;display:grid;align-content:start;gap:8px}
      .md-delivery .md-exports small{min-height:3em}
      .md-delivery section{max-height:43vh;overflow:auto;border-block:1px solid var(--md-line)}
      .md-delivery label{display:grid;align-items:center;gap:8px;grid-template-columns:auto 1fr 1fr 1.5fr;cursor:pointer;padding:12px 6px}
      .md-delivery section>div+div{border-top:1px solid var(--md-line)}
      .md-delivery label:has(:checked){background:#245bea08}
      .md-delivery input[type=checkbox]{accent-color:#245bea;width:17px;height:17px}
      .md-delivery b{color:var(--md-accent)}
      @media(max-width:700px){.md-delivery label{grid-template-columns:auto 1fr 1fr}.md-delivery label>small{grid-column:2/-1}}
    `}</style>
    <div className="md-tools">
      <strong>交付中心 · {snapshot.project.name}</strong>
      <button type="button" onClick={close}>关闭交付</button>
    </div>
    <small>请逐件核对版本、尺寸和计划印量。下载不会登记交付。</small>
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
            <span><small>{reason(i) || sampleName(i)}</small>
              {i.materialId==='badge' && <small>胸牌计划印 {i.quantity} 份，本次提供 1 款母版。分人制作另做。</small>}
              {i.materialId==='certificate' && <small>证书计划印 {i.quantity} 份，本次提供 1 款版面。逐人填写另做。</small>}
              {i.materialId==='handbook' && <small>仅含手册封面，内页另做。</small>}
              <small>{pressLimit(snapshot,i) || (state!=='locked' && '尚无有效终稿，不能制版')}</small>
            </span>
          </label>
          {records.filter(r=>r.itemId===i.id).map((r,index)=>
            <small key={index}>第 {r.version} 版已交付给{r.recipient} · {new Date(r.createdAt).toLocaleString('zh-CN')}</small>)}
          {checked && !stale && images.controls(i,disabled)}
          {!stale && printable.includes(i) && <BannerPress item={i} review={images}
            onReady={value=>setReady(old=>({...old,[i.id]:value}))}/>}
        </div>
      })}
    </section>
    {(stale || error) ? <div role="alert">{error || '项目已更新'}，请重新确认范围和版本。
      <button type="button" onClick={()=>void reload().then(close).catch(()=>setError('刷新失败'))}>刷新后重新选择</button>
    </div> : <>
      <div className="md-exports">
        <div>
          <strong>校方看样</strong>
          <small>每件一张带版本的审稿 PNG，附清单。禁止送印。含草稿 {selected.filter(i=>i.status==='editing').length} 件。</small>
          <button type="button" className="md-primary" disabled={disabled || !selected.length || selected.some(images.pending)} onClick={()=>void save(false)}>
            {busy?'正在核对权限与版本…':'下载审稿包 · '+selected.length+' 件'}
          </button>
        </div>
        <div>
          <strong>印厂制作</strong>
          <small>按上列尺寸和印量联系印厂，另行核对源稿、出血与分辨率后打样。</small>
          <b aria-live="polite">可下载印刷文件 {readyCount} 件</b>
        </div>
        <div>
          <strong>机构留档</strong>
          <small>CSV 只列已选的有效终稿，不含图片。</small>
          <button type="button" disabled={disabled || !finals.length} onClick={()=>void save(true)}>导出定稿清单 · {finals.length} 件</button>
        </div>
      </div>
      {!!finals.length && <details style={{marginTop:14}}>
        <summary>登记实际交付</summary>
        <small>仅在实际交付后登记，不会发送文件。{finals.map(i=>itemLabel(i)+' 第 '+current(i).version+' 版').join('、')}</small>
        <form className="md-tools" onSubmit={e=>{
          e.preventDefault()
          void record(String(new FormData(e.currentTarget).get('recipient')).trim())
        }}>
          <label style={{display:'flex'}}>收件方<input name="recipient" required maxLength={80} pattern=".*\S.*" disabled={disabled}/></label>
          <button disabled={disabled}>登记已交付 · {finals.length} 件</button>
        </form>
      </details>}
    </>}
  </dialog>
}
