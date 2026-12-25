import { useEffect, useRef, useState } from 'react'
import { useDesk } from './context.tsx'
import { current, dimensions, editable, findAsset, itemLabel, items, statusLabel, type Design, type DeskItem } from './items.ts'
import { DesignSvg } from './DesignPreview.tsx'
import { paletteOf } from './palette.ts'
import { layerNames, styleOf } from './layout.ts'
import { isConfirmedDirection, visuals, type Direction } from './visual.ts'
import { textLayers, transfer, type Field } from './transfer.ts'
import { quotes } from './quotes.ts'
import type { DeskDoc } from './api.ts'

const initial:Field[] = ['palette','font','logo']
const labels = {palette:'模板配色',font:'字体',logo:'获准标识',title:'主标题'}
type Batch = {id:string; authorId:string; changed:string[]; targets:{itemId:string;version:number}[]; restored?:string[]}
const batches = (doc:DeskDoc) => (doc.state.styleBatches ?? []) as Batch[]
export const openStyleBatch = () => window.dispatchEvent(new Event('desk:open-style-batch'))

function differences(doc:DeskDoc,item:DeskItem,next:Design) {
  const before = current(item).design
  const font = {sans:'黑体',serif:'宋体'}
  const changes:string[] = []
  const oldColors=paletteOf(before), colors=paletteOf(next)
  if (colors.some((color,i)=>color!==oldColors[i])) changes.push('色板 '+oldColors.join('、')+' → '+colors.join('、'))
  for (const key of textLayers) {
    if (!next[key]) continue
    const a = styleOf(before,key,item), b = styleOf(next,key,item)
    if (a.color!==b.color) changes.push(layerNames[key]+' '+a.color+' → '+b.color)
    if (a.font!==b.font) changes.push(layerNames[key]+' '+font[a.font]+' → '+font[b.font])
  }
  if (before.title!==next.title) changes.push('主标题 '+(before.title||'空')+' → '+next.title)
  if (before.logo!==next.logo && next.logo) {
    const oldLogo = findAsset(doc,before.logo ?? null)
    const logo = findAsset(doc,next.logo)
    changes.push('标识 '+(oldLogo?.filename || '无')+' → '+logo?.filename+' · '+next.logo.version)
  }
  return changes.join(' / ') || '无变化，保留原版'
}

