import { useRef, useState, type ReactNode } from 'react'
import { examples } from '../boardArt.ts'
import { samples } from '../samples.ts'
import { MATERIAL_BY_ID } from '../studio/materials.ts'
import { CustomPlan } from './CustomPlan.tsx'
import { useDesk } from './context.tsx'
import { items } from './items.ts'
import { formatNames } from './formats.ts'
import { hasRecent } from './DesignSlot.tsx'

const priority = ['poster','badge','flag','handbook','certificate','banner','checkin','rollup']
const illustration=(id:string)=>priority.includes(id)?examples[priority.indexOf(id)+3]:samples[id]
const catalog = [...priority,...Object.keys(samples).filter(k=>!priority.includes(k))]

export function Atelier({summary,choose}:{summary:ReactNode;choose:(id:string)=>void}){
  const {doc,setIntent,openStudio,reload}=useDesk()
  const [more,expand]=useState(false)
  const [kind,pick]=useState('')
  const picker=useRef<HTMLDialogElement>(null)
  const writable=doc.access.canWrite
  const list=items(doc)
  const select=(id:string)=>{
    if(Object.hasOwn(formatNames,id)&&writable){
      picker.current?.close()
      choose(id)
    }else{
      pick(id)
      if(!picker.current?.open)picker.current?.showModal()
    }
  }
  const tile=(id:string)=><button type="button" key={id} onClick={()=>select(id)}>
    <img alt="" width={60} src={illustration(id)}/><span>{MATERIAL_BY_ID.get(id)?.name}</span>
  </button>
  return <section className="inkAtelier">
    <button className="create39" type="button" onClick={()=>setIntent('brief')}>丹青共创 · 从课程设计整套物料 →</button>
    <div className="inkTitle">{summary}</div>
    <div className="inkPaths">
      <button type="button" onClick={()=>setIntent('brief')}><strong>整套设计</strong><small>统一风格，批量制作</small>
        <b>核对物料清单 →</b><img alt="" width={72} src={examples[1]}/><img alt="" width={72} src={examples[2]}/></button>
      <button type="button" onClick={()=>{pick('');picker.current?.showModal()}}><strong>单件设计</strong><small>任选一款，直接编辑</small>
        <b>选择物料 →</b><img alt="" width={72} src={examples[2]}/></button>
    </div>
    <div className="inkRow"><h3>继续设计</h3>
      {list.length>0?
      <button type="button" onClick={()=>setIntent(hasRecent(doc)?'recent':'single')}>我的稿件 · {list.length}</button>:<small>暂无项目稿件</small>}</div>
    <div className="inkRow"><h3>常用物料</h3><button type="button" aria-expanded={more} onClick={()=>expand(!more)}>{more?'收起':'全部 16 种物料 →'}</button></div>
    <div className="inkSamples">{(more?catalog:priority).map(tile)}</div>
    <dialog ref={picker} aria-label="选择单件物料" className="inkPick" onClose={()=>pick('')}>
      <div className="inkRow"><h3>选择单件物料</h3><button type="button" aria-label="关闭" onClick={()=>picker.current?.close()}>×</button></div>
      {kind?<><div className="inkRow"><button type="button" onClick={()=>pick('')}>← 返回选择</button><strong>{MATERIAL_BY_ID.get(kind)?.name}</strong></div>
        <img alt="" className="inkLarge" src={illustration(kind)}/>
        {writable&&kind!=='keyvisual'&&<CustomPlan preset={kind} key={kind} projectId={doc.projectId} refresh={reload}/>}
        <button type="button" onClick={()=>{picker.current?.close();openStudio()}}>打开图像工作台 →</button></>:<div className="inkSamples">{catalog.map(tile)}</div>}
    </dialog>
  </section>
}
