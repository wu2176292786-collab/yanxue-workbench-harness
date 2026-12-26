import {suggestionText} from './brief.ts'
import {visuals} from './visual.ts'
import {defaultSizeIndex, MATERIAL_BY_ID, sizeLabel} from '../studio/materials.ts'
import type {DeskDoc} from './api.ts'
import {formatNames} from './formats.ts'
import {itemLabel,items} from './items.ts'

const purposes:Record<string,string[]> = {
  poster:['活动海报','招生海报'],banner:['欢迎条幅'],badge:['学生','教师','工作人员'],handbook:[],
}
type Source = NonNullable<DeskDoc['sheetRows']>[number]
export interface Choice {
  key:string
  materialId:string
  purpose?:string
  sizeIndex:number
  quantity:string
  picked:boolean
  later?:boolean
  rowId?:string
  basis:string
}
export type Plan = {
  theme?:string
  single?:string
  extra:{key:string;materialId:string}[]
  edits:Record<string,Partial<Pick<Choice,'purpose'|'sizeIndex'|'quantity'|'picked'|'later'>>>
}
export const purposeOptions = (choice:Choice)=>purposes[choice.materialId] ?? []
export const label = ({materialId,purpose}:Choice)=>materialId==='badge' ? purpose+'胸牌母版' : purpose ?? formatNames[materialId]
export function scope({materialId,quantity}:Choice) {
  if (materialId==='badge') return '胸牌'+(quantity?'计划印 '+quantity+' 份':'印量待核对')+'，本次提供 1 款母版。名单分人另做'
  if (materialId==='handbook') return '仅含封面，内页另做'
  if (materialId==='banner') return '现场欢迎 · 仅支持标准 800 × 70 cm'
  return '活动宣传 · 请按场地核对份数'
}
export function supported(id:string,index:number) {
  const material=MATERIAL_BY_ID.get(id)
  return material && Object.hasOwn(formatNames,id) && material.sizes[index] &&
    (!(id==='banner' || id==='handbook') || index===defaultSizeIndex(material))
}

// 按原清单行关联。只有没有来源也没有现稿的品类才建议独立起稿。
export function checklist(doc:DeskDoc,plan:Plan) {
  const existing=items(doc)
  const sources=doc.sheetRows ?? []
  const linked=existing.filter(i=>i.rowId).map(itemLabel)
  const separate:{text:string;id:string;rowId?:string}[]=[]
  const rows:Choice[]=[]
  const append=(key:string,materialId:string,source?:Source,extra=false)=>{
    const edits=plan.edits[key]
    const purpose=edits?.purpose ?? purposes[materialId]?.[0]
    const advice=!extra && doc.brief?.items.find(i=>i.id===materialId)
    const perStudent=materialId==='handbook' || purpose==='学生'
    const count=doc.brief?.fields.headcount
    const suggested=advice && purpose===purposes[materialId]?.[0] && advice.quantity
    const quantity=suggested || (perStudent ? count?.confirmed && count.value :
      materialId==='badge' ? '' : 1)
    const basis=source ? '已确认清单 · '+source.quantity+' 份' : extra ? '独立新增' :
      advice && purpose===purposes[materialId]?.[0] ? '建议 · '+suggestionText(advice.reason)+' · '+advice.basis :
      '建议 · '+(perStudent ? '学生每人 1 份' : materialId==='badge' ? '人员另计' : '每场 1 份')
    rows.push({key,materialId,purpose,basis,rowId:source?.id,picked:edits?.picked ?? true,later:edits?.later,
      sizeIndex:source?.sizeIndex ?? edits?.sizeIndex ?? defaultSizeIndex(MATERIAL_BY_ID.get(materialId)!),
      quantity:source ? String(source.quantity) : edits?.quantity ?? String(quantity || '')})
  }
  for (const source of sources) {
    const {materialId:id,id:rowId,quantity,sizeIndex,customSize,proposed}=source
    if (existing.some(i=>i.rowId===rowId)) continue
    if (!proposed && !customSize && sizeIndex!==undefined && supported(id,sizeIndex)) {
      append('row:'+rowId,id,source)
      continue
    }
    const material=MATERIAL_BY_ID.get(id)
    const size=sizeIndex===undefined ? undefined : material?.sizes[sizeIndex]
    const spec=customSize ? customSize.w+' × '+customSize.h+' '+customSize.unit : size ? sizeLabel(size) : '规格待核对'
    const reason=proposed?'助手提议 · 待确认':'需另做 · 暂不支持该规格'
    separate.push({id,rowId,text:[reason,material?.name ?? id,quantity+' 份',spec].join(' · ')})
  }
  for (const id of Object.keys(formatNames)) {
    // 用户把学生胸牌留到下批时，刚保存的教师胸牌不应吞掉该选择。
    const waiting=plan.edits[id]?.picked===true
    const suggested=!sources.some(r=>r.materialId===id) && !existing.some(i=>i.materialId===id) &&
      (doc.state.briefChoices as Record<string,{include:boolean}> | undefined)?.[id]?.include!==false
    if (waiting || suggested) append(id,id)
  }
  const certificate=doc.brief?.items.find(i=>i.id==='certificate')
  if (certificate && !sources.some(r=>r.materialId==='certificate')) separate.push({id:'certificate',
    text:'需另做 · 研学证书 · '+(certificate.quantity?certificate.quantity+' 份':'印量待核对')+' · '+suggestionText(certificate.reason)})
  for (const {key,materialId} of plan.extra) append(key,materialId,undefined,true)
  if (plan.single) {
    const available=rows.filter(r=>r.rowId)
    for (const id of Object.keys(formatNames)) append('add:'+id,id,undefined,true)
    return {rows:rows.filter(r=>r.key===plan.single),available,linked,separate}
  }
  return {rows,linked,separate,available:[]}
}

export function setPayload(doc:DeskDoc,plan:Plan,selected:Choice[],theme:string) {
  const direction=visuals(doc).at(-1)
  return {
    projectId:doc.projectId,expectedActorId:doc.access.actorId,briefVersion:doc.brief?.version,
    theme:theme==='neutral' || theme==='visual' ? theme : Number(theme),
    visualVersion:theme==='visual'?direction?.version:undefined,
    rows:selected.map(({key,materialId,purpose,sizeIndex,rowId,quantity})=>{
      const count=doc.brief?.fields.headcount
      const bind=purpose==='学生' && !rowId && count?.confirmed && count.value===quantity &&
        plan.edits[key]?.quantity===undefined
      return {materialId,purpose,sizeIndex,rowId,
        quantity:quantity && !bind ? Number(quantity) : undefined,quantityPending:quantity ? undefined : true}
    }),
  }
}