export function StyleBatch({dirty,onQuote,direction}:{direction?:Direction;dirty:Record<string,unknown>;onQuote:(ids:string[])=>void}) {
  const {doc,run,reload} = useDesk()
  const dialog = useRef<HTMLDialogElement>(null)
  const [retry,setRetry] = useState(false)
  const [revision,setRevision] = useState<number>()
  const [source,setSource] = useState('')
  const [fields,setFields] = useState(initial)
  const [keep,setKeep] = useState(true)
  const [selection,setSelection] = useState<string[]>()
  const [confirm,setConfirm] = useState(false)
  const [busy,setBusy] = useState(false)
  const [error,setError] = useState('')
  const [notice,setNotice] = useState('')
  const all = items(doc)
  const visual = visuals(doc).at(-1)
  const options = all.filter(i=>i.materialId==='poster' && current(i).version && !current(i).blocked && !dirty[i.id])
    .map(i=>({id:i.id,name:itemLabel(i),version:current(i).version,design:current(i).design}))
  if (visual && !visual.blocked) options.unshift({id:'',name:'主视觉 · '+visual.name,version:visual.version,design:{...visual,background:null}})
  // 未确认的方向只供比对，不能冒用上一版主视觉的授权和版本。
  if (direction && !isConfirmedDirection(direction,visual)) {
    options.unshift({id:'preview',name:direction.name,version:0,design:{...direction,background:null}})
  }
  const from = options.find(o=>o.id===source)
  const rows = all.filter(i=>i.id!==source).map(item=>{
    const old = current(item)
    const reason = dirty[item.id]?'未保存':old.blocked?'素材失效':!editable(item)?statusLabel(doc,item):''
    const design = from && !reason ? transfer(item,from.design,fields) : old.design
    return {item,old,reason,design,changed:design!==old.design}
  })
  const available = rows.filter(r=>!r.reason)
  const recommended = available.filter(r=>r.changed)
  const selected = selection ? available.filter(r=>selection.includes(r.item.id)) : recommended
  const chosen = selected.map(r=>r.item.id)
  const locked = rows.filter(r=>r.item.status==='locked').length
  const count = selected.filter(r=>r.changed).length
  const stale = !!error || revision!==doc.revision
  const last = batches(doc).findLast(b=>b.authorId===doc.access.actorId && !b.restored)
  const quote = quotes(doc.state).at(-1)
  const open = () => {
    setSource(options[0]?.id??'')
    setRevision(doc.revision)
    setConfirm(false)
    setSelection(undefined)
    setFields(initial)
    setKeep(true)
    setError('')
    setNotice('')
    dialog.current?.showModal()
  }
  useEffect(()=>{
    if (retry) {setRetry(false);open()}
    window.addEventListener('desk:open-style-batch',open)
    return ()=>window.removeEventListener('desk:open-style-batch',open)
  })
  if (!doc.access.canWrite || !all.length) return null
  const apply = async () => {
    if (!from?.version || !count || stale) return
    setBusy(true)
    try {
      const next = await run('applyStyleBatch',{source:{itemId:from.id||undefined,version:from.version},
        fields:fields.filter(f=>f!=='logo'||!!from.design.logo),
        targets:selected.map(({item,old})=>({itemId:item.id,version:old.version}))},revision)
      setNotice('已套用 '+batches(next).at(-1)!.changed.length+' 件')
      dialog.current?.close()
    } catch (e) {
      setError(e instanceof Error ? e.message : '操作未确认')
    } finally {setBusy(false)}
  }
  const undo = async () => {
    if (!last) return
    setBusy(true)
    try {
      const next = await run('undoStyleBatch',{batchId:last.id})
      const n = batches(next).find(b=>b.id===last.id)!.restored!.length
      setNotice('已恢复 '+n+' 件 · 跳过 '+(last.changed.length-n)+' 件')
    } catch(e) {setNotice(e instanceof Error?e.message:'恢复失败')}
    finally {setBusy(false)}
  }
  return <>
    {!direction && <button type="button" disabled={busy} onClick={open}>套用风格</button>}
    {notice && <span role="status">{notice}</span>}
    {last && <button type="button" disabled={busy||last.changed.some(id=>!!dirty[id])}
      title="仅恢复仍可编辑且没有新版本的物料" onClick={()=>void undo()}>撤销本批 · {last.changed.length} 件</button>}
    <dialog ref={dialog} className="md-batch" aria-label="整套风格预览" onClose={()=>setRevision(undefined)} onCancel={e=>{if(busy)e.preventDefault()}}>
      <style>{`
        .md-batch{width:min(910px,92vw);box-sizing:border-box;background:var(--md-paper);color:inherit;border:1px solid var(--md-line);border-radius:16px;padding:12px 22px;max-height:92dvh}
        .md-batch::backdrop{background:#1729436b}
        .md-batch article{display:grid;grid-template-columns: minmax(140px,1fr) 2fr 3fr;gap:14px;align-items:center;padding:12px 4px;border-top:1px solid var(--md-line);overflow-wrap:anywhere}
        .md-batch article[data-selected=true]{background:#326aff09}
        .md-batch article>div{display:flex;gap:4px;align-items:center;height:108px}
        .md-batch article svg{width:46%;min-width:0}
        .md-batch footer{position:sticky;bottom:-12px;background:var(--md-paper);border-top:1px solid var(--md-line);padding:14px 0}
        @media(max-width:650px){.md-batch article{grid-template-columns:1fr}.md-batch{padding:8px 14px}}
      `}</style>
      <header className="md-tools"><strong>{confirm?'确认套用清单':'整套风格预览'} · 免费</strong>
        <button type="button" disabled={busy} onClick={()=>dialog.current?.close()}>关闭</button></header>
      {revision!==undefined && (stale ? <div role="alert">{error || '项目已变化'}，请重新预览。
        <button type="button" disabled={busy} onClick={async()=>{
          setBusy(true)
          try {await reload();setRetry(true)}
          catch {setError('重读失败')} finally {setBusy(false)}
        }}>重新预览</button></div> : <>
        <div className="md-tools">
          <select aria-label="风格来源" disabled={confirm} value={source} onChange={e=>{setSource(e.target.value);setSelection(undefined);setFields(initial);setKeep(true)}}>
            {options.map(o=><option key={o.id} value={o.id}>{o.name} · {o.version ? '第 '+o.version+' 版' : '待确认'}</option>)}
          </select>
          <label><input type="checkbox" checked={keep} disabled={confirm} onChange={e=>{setKeep(e.target.checked);setFields(fields.filter(f=>f!=='title'))}}/>保留文案</label>
          {([...initial,...(!keep?['title' as const]:[])]).map(f=><label key={f}>
            <input type="checkbox" disabled={confirm||!from||(f==='logo'&&!from.design.logo)||(f==='title'&&!from.design.title)}
              checked={fields.includes(f) && (f!=='logo'||!!from?.design.logo)}
              onChange={e=>setFields(e.target.checked?[...fields,f]:fields.filter(v=>v!==f))}/>{labels[f]}</label>)}
        </div>
        {!from && <p>请先确认主视觉或保存一张海报</p>}
        <small>左为原稿，右为预览。保留底图、活动名、校名、日期及人数。只推荐有变化的可改稿。</small>
        {!confirm && <div className="md-tools">
          <button type="button" onClick={()=>setSelection(undefined)}>选中推荐</button>
          <button type="button" onClick={()=>setSelection(available.map(r=>r.item.id))}>全选</button>
          <button type="button" onClick={()=>setSelection([])}>清空</button>
        </div>}
        {(confirm?selected:rows).map(({item,old,reason,design})=><article key={item.id} data-selected={chosen.includes(item.id)}>
          <label><input type="checkbox" checked={chosen.includes(item.id)} disabled={confirm||!!reason}
            onChange={e=>setSelection(e.target.checked?[...chosen,item.id]:chosen.filter(id=>id!==item.id))}/>
            {itemLabel(item)}<small>第 {old.version} 版 · {dimensions(item)}</small>
            {!!(doc as DeskDoc & {factChanges?:Record<string,unknown[]>}).factChanges?.[item.id]?.length && <small>资料待复核</small>}</label>
          {!reason && <div><DesignSvg item={item} design={old.design} assets={doc.assets}/>→<DesignSvg item={item} design={design} assets={doc.assets}/></div>}
          <small>{reason ? reason+'，已跳过' : differences(doc,item,design)}</small>
        </article>)}
        <footer className="md-tools">
          <strong>推荐 {recommended.length} · 可选 {available.length} · 已选 {selected.length} · 锁定 {locked}</strong>
          {from?.version===0 ? <span>仅预览。请先在右栏确认主视觉，再套用到选中稿。</span> : confirm ? <>
            <button type="button" disabled={busy} onClick={()=>setConfirm(false)}>返回选择</button>
            <button type="button" className="md-primary" disabled={busy||!count} onClick={()=>void apply()}>确认免费套用 {count} 件</button>
          </> : <>
            {doc.generation?.canQuote && <button type="button"
              disabled={!visual||visual.blocked||!chosen.length||selected.some(r=>!r.old.version)||quote?.status==='approved'||quote?.status==='pending'}
              onClick={()=>{dialog.current?.close();onQuote(chosen)}}>重新生成底图 · 去报价</button>}
            <button type="button" className="md-primary" disabled={!count} onClick={()=>{setConfirm(true);dialog.current?.scrollTo(0,0)}}>核对清单</button>
          </>}
        </footer>
      </>)}
    </dialog>
  </>
}
