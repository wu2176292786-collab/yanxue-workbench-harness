import {useEffect,useRef,useState} from 'react'
import {imageModel} from '../../desk-roles.ts'
import {useDesk} from './context.tsx'
import type {Design} from './items.ts'
import {unitPrice} from '../studio/batch.ts'
import {addSheetItems, getSheet, type SheetItem} from '../studio/sheet-api.ts'
import {previewPrint,queuePress,type PrintProof} from '../studio/print-api.ts'
import {PressStatus} from '../studio/PressJob.tsx'
import {proofPaper} from './proofPaper.ts'

type Receipt={row:SheetItem;image:string;revision:number;proof?:PrintProof;ink?:boolean;position?:number}
export async function drawOnce(project:string,row:SheetItem,price:number,signal:AbortSignal){
 const banner=row.materialId==='banner'
 if(!row.revision||!row.confirmed||row.assetId||row.run||(!banner&&row.materialId!=='poster'))throw Error('请先核对清单及版本')
 const r=await fetch('/study/api/projects/'+encodeURIComponent(project)+'/studio/sheet/items/'+encodeURIComponent(row.rowId)+'/prompt',{
  method:'POST',signal,headers:{'content-type':'application/json','x-material-designer':'draw'},
  body:JSON.stringify({model:imageModel,price,consent:'single-paid-flare',expectedRevision:row.revision,
     ratios:[banner?'3:2':'2:3'],bannerLayout:false})})
 const data=await r.json()
 if(!r.ok||!data.image||data.revision!==row.revision+1)throw Error(data.message||'结果不明确，请查账，未重试')
 return {image:data.image,revision:data.revision,row} as Receipt
}
function Preview({proof}:{proof:PrintProof}){
 const [url,set]=useState('')
 useEffect(()=>{const u=URL.createObjectURL(proof.png);set(u);return()=>URL.revokeObjectURL(u)},[proof])
 return url?<a href={url} download={proof.mode+'-校样.png'}><img src={url} alt="排版样稿"/>下载排版样稿</a>:null
}
export function ArtPair({design,disabled}:{design:Design;disabled:boolean}){
 const {doc}=useDesk(),id=doc.projectId
 const [prompt,setPrompt]=useState('青绿水墨，朱砂点景，远山与云雾，呼应活动主题，无字留白')
 const [price,setPrice]=useState<number>(),[outputs,show]=useState<Receipt[]>([]),[message,note]=useState('')
 const [busy,wait]=useState(false),[paid,approve]=useState(''),[ok,check]=useState('')
 const [started,begin]=useState(false)
 const [available,listRows]=useState<SheetItem[]>([])
 const [resume,confirmRow]=useState('')
 const op=useRef<AbortController|null>(null)
 useEffect(()=>()=>op.current?.abort(),[])
 const org=doc.project.school||'',date=doc.project.activityDate||''
 const text={title:design.title.trim(),subtitle:design.subtitle?.trim()||'',date}
 const stamp=JSON.stringify([id,text,org,prompt,price])
 const ready=!!text.title&&text.title.length<=30&&text.subtitle.length<=30&&!!org&&!!date&&!!prompt.trim()
 async function work(fn:(s:AbortSignal)=>Promise<void>){
  if(op.current)return
  const ac=op.current=new AbortController()
  note('');wait(true)
  try{await fn(ac.signal)}catch(e){note((e instanceof Error?e.message:'操作未完成')+'。未自动重试。')}
  finally{op.current=null;wait(false)}
 }
 async function run(signal:AbortSignal){
  if(approvedInvalid()||started||price===undefined)return
  if(await unitPrice(imageModel,signal)!==price)throw Error('报价已变化，请重新核价')
  begin(true);approve('')
  const {added}=await addSheetItems(id,[
   {materialId:'poster',sizeIndex:0,extra:prompt,values:text,style:'青绿水墨，标题及下方信息区留白'},
   {materialId:'banner',sizeIndex:7,extra:prompt,values:{...text,organization:org}}],signal,(url,init)=>{
     const headers=new Headers(init?.headers)
     headers.set('x-material-designer','pair')
     return fetch(url,{...init,headers})
   })
  if(added.length!==2||added[0].materialId!=='poster'||added[1].materialId!=='banner')throw Error('清单不一致，请检查')
  for(const row of added){
   if(await unitPrice(imageModel,signal)!==price)throw Error('报价已变化，停止余下任务')
   note('生成中 · '+row.name+'。请保留面板，离开不会退回已发生的费用。')
   const out=await drawOnce(id,row,price,signal)
   show(list=>[...list.filter(v=>v.row.rowId!==row.rowId),out])
  }
  note('两张底稿已返回。请逐张排版核对，成图请及时下载。')
 }
 function approvedInvalid(){return !ready||paid!==stamp||price===undefined||price>10||disabled}
 async function proof(o:Receipt,signal:AbortSignal){
  const raw=await (await fetch(o.image)).blob()
  const result=await previewPrint({projectId:id,rowId:o.row.rowId,revision:o.revision},await proofPaper(raw,o.row.materialId==='banner',o.ink!==false,o.position??50),'standard',signal)
  check('');show(all=>all.map(v=>v===o?{...v,proof:result}:v))
 }
 async function reload(){
  const sheet=await getSheet(id)
  show(all=>all.map(o=>({...o,row:sheet.items.find(r=>r.rowId===o.row.rowId)??o.row})))
 }
 async function recover(signal:AbortSignal){
  const sheet=await getSheet(id,signal)
  const pending=await fetch('/study/api/projects/'+encodeURIComponent(id)+'/studio/sheet',{headers:{'x-designer-result':'pending'},signal,cache:'no-store'})
  if(!pending.ok)throw Error('无法核对未发起任务')
  const rows:SheetItem[]=await pending.json()
  listRows(rows);confirmRow('')
  if(rows.length)setPrice(await unitPrice(imageModel,signal))
  let found=0
  for(const row of sheet.items.filter(i=>i.confirmed&&['poster','banner'].includes(i.materialId??'')&&!i.assetId&&i.revision).slice(-12)){
   const r=await fetch('/study/api/projects/'+encodeURIComponent(id)+'/studio/sheet',{headers:{'x-designer-result':row.rowId},signal,cache:'no-store'})
   if(r.status===404)continue
   if(!r.ok)throw Error('当前无法读取底图')
   const out=await r.json()
   if(out.image&&out.revision===row.revision){
    found++
    show(all=>all.some(o=>o.row.rowId===row.rowId)?all:[...all,{row,image:out.image,revision:out.revision}])
   }
  }
  note('找到 '+found+' 张当前版本底图，未发起生图。未返回的已发起任务请先查账。')
 }
 async function continueRow(row:SheetItem,signal:AbortSignal){
  if(disabled||!price||price>10||resume!==row.rowId||await unitPrice(imageModel,signal)!==price)throw Error('请重新核对单价与清单')
  confirmRow('')
  listRows(list=>list.filter(v=>v.rowId!==row.rowId))
  note('正在生成 '+row.name+'，未重新提交其他物料')
  const out=await drawOnce(id,row,price,signal)
  show(list=>[...list.filter(v=>v.row.rowId!==row.rowId),out])
  note('已完成本件，其他物料保持不变')
 }
 return <details><summary>设计师配图 · 海报与 8 米条幅</summary>
  <div className="press">
  <button disabled={busy} onClick={()=>work(recover)}>恢复项目底图 · 最近 12 项</button>
  <small>{imageModel} · 新增两行清单，按当前稿文字独立出图，配图不含学生名单。历史稿不会覆盖。</small>
  <p>{text.title}　{text.subtitle}　{org}　{date}</p>
  <label>插画要求<textarea maxLength={100} disabled={busy||started} value={prompt} onChange={e=>{setPrompt(e.target.value);approve('')}}/></label>
  {!ready&&<small>请填写标题、学校、日期与插画要求，主副标题分别不超过 30 字。</small>}
  {!started&&<><button disabled={busy||!ready||disabled} onClick={()=>work(async s=>{approve('');setPrice(await unitPrice(imageModel,s))})}>查询生图费用</button>
  {price!==undefined&&(price>10?<small>本入口限制每张 10 积分，请去原工作台重新核价。</small>:<>
   <label><input type="checkbox" disabled={busy} checked={paid===stamp} onChange={e=>approve(e.target.checked?stamp:'')}/>确认海报和条幅各 1 张，共 {price*2} 积分</label>
   <button className="jade" disabled={approvedInvalid()||busy} onClick={()=>work(run)}>确认付费并生成两张</button></>)}</>}
  <span role="status">{message}</span>
  {started&&!busy&&<button onClick={()=>{begin(false);approve('');setPrice(undefined)}}>编辑新批次 · 相同内容不重复生成</button>}
  {available.map(row=><article key={'resume-'+row.rowId}>
    <b>未发起 · {row.name}</b>
    <p>{row.values?.title}　{row.extra}</p>
    {price!==undefined&&price>0&&price<=10&&<>
    <label><input type="checkbox" checked={resume===row.rowId} disabled={busy||disabled} onChange={e=>confirmRow(e.target.checked?row.rowId:'')}/>仅生成此件 · {price} 积分</label>
    <button disabled={busy||disabled||resume!==row.rowId} onClick={()=>work(s=>continueRow(row,s))}>确认续做此件</button></>}
  </article>)}
  {outputs.map(o=><article key={o.row.rowId}>
   <b>{o.row.name}</b>
   <a href={o.image} download={o.row.name+'-插画.png'}><img alt={o.row.name} src={o.image}/>下载底图</a>
   {!o.row.press&&<>
    <label><input type="checkbox" checked={o.ink!==false} disabled={busy} onChange={e=>{
      const ink=e.target.checked
      check('');show(all=>all.map(v=>v===o?{...v,ink,proof:undefined}:v))
    }}/>墨色衬底 · 增强白字对比</label>
    {o.row.materialId==='banner'&&<label>上下取景 · {o.position??50}%
     <input type="range" min="0" max="100" disabled={busy} value={o.position??50} onChange={e=>{
      const position=Number(e.target.value)
      check('');show(all=>all.map(v=>v===o?{...v,position,proof:undefined}:v))
     }}/>
    </label>}
   </>}
   {!o.proof?!o.row.press&&<button disabled={busy} onClick={()=>work(s=>proof(o,s))}>排版并预览</button>:<>
   <Preview proof={o.proof}/>
   {!o.proof.pressAvailable&&<p>制版服务离线，请保留底图。</p>}
   {o.proof.pressAvailable&&!o.row.press&&<>
   <p>标准超分 · {o.proof.print.minimum} PPI · 出血 3 mm。{o.row.materialId==='banner'?'条幅按 1∶10 制版，输出需放大十倍。':'海报按原尺寸制版。'}{o.proof.baseScan!=='clean'?'需人工排查底图残字。':''}</p>
   <label><input type="checkbox" checked={ok===o.proof.proofId} onChange={e=>check(e.target.checked?o.proof!.proofId:'')}/>已核对文字、两端插画及裁切</label>
   <button disabled={busy||ok!==o.proof.proofId||disabled} onClick={()=>work(async s=>{
    check('')
    const press=await queuePress(o.proof!,3,s)
    show(all=>all.map(v=>v===o?{...o,row:{...o.row,press}}:v))
   })}>超分并制作 PDF</button></>}
   </>}
   {o.row.press&&<><PressStatus projectId={id} row={o.row} reload={reload}/><button disabled={busy} onClick={()=>work(reload)}>刷新制版进度</button></>}
  </article>)}
 </div></details>
}
