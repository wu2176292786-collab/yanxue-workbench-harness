import {useState} from 'react'
import {Frame,Check,FileText,Flag,IdCard,BookOpen} from 'lucide-react'
import {useDesk} from './context.tsx'
import {items,type DeskItem,type Design} from './items.ts'
import {themes,type Coast,withCoast} from './coast.ts'
import {formatNames,sizeOptions} from './formats.ts'
import {DesignPreview} from './DesignPreview.tsx'
import {MATERIAL_BY_ID,defaultSizeIndex} from '../studio/materials.ts'
import {DeskDialog} from './DeskDialog.tsx'

const kinds=[
  ['poster',FileText,['活动海报','招生海报']],
  ['badge',IdCard,['学生','教师','工作人员']],
  ['handbook',BookOpen,[]],
  ['banner',Flag,['欢迎条幅']]
] as const
const sample={materialId:'poster',sizeIndex:defaultSizeIndex(MATERIAL_BY_ID.get('poster')!),name:'插画风格',versions:[{version:0}]} as DeskItem
export function Swatches({index}:{index:Coast}) {
  return <span className="dw-swatches">{themes[index].colors.map(color=><i key={color} style={{background:color}}/>)}</span>
}
export function Themes({index,change,disabled}:{index?:Coast;change(i:Coast):void;disabled?:boolean}) {
  return <div className="dw-themes">{([0,1,2] as const).map(i=>
    <button type="button" key={i} aria-pressed={i===index} onClick={()=>change(i)} disabled={disabled}>
      <span><DesignPreview item={sample} design={withCoast({title:'',background:null},i)}/>{i===index&&<i><Check size={13}/></i>}</span>
      {themes[i].name}
    </button>)}</div>
}
type Field={sizeIndex:number;purpose?:string;count?:string;rowId?:string}
export function Starter({kit,close,choose,workspace,preset}:{kit:boolean;workspace?:()=>void;preset?:{id:string;index:number};close():void;choose(item:DeskItem):void}) {
  const {doc,run,proposalRowId}=useDesk()
  const rows=doc.sheetRows?.filter(r=>!items(doc).some(i=>i.rowId===r.id))??[]
  const suggested=rows.find(r=>r.id===proposalRowId && Object.hasOwn(formatNames,r.materialId))
  const [selected,setSelected]=useState(kit?kinds.map(([k])=>String(k)):[preset?.id??suggested?.materialId??'poster'])
  const [options,update]=useState<Record<string,Field>>(()=>Object.fromEntries(kinds.map(([id,,use])=>{
    const sizes=sizeOptions(id,doc.longBanner)
    const def=defaultSizeIndex(MATERIAL_BY_ID.get(id)!)
    return [id,{sizeIndex:preset?.id===id?preset.index:sizes.some(s=>s.index===def)?def:sizes[0]?.index,purpose:use[0],rowId:!preset&&suggested?.materialId===id?suggested.id:undefined}]
  })))
  const [theme,setTheme]=useState<Coast>(0)
  const [busy,setBusy]=useState(false)
  const [error,show]=useState('')
  const fields=doc.brief?.fields
  const count=fields?.headcount
  const copies=(id:string,v:Field)=>rows.find(r=>r.id===v.rowId)?.quantity ??
    v.count ?? (id==='badge'&&v.purpose==='学生'&&count?.confirmed&&Number(count.value)>0?count.value:'1')
  const save=async()=>{
    if(busy||!selected.length)return
    setBusy(true)
    show('')
    try{
      const next=await run('createSet',{expectedActorId:doc.access.actorId,briefVersion:doc.brief?.version,theme,
        rows:selected.map(materialId=>{
          const opt=options[materialId]
          return {materialId,sizeIndex:opt.sizeIndex,rowId:opt.rowId||null,purpose:opt.purpose,
            quantity:opt.count===undefined?undefined:Number(opt.count)}
        })})
      const made=items(next).slice(-selected.length)
      close()
      choose(made[0])
    }catch(e){show(e instanceof Error?e.message:'添加失败，请核对项目');setBusy(false)}
  }
  return <DeskDialog title={kit?'设计一整套':'添加物料'} close={close} busy={busy} suit="dw-starter">
    <form onSubmit={e=>{e.preventDefault();void save()}}>
      <strong>{doc.project.name}</strong><small>请选择要制作的物料，可多选。这里只创建可编辑的草稿，免费。</small>
      {workspace&&<button type="button" className="dw-to-board" disabled={busy} onClick={workspace}><Frame size={16}/>自定义尺寸<span>去自由工作区试排 →</span></button>}
      {preset&&<small className="dw-to-board">沿用画板规格，用项目资料另建草稿。工作区中的图片与排布不会自动带入。</small>}
      <fieldset disabled={busy} className="dw-options">
        {kinds.map(([id,Icon,purposes])=>{
          const value=options[id], checked=selected.includes(id)
          const change=(p:Partial<Field>)=>update({...options,[id]:{...value,...p}})
          const available=rows.filter(r=>r.materialId===id)
          return <section key={id} data-on={checked}>
            <label><input type="checkbox" checked={checked} onChange={()=>setSelected(checked?selected.filter(k=>k!==id):[...selected,id])}/>
              <Icon size={17}/>{formatNames[id]}</label>
            {checked&&<div>
              {!!available.length&&<label>清单来源<select aria-label={formatNames[id]+'来源'} value={value.rowId??''}
                onChange={e=>change({rowId:e.target.value,count:undefined})}>
                <option value="">独立新增</option>
                {available.map(r=><option key={r.id} value={r.id}>清单 {r.id} · {r.quantity} 份</option>)}
              </select></label>}
              {purposes.length>1&&<label>{id==='badge'?'角色':'用途'}<select aria-label={id==='badge'?'胸牌角色':'海报用途'} value={value.purpose}
                onChange={e=>change({purpose:e.target.value,count:undefined})}>{purposes.map(name=><option key={name}>{name}</option>)}</select></label>}
              <label>规格<select required aria-label={formatNames[id]+'规格'} value={value.sizeIndex} onChange={e=>change({sizeIndex:Number(e.target.value)})}>
                {sizeOptions(id,doc.longBanner).map(s=><option key={s.index} value={s.index}>{s.label}</option>)}</select></label>
              <label>份数<input type="number" required min={1} max={100000} aria-label={formatNames[id]+'印刷份数'}
                value={copies(id,value)} disabled={!!value.rowId} onChange={e=>change({count:e.target.value})}/></label>
            </div>}
          </section>})}
      </fieldset>
      <strong>起始风格</strong>
      <Themes index={theme} change={setTheme} disabled={busy}/>
      {error&&<p role="alert">{error}</p>}
      <button type="submit" disabled={busy||!selected.length} className="md-primary">{busy?'正在建稿…':'创建 '+selected.length+' 件草稿'}</button>
    </form>
  </DeskDialog>
}

export function Cover({title,date}:{title:string;date?:string}) {
  const design=withCoast({title,background:null,date},0)
  design.styles={title:{x:8,y:10,size:Math.max(35,Math.min(115,Math.floor(1550/title.length))),color:themes[0].colors[0],align:'left',font:'serif'}}
  return <DesignPreview item={sample} design={design}/>
}
