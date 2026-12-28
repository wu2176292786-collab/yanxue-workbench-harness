import {useEffect,useState} from 'react'
import {request} from '../pages/api.ts'
import {examples} from '../boardArt.ts'
import {MATERIAL_BY_ID,sizeLabel} from '../studio/materials.ts'
import {type Choice,label,purposeOptions,scope,supported,type Plan} from './preparation.ts'
import {PressNotice} from './PressNotice.tsx'
import {useDesk} from './context.tsx'

const thumbs:Record<string,number>={poster:3,badge:4,handbook:6,certificate:7,banner:8}
const units:Record<string,string>={banner:'条',handbook:'本'}

export function showFacts(){
  const panel=document.querySelector<HTMLDetailsElement>('.md-entry .aq-facts')
  if(panel){
    panel.open=true
    panel.querySelector('summary')?.focus({preventScroll:true})
    panel.scrollIntoView({block:'start'})
  }
}

type PlanningSummary = {
  projectId:string; persisted:boolean; revision:number; tripDays:number|null
  requirements?:{teachers?:{value:unknown;status:string}}
}

// Only display persisted planning metadata for the open project. Print quantities
// still come from the material desk, including any manual overrides.
function usePlanningSummary(projectId:string) {
  const [summary,setSummary]=useState<PlanningSummary>()
  useEffect(()=>{
    const controller=new AbortController()
    request<PlanningSummary>('/api/projects/'+encodeURIComponent(projectId)+'/planning',
      {signal:controller.signal,cache:'no-store'}).then(data=>{
        if(!controller.signal.aborted&&data?.projectId===projectId&&data.persisted&&Number.isInteger(data.revision))
          setSummary(data)
      }).catch(()=>{ /* A standalone desk may have no planning service. */ })
    return ()=>controller.abort()
  },[projectId])
  return summary?.projectId===projectId?summary:undefined
}

export function ChecklistHeading({single}:{single:boolean}){
  const {doc,setIntent}=useDesk()
  const plan=usePlanningSummary(doc.projectId)
  const teachers=plan?.requirements?.teachers
  const teacherCount=teachers?.status==='confirmed'&&typeof teachers.value==='number'&&Number.isInteger(teachers.value)&&teachers.value>0?teachers.value:undefined
  const fields=doc.brief?.fields
  const adults=fields?.adults
  const staff=adults?.sources.some(s=>s.source.includes('教师人数')&&s.value===adults.value)?'教师':'成人'
  const students=fields?.headcount.value||doc.project.headcount
  return <>
    <div className="aq-title">
      <h2>{single?'单件设计':'物料清单'}</h2>
      <button type="button" onClick={()=>setIntent(single?'brief':'add')}>{single?'返回整套设计':'更多单件物料'} ›</button>
    </div>
    <div className="aq-brief">
      <small>{plan?'已读取方案 V'+plan.revision:fields?'已读取活动资料':'项目资料'}</small>
      <h3>{fields?.name.value||doc.project.name}</h3>
      <div>{!!students&&<span>{students} 名学生</span>}
        {teacherCount?<span>{teacherCount} 名教师</span>:adults?.value&&<span>{adults.value} 名{staff}</span>}
        {plan?.tripDays&&Number.isInteger(plan.tripDays)&&plan.tripDays>0?<span>{plan.tripDays} 天</span>:fields?.activityDate.value&&<span>{fields.activityDate.value}</span>}
        {!single&&<button type="button" onClick={showFacts}>核对数量依据 ›</button>}
      </div>
    </div>
  </>
}

export function ChecklistRow({row,change,canDefer}:{row:Choice;change:(row:Choice,edit:Plan['edits'][string])=>void;canDefer:boolean}){
  const {doc}=useDesk()
  const {materialId:id,purpose}=row
  const name=label(row)
  const unit=units[id]??'张'
  const sizes=MATERIAL_BY_ID.get(id)!.sizes
  const option=purposeOptions(row)
  const valid=supported(id,row.sizeIndex)
  const method=!valid?'需另做':id==='handbook'?'手册封面':id==='badge'||id==='certificate'?'分人母版':'整套起稿'
  return <div className="aq-row" data-picked={row.picked&&!row.later}>
    <div className="aq-name">
      <input type="checkbox" aria-label={'选择'+name} checked={row.picked} onChange={e=>change(row,{picked:e.target.checked,later:false})}/>
      <img width={34} height={52} src={examples[thumbs[id]]} alt=""/>
      {option.length>1?<select aria-label={name+'用途'} value={purpose}
        onChange={e=>change(row,{purpose:e.target.value,quantity:undefined})}>
        {option.map(p=><option key={p} value={p}>{id==='badge'?p+'胸牌':p}</option>)}
      </select>:<span>{name}</span>}
    </div>
    <label><small>成品尺寸</small><select disabled={!!row.rowId} aria-label={name+'规格'} value={row.sizeIndex} onChange={e=>change(row,{sizeIndex:Number(e.target.value)})}>
      {sizes.map((size,i)=><option key={i} value={i}>{sizeLabel(size)}{!supported(id,i)&&' · 需另做'}</option>)}
    </select></label>
    <div className="aq-basis"><small>数量依据</small>{row.basis.replace(/^建议 · /,'')}
      {row.picked&&(canDefer||row.later)&&<label><input type="checkbox" aria-label={name+'留到下批'} checked={!!row.later}
        onChange={e=>change(row,{later:e.target.checked})}/>留到下批</label>}</div>
    <label className="aq-quantity"><small>计划印量</small><input aria-label={name+'印量'} type="number" min={1} max={100000}
      placeholder="待核对" disabled={!!row.rowId} value={row.quantity} onChange={e=>change(row,{quantity:e.target.value})}/> {unit}</label>
    <details><summary>{method}</summary>
      <small>{valid?scope(row):'请更换规格或按原尺寸另做'}</small>
      <PressNotice doc={doc} materialId={id} sizeIndex={row.sizeIndex}/>
    </details>
  </div>
}
