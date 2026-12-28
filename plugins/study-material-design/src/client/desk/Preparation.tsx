import {ChecklistHeading,ChecklistRow,showFacts} from './InkChecklist.tsx'
import {VisualArt} from './VisualArt.tsx'
import {CustomPlan} from './CustomPlan.tsx'
import {inkEnabled} from '../ink.ts'
import {unresolvedFacts} from './factBindings.ts'
import type {DeskItem} from './items.ts'
import {themes} from './coast.ts'
import {PressNotice} from './PressNotice.tsx'
import {SetPreview} from './SetPreview.tsx'
import {usePreparation} from './usePreparation.ts'
import {formatNames} from './formats.ts'
import {useEffect,useRef,useState} from 'react'
import {MATERIAL_BY_ID,sizeLabel} from '../studio/materials.ts'
import {useDesk} from './context.tsx'
import {deferOverflow,batchLimit,isCard,label,purposeOptions,scope,supported,type Choice,type Plan} from './preparation.ts'
import {designCss} from './designCss.ts'
import {preparationCss} from './preparationCss.ts'

export function Preparation({disabled=false,onCreated}:{disabled?:boolean;onCreated?:(item:DeskItem)=>void}) {
  const {doc,reload,openStudio,proposalRowId,setIntent}=useDesk()
  const {plan,theme,cards,direction,visual,available,rows,linked,separate,selected,update,compare,preview,save,verify,busy,pending,error,message,close}=usePreparation(onCreated)
  const chooser=useRef<HTMLDialogElement>(null)
  const [material,setMaterial]=useState('poster')
  const change=(row:Choice,patch:Plan['edits'][string])=>update({...plan,edits:{...plan.edits,
    [row.key]:{...plan.edits[row.key],...patch}}})
  const picked=rows.filter(r=>r.picked)
  const add=()=>update({...plan,extra:[...plan.extra,{materialId:material,key:crypto.randomUUID()}]})
  const target=useRef<HTMLDivElement>(null)
  useEffect(()=>{target.current?.focus()},[proposalRowId])
  const conflicts=Object.values(doc.brief?.fields ?? {}).filter(f=>f.conflict && !f.confirmed)
  const needsReview=doc.brief && preview && [...new Set(preview.items.flatMap(i=>unresolvedFacts(doc.brief!,i)))]
    .map(key=>doc.brief!.fields[key].label)
  const alert=useRef<HTMLParagraphElement>(null)
  useEffect(()=>{if (error) alert.current?.focus()},[error])
  const invalid=selected.some(r=>!supported(r.materialId,r.sizeIndex) ||
    (r.quantity && (!Number.isInteger(+r.quantity) || +r.quantity<1 || +r.quantity>100000)))
  const excluded=['已关联 '+(linked.join('、')||'无'),'另做或待确认 '+(separate.map(s=>s.text).join('、')||'无'),
    '下批 '+(picked.filter(r=>r.later).map(label).join('、')||'无'),'未选 '+(rows.filter(r=>!r.picked).map(label).join('、')||'无')].join(' / ')
  const blocked=preview && (preview.revision!==doc.revision || preview.payload.briefVersion!==doc.brief?.version)
    ? '项目或活动资料已变更，请返回清单重新预览。'
    : needsReview?.length ? '请先确认活动资料中的'+needsReview.join('、')+'。' :
    preview?.items.some(i=>i.quantityPending) ? '印量待核对，请返回清单补齐后重新预览。' : ''
  const source=onCreated && <select aria-label="单件品类与来源" disabled={!!pending || busy || !doc.access.canWrite} value={plan.single}
        onChange={e=>update({...plan,single:e.target.value})}>
        {!rows.length && <option value={plan.single} disabled>原清单行不可用，请重新选择</option>}
        {Object.entries(formatNames).map(([id,name])=><option value={'add:'+id} key={id}>独立新增 · {name}</option>)}
        {available.map(r=><option value={r.key} key={r.key}>{label(r)} · {r.basis}</option>)}
      </select>
  const tools=<div className="md-tools">
      <strong>{inkEnabled?'选择视觉方向':onCreated?'单件补做':'准备物料'} · 本批新增 {selected.length} 件</strong>
      {!inkEnabled&&source}
      <select aria-label="预览风格" value={theme} disabled={!!pending || busy || !doc.access.canWrite}
        onChange={e=>update({...plan,theme:e.target.value,basis:visual?.version ?? 0})}>
        {(visual || theme==='visual') && <option value="visual">项目主视觉 · {direction || '原方向不可用'}</option>}
        {!!cards.length && <optgroup label="按本活动生成的方向">
          {cards.map(c=><option value={c.template} key={c.template}>{c.name}</option>)}
        </optgroup>}
        <optgroup label="其他风格">
          <option value="neutral">基础排版 · 无插画</option>
          {themes.map((t,i)=><option value={i} key={t.name}>固定插画 · {t.desc}</option>)}
        </optgroup>
      </select>
      {!!selected.length && <button type="button" className="md-primary" onClick={()=>{chooser.current?.close();void compare()}} disabled={(theme==='visual' && (!visual || visual.blocked)) || invalid || !!pending || busy || disabled || !doc.access.canWrite || selected.length>batchLimit}>
        免费预览 {selected.length} 件
      </button>}
    </div>
  return <section className="md-design md-prep" aria-label="准备物料">
    <style>{designCss+preparationCss}</style>
    {inkEnabled?<><ChecklistHeading single={!!onCreated}/>
      <dialog className="aq-chooser" ref={chooser} aria-label="选择视觉方向">
        <div className="aq-title"><h2>选择视觉方向</h2>
          <button type="button" onClick={()=>chooser.current?.close()}>返回清单</button>
        </div>
        {!!cards.length&&<div className="aq-directions">{cards.map(c=>
          <button type="button" key={c.template} aria-pressed={theme===c.template}
            disabled={busy||!!pending||!doc.access.canWrite}
            onClick={()=>update({...plan,theme:c.template,basis:visual?.version??0})}>
            <VisualArt direction={c}/><b>{c.name}</b><small>{c.reason}</small>
          </button>)}</div>}
        {visual&&<div className="aq-current"><VisualArt direction={visual}/><b>{direction}</b></div>}
        {tools}
        <small>免费预览不会保存或送印。{isCard(theme)&&'保存时会将所选方向确认为项目主视觉。'}</small>
        {theme==='visual'&&visual?.blocked&&<p role="alert">主视觉已失效，请从风格菜单选择其他方向。</p>}
      </dialog>
    </>:tools}
    {(!inkEnabled||!doc.access.canWrite)&&<small>{doc.access.canWrite ? '预览不建稿、不派单，增删选择不修改原物料清单。' : '当前仅可查看，请由项目编辑人员核对并保存。'}</small>}
    {theme==='visual' && (!visual || visual.blocked) && <p role="alert">原方向或标识已失效，请选择基础排版、手动主题或更换主视觉。</p>}
    {!inkEnabled&&isCard(theme) && <small>保存时会把「{cards.find(c=>c.template===theme)?.name}」确认为项目主视觉，之后可以更换。</small>}
    {theme==='visual' && visual?.font==='serif' && <small>宋体方向在新稿中采用霞鹜文楷。如需思源黑体，请改选基础排版后重新预览。</small>}
    {message && <div className="md-tools">
      <b role="status">{message}</b>
      <button type="button" className={selected.length?'':'md-primary'} onClick={()=>setIntent('overview')}>查看已保存稿件</button>
      {doc.access.role==='owner' && <button type="button" onClick={()=>setIntent('delivery')}>准备审稿包</button>}
    </div>}
    {pending && (busy ? <p role="status">正在核对保存结果…</p> : <div className="md-tools" role="alert" tabIndex={0}>
      保存结果待核实，请先查询原批回执。
      <button type="button" onClick={verify}>核实保存结果</button>
      <button type="button" onClick={save} disabled={!doc.access.canWrite}>按原批次重试</button>
    </div>)}
    {selected.length>batchLimit && <div role="alert" className="md-tools">
      本批已选 {selected.length} 件，最多 {batchLimit} 件。可手动指定下批物料。
      <button type="button" disabled={disabled || busy || !!pending || !doc.access.canWrite}
        onClick={()=>update(deferOverflow(plan,rows))}>将末尾 {selected.length-batchLimit} 件留到下批</button>
    </div>}
    {picked.length>selected.length && <p role="status">留到下批 · {picked.filter(r=>r.later).map(label).join('、')}</p>}
    {error && <p role="alert" ref={alert} tabIndex={-1}>{error}</p>}
    {invalid && <p role="alert" tabIndex={0}>请核对规格和印量（1 至 100000 的整数），不支持的规格请取消勾选并另做。</p>}
    {doc.access.canWrite && preview && <SetPreview glyphs={preview.glyphs} items={preview.items} themeName={preview.themeName} excluded={excluded} close={close} save={save} blocked={blocked}
      resolve={needsReview?.length ? ()=>{close();setIntent('brief');requestAnimationFrame(()=>inkEnabled?showFacts():document.getElementById('md-brief')?.scrollIntoView({block:'start'}))} : undefined}/>}
    {disabled && <p role="status">请先保存或放弃下方的活动资料修改。</p>}
    {conflicts.map(f=><p key={f.label}>{f.label}来源冲突 · {f.sources.map(s=>
      s.source+'「'+s.value+'」'+new Date(s.updatedAt).toLocaleString('zh-CN')).join(' / ')}。请在整套设计中确认活动资料。</p>)}
    {!!linked.length && <p>已关联 · {linked.join('、')}</p>}
    {separate.map(({id,rowId,text})=><div className="md-tools" key={rowId ?? id}
      tabIndex={-1} ref={rowId && rowId===proposalRowId ? target : undefined}>
      <span>{text}</span>
      <button type="button" onClick={openStudio}>去原工作台核对</button>
    </div>)}
    {proposalRowId && !separate.some(r=>r.rowId===proposalRowId) && <p role="status">原提议已处理或移除</p>}
    <fieldset disabled={!!pending || busy || disabled || !doc.access.canWrite}>
      {inkEnabled&&onCreated&&<div className="aq-source"><b>单件品类与来源</b>{source}</div>}
      {inkEnabled&&<div className="aq-columns" aria-hidden="true"><b>物料</b><b>成品尺寸</b><b>数量依据</b><b>计划印量</b><b>制作方式</b></div>}
      {inkEnabled&&!rows.length&&<p>暂无可起稿的物料，请添加一件或查看已保存稿件。</p>}
      {rows.map(row=>{
        if(inkEnabled)return <ChecklistRow key={row.key} row={row} canDefer={picked.length>4} change={change}/>
        const name=label(row)
        const material=MATERIAL_BY_ID.get(row.materialId)!
        return <div key={row.key} className="md-prep-row">
          <div><label><input type="checkbox" aria-label={'选择'+name} checked={row.picked}
            onChange={e=>change(row,{picked:e.target.checked,later:false})}/> <b>{name}</b><small>{row.basis}</small></label>
            {row.picked && (picked.length>4 || row.later) && <label><input type="checkbox" aria-label={name+'留到下批'}
              checked={!!row.later} onChange={e=>change(row,{later:e.target.checked})}/>留到下批</label>}</div>
          {purposeOptions(row).length>1 ? <select aria-label={name+'用途'} value={row.purpose}
            onChange={e=>change(row,{purpose:e.target.value,quantity:undefined})}>
            {purposeOptions(row).map(p=><option key={p}>{p}</option>)}
          </select> : <span>{row.purpose ?? (row.materialId==='certificate' ? '结营颁发' : '学生手册')}</span>}
          <select disabled={!!row.rowId} aria-label={name+'规格'} value={row.sizeIndex} onChange={e=>change(row,{sizeIndex:Number(e.target.value)})}>
            {material.sizes.map((size,i)=><option key={i} value={i}>{sizeLabel(size)}{!supported(row.materialId,i) && ' · 需另做'}</option>)}
          </select>
          <label>印量 <input aria-label={name+'印量'} type="number" min={1} max={100000} placeholder="待核对"
            disabled={!!row.rowId} value={row.quantity} onChange={e=>change(row,{quantity:e.target.value})}/> 份</label>
          <small>{supported(row.materialId,row.sizeIndex) ? scope(row) : '此规格暂不支持，请按原尺寸另做或手动更换规格'}
            <PressNotice doc={doc} materialId={row.materialId} sizeIndex={row.sizeIndex}/></small>
        </div>
      })}
      {!onCreated && <div className="md-tools">
        <select aria-label="独立新增品类" value={material} onChange={e=>setMaterial(e.target.value)}>
          {Object.entries(formatNames).map(([id,name])=><option value={id} key={id}>{name}</option>)}
        </select>
        <button type="button" onClick={add}>添加一件</button>
        <small>独立新增，可为同一品类选择不同用途。</small>
      </div>}
      {inkEnabled&&<CustomPlan key={doc.projectId} projectId={doc.projectId} refresh={reload}/>}
    </fieldset>
    {inkEnabled&&<footer className="aq-batch">
      <div>已选 {picked.length} 款 · 可起稿 {selected.filter(r=>supported(r.materialId,r.sizeIndex)).length} 款
        <small>{disabled?'请先处理活动资料修改':invalid?'请核对规格和印量':busy?'正在核对…':'每批最多 '+batchLimit+' 款，印量单独计算'}</small></div>
      <button type="button" className="md-primary" disabled={!doc.access.canWrite||!!pending||busy||disabled||invalid||!selected.length||selected.length>batchLimit}
        onClick={()=>chooser.current?.showModal()}>选择视觉方向　→</button>
    </footer>}
  </section>
}
