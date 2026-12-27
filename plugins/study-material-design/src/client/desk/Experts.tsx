import {useEffect,useRef,useState} from 'react'
import {type Advice,defaultModel,roles} from '../../desk-roles.ts'
import {useDesk} from './context.tsx'
import {current,type Design,type DeskItem} from './items.ts'
import {layerNames,changeStyle,type Layer} from './layout.ts'
import {printed} from './pictureText.ts'
import type {Editor} from './useDesignEditor.ts'
import {ArtPair} from './ArtPair.tsx'

export function proposal(x:Design,item:DeskItem,layer:Layer,c:Advice['change']){
  if(!c)return
  if(c.field==='size'||c.field==='color'){
    if(layer==='background'||layer==='logo'||printed(x,layer)||!x[layer])return
    return changeStyle(x,layer,c.field==='color'?{color:c.value}:{size:Number(c.value)},item)
  }
  if(printed(x,c.field))return
  return {...x,[c.field]:c.value}
}
const designer='material-designer'
export function Experts({item,design,editor,disabled}:{item:DeskItem;design:Design;editor:Editor;disabled:boolean}){
 const {doc}=useDesk()
 const [role,select]=useState(designer),[question,ask]=useState(''),[error,fail]=useState('')
 const [history,record]=useState<(Advice&{question:string;stamp:string})[]>([])
 const [busy,wait]=useState(false),inflight=useRef<AbortController|null>(null)
 const layer=editor.layer,base='/study/api/projects/'+encodeURIComponent(doc.projectId)+'/studio/desk'
 const stamp=JSON.stringify([doc.projectId,item.id,current(item).version,design,layer])
 const latest=history.at(-1)
 const next=latest?.stamp===stamp&&latest.change?proposal(design,item,layer,latest.change):undefined
 useEffect(()=>()=>inflight.current?.abort(),[])
 async function send(){
  if(!question.trim()||disabled||inflight.current)return
  const ac=inflight.current=new AbortController()
  const signal=AbortSignal.any([ac.signal,AbortSignal.timeout(105000)])
  wait(true);fail('')
  try{
   const view=await fetch(base,{headers:{'x-consult-ticket':'request'},cache:'no-store',signal})
   const ticket=view.headers.get('x-desk-consult')
   if(!ticket||!view.ok)throw Error('请刷新工作台，核对项目权限')
   const snapshot=await view.json()
   if(snapshot.revision!==doc.revision||snapshot.projectId!==doc.projectId)throw Error('项目已更新，请重新加载')
   const text=layer==='background'||layer==='logo'?'':design[layer]??''
   const response=await fetch(base+'/consult',{method:'POST',signal,headers:{'content-type':'application/json','x-desk-consult':ticket},
    body:JSON.stringify({role,material:item.name,layer:layerNames[layer],quantity:item.quantity,text,question,consent:'bill-text'})})
   const a=await response.json()
   if(!response.ok||a.model!==defaultModel||a.role!==role)throw Error(a.message||'未收到所选专家的回复')
   record(h=>[...h.slice(-6),{...a,question,stamp}]);ask('')
  }catch(e){fail(e instanceof Error?e.message:'请核对积分和网络')}
  finally{if(inflight.current===ac){inflight.current=null;wait(false)}}
 }
 return <div className="yx-desk-experts">
 <style>{'.yx-desk-experts{display:grid;gap:9px;padding:12px;border:1px solid #a6b9aa;border-radius:10px;background:#f9faf4;color:#183c32;min-width:0;overflow-wrap:anywhere}.yx-desk-experts :is(select,input,textarea,button,img){max-width:100%;box-sizing:border-box;white-space:normal;min-width:0}.yx-desk-experts button{min-height:36px}.yx-desk-experts .jade{background:#215345;color:#fff;border-radius:7px}.yx-desk-experts details>summary{cursor:pointer;font-weight:600;padding:8px 0}.yx-desk-experts article{padding:9px;background:#e6efe6;border-radius:8px}.yx-desk-experts textarea{width:100%;font-size:16px}.yx-desk-experts .press{display:grid;gap:9px}.yx-desk-experts label{display:block}.yx-desk-experts input[type=checkbox]{width:auto}'}</style>
 <strong>云端专家 · {layerNames[layer]}</strong>
 <select aria-label="研学专家" value={role} disabled={busy} onChange={e=>select(e.target.value)}>{roles.map(([id,name])=><option key={id} value={id}>研学{name}</option>)}</select>
 <small>{defaultModel} · 按用量计费</small>
 {history.map((h,i)=><details key={i} open={i===history.length-1}><summary>{roles.find(r=>r[0]===h.role)?.[1]} · {h.question.slice(0,16)}</summary><article>{h.reply}</article></details>)}
 {latest&&latest.role!==designer&&<button disabled={busy} onClick={()=>{select(designer);ask(('参考'+roles.find(r=>r[0]===latest.role)?.[1]+'建议，给出当前画布的一个改动。'+latest.reply).slice(0,420))}}>转交物料设计师起草</button>}
 {latest?.change&&<div>{latest.stamp!==stamp?'稿件或选层已变化，旧建议已失效。':next?<><p>建议修改 {latest.change.field} · {latest.change.value}</p>
 <button className="jade" disabled={busy||disabled} onClick={()=>editor.update(next)}>应用到画布</button></>:'请先选可编辑文字或更换无字底图。'}</div>}
 <textarea rows={3} maxLength={420} disabled={busy||disabled} aria-label="云端专家要求" value={question} placeholder={roles.find(r=>r[0]===role)?.[2]} onChange={e=>ask(e.target.value)}/>
 <small>仅发送本次问题、物料名、数量及选层文字。请勿包含学生信息。</small>
 <button type="button" className="jade" onClick={send} disabled={!question.trim()||busy||disabled||!doc.access.canWrite}>{busy?'专家正在处理…':'发送给云端专家'}</button>
 {error&&<div role="alert">{error}</div>}
 {role===designer&&<ArtPair design={design} disabled={disabled||busy} key={item.id}/>}
 </div>
}
