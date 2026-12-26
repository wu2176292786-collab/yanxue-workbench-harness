import type { Handbook, Snapshot } from './api.ts'

const names:Record<string,string>={intro:'研学导读',packing:'行前准备',schedule:'活动日程',tasks:'探究任务',safety:'安全提示',evaluation:'评价与反馈',staffing:'岗位分工',rollcall:'集合点名',guidance:'带队指引',emergency:'应急安排'}
const escapeText=(s:string)=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
const val=(s:unknown)=>typeof s==='string'||typeof s==='number'?String(s):''
function lines(text:string){
  const pages:string[]=[]
  let rows:string[]=[], used=0
  for(const line of text.replaceAll('\r','').split('\n')){
    const chars=[...line]
    do{
      const take=chars.splice(0,135).join('')
      const cost=Math.max(1,Math.ceil([...take].length/15))
      if(used+cost>9){pages.push(rows.join('\n'));rows=[];used=0}
      rows.push(take);used+=cost
    }while(chars.length)
  }
  if(rows.join('').trim())pages.push(rows.join('\n'))
  return pages
}
export function composeProject(snap:Snapshot,books:Handbook[]){
  if(books.some(b=>b.revision!==snap.revision))throw Error('策划版本已更新，请刷新后再打开。')
  const info=(key:string)=>val(snap.requirements[key]?.value)
  const student=(books[0] as Handbook & {facts?:Record<string,string>}).facts
  const theme=val(student?.theme)||'研学手册'
  const school=val(student?.school)
  const grade=val(student?.grade)
  const date=val(student?.startDate)
  const sheets=books.map((book,index)=>{
    const label=index?'教师手册':'学生手册'
    const pages=['<div></div>']
    for(const key of book.keys){
      const section=book.chapters[key]
      const body=[book.chapterFacts?.[key],section?.content].filter(Boolean).join('\n')
      const parts=lines(body.trim()||'本章待补充，请在分章编辑中完善原文。')
      parts.forEach((text,i)=>{
        const title=(names[key]||key)+(i?' · '+(i+1):'')
        pages.push('<div><div class="vpage"><div class="vfolio">'+label+' · '+(section?.stale?'待复核':section?.content?'研学记录':'待补充')+'<span></span></div><div class="vpt">'+escapeText(title)+'</div><div class="vpainting"></div><div class="vprose">'+escapeText(text)+'</div><div class="vbottom">研学实践宝　·　'+label+'</div></div></div>')
      })
    }
    return pages.join('')
  })
  return {id:snap.projectId,theme,school,grade,date,cover:[...theme].slice(0,12).join(''),students:info('students')||'—',teachers:info('teachers')||'—',rev:snap.revision,
    trip:snap.itinerary.map(t=>({title:t.title,startAt:t.startAt,endAt:t.endAt,location:t.location,kind:t.kind})),
    chapters:snap.proposal.map(m=>({title:m.title,text:[m.facts,m.section?.content].filter(Boolean).join('\n'),stale:m.section?.stale})),
    sheets,ready:books.map(b=>b.ready),versions:books.map(b=>b.version)}
}

type Draft={all:any[][];a:number;n:number;assets:Record<string,string>;uploads:Record<string,string>;settings:Record<string,unknown>;jobs:unknown[]}
const headers={'X-Book-Workspace':'1'}
export async function openBook(snap:Snapshot,books:Handbook[],close:()=>void){
  const project=composeProject(snap,books)
  const path='/book-studio/'+encodeURIComponent(project.id)+'/'
  const url=(op:string)=>path+op+'?rev='+project.rev
  async function api(op:string,body?:unknown,id?:string){
    const r=await fetch(url(op)+(id?'&id='+encodeURIComponent(id):''),{headers:{...headers,'Content-Type':'application/json'},method:body?'POST':'GET',body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(60000)})
    const data=await r.json()
    if(!r.ok)throw Error(data.error||'无法读取云端手册')
    return data
  }
  const [html,record]=await Promise.all([
    fetch('/book-studio/editor',{headers,signal:AbortSignal.timeout(90000)}).then(async r=>{
      if(!r.ok||!r.headers.get('content-type')?.startsWith('application/octet-stream'))throw Error('编辑器未加载，请刷新后重试。')
      return r.text()
    }),api('draft')])
  const stored=record.value as Draft|null
  const ids:Record<string,string>={...stored?.assets}
  if(stored){
    if(!Array.isArray(stored.all)||stored.all.length!==2||!stored.all[stored.a]?.[stored.n]||!stored.settings||!Array.isArray(stored.jobs))throw Error('草稿结构异常，已暂停载入。')
    stored.uploads={}
    for(const [k,id] of Object.entries(ids)){
      if(!/^pic\d+$/.test(k)||!/^[0-9a-f]{64}$/.test(id))throw Error('无效的配图编号')
      stored.uploads[k]=(await api('asset',undefined,id)).image
    }
    stored.all.forEach((pages,i)=>pages.forEach(p=>{
      if(!Array.isArray(p.boxes)||typeof p.name!=='string'||(p.pic?p.pic!=='cover'&&!Object.hasOwn(ids,p.pic):!Number.isSafeInteger(p.source))||
        p.art&&!Object.hasOwn(ids,p.art)||p.art&&typeof p.art!=='string'||p.pic&&typeof p.pic!=='string')throw Error('手册页缺少素材，请核对第 '+(i+1)+' 册')
    }))
  }
  let queue=Promise.resolve()
  const refs={...stored?.uploads}
  const context={
    project,stored,quick:false,cloud:[] as string[],close,onConnect:undefined as undefined|(()=>void),
    async connect(){
      try{context.cloud=(await api('models')).models||[]}catch{context.cloud=[]}
      context.onConnect?.()
      return context.cloud
    },
    result:(id:string)=>api('result',undefined,id),
    generate:(options:RequestInit)=>fetch(url('image'),options),
    save(value:Draft){
      const work=queue.then(async()=>{
        const {uploads,...rest}=value
        const assets:Record<string,string>={}
        for(const [name,image] of Object.entries(uploads)){
          if(refs[name]!==image){ids[name]=(await api('asset',{image})).id;refs[name]=image}
          assets[name]=ids[name]
        }
        const next=await api('draft',{etag:record.etag,value:{...rest,assets}})
        record.etag=next.etag
      })
      queue=work.catch(()=>{})
      return work.then(()=>true)
    }
  }
  void context.connect()
  return {html,context}
}
