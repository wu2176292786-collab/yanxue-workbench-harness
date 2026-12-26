import {useEffect,useRef,useState} from 'react'
import {MATERIAL_BY_ID,sizeLabel} from '../studio/materials.ts'
import {useDesk} from './context.tsx'
import {formatNames} from './formats.ts'
import {checklist,label,purposeOptions,scope,supported,type Choice,type Plan} from './preparation.ts'
import {designCss} from './designCss.ts'
import {preparationCss} from './preparationCss.ts'

export function Preparation({disabled=false}:{disabled?:boolean}) {
  const {doc,openStudio,proposalRowId}=useDesk()
  const [plan,setPlan]=useState<Plan>({edits:{},extra:[]})
  const {rows,linked,separate}=checklist(doc,plan)
  const selected=rows.filter(r=>r.picked)
  const change=(row:Choice,patch:Plan['edits'][string])=>setPlan({...plan,edits:{...plan.edits,
    [row.key]:{...plan.edits[row.key],...patch}}})
  const target=useRef<HTMLDivElement>(null)
  useEffect(()=>{target.current?.focus()},[proposalRowId])
  const conflicts=Object.values(doc.brief?.fields ?? {}).filter(f=>f.conflict && !f.confirmed)
  return <section className="md-design md-prep" aria-label="准备物料">
    <style>{designCss+preparationCss}</style>
    <div className="md-tools">
      <strong>准备物料 · 本批新增 {selected.length} 件</strong>
      <button type="button" className="md-primary" disabled={disabled || !doc.access.canWrite || !selected.length || selected.length>4}>
        免费预览 {selected.length} 件
      </button>
    </div>
    <small>按活动用途建议，可调整。预览不建稿、不派单，增删选择不修改原物料清单。</small>
    {disabled && <p role="status">请先保存或放弃下方的简报修改。</p>}
    {conflicts.map(f=><p key={f.label}>{f.label}来源冲突 · {f.sources.map(s=>
      s.source+'「'+s.value+'」'+new Date(s.updatedAt).toLocaleString('zh-CN')).join(' / ')}。请在下方简报核准。</p>)}
    {!!linked.length && <p>已关联 · {linked.join('、')}</p>}
    {separate.map(({id,rowId,text})=><div className="md-tools" key={rowId ?? id}
      tabIndex={-1} ref={rowId && rowId===proposalRowId ? target : undefined}>
      <span>{text}</span>
      <button type="button" onClick={openStudio}>{id==='certificate'?'去原工作台制作证书':'去原工作台核对'}</button>
    </div>)}
    {proposalRowId && !separate.some(r=>r.rowId===proposalRowId) && <p role="status">原提议已处理或移除</p>}
    <fieldset disabled={disabled || !doc.access.canWrite}>
      {rows.map(row=>{
        const name=label(row)
        const material=MATERIAL_BY_ID.get(row.materialId)!
        return <div key={row.key} className="md-prep-row">
          <label><input type="checkbox" aria-label={'选择'+name} checked={row.picked}
            onChange={e=>change(row,{picked:e.target.checked})}/> <b>{name}</b><small>{row.basis}</small></label>
          {purposeOptions(row).length>1 ? <select aria-label={name+'用途'} value={row.purpose}
            onChange={e=>change(row,{purpose:e.target.value,quantity:undefined})}>
            {purposeOptions(row).map(p=><option key={p}>{p}</option>)}
          </select> : <span>{row.purpose ?? '学生手册'}</span>}
          <select disabled={!!row.rowId} aria-label={name+'规格'} value={row.sizeIndex} onChange={e=>change(row,{sizeIndex:Number(e.target.value)})}>
            {material.sizes.map((size,i)=><option key={i} value={i}>{sizeLabel(size)}{!supported(row.materialId,i) && ' · 需另做'}</option>)}
          </select>
          <label>印量 <input aria-label={name+'印量'} type="number" min={1} max={100000} placeholder="待核对"
            disabled={!!row.rowId} value={row.quantity} onChange={e=>change(row,{quantity:e.target.value})}/> 份</label>
          <small>{supported(row.materialId,row.sizeIndex) ? scope(row) : '此规格暂不支持，请按原尺寸另做或手动更换规格'}</small>
        </div>
      })}
    </fieldset>
  </section>
}
