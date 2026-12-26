import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp,rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { bookRoute } from '../src/host/handbook-workspace.ts'
import { composeProject } from '../src/client/book-workspace.ts'
import type { Snapshot,Handbook } from '../src/client/api.ts'
test('两册按章节分页，保留事实、教师字段和长文本，不将教师字段写入学生册',()=>{
 const snap={projectId:'p',revision:2,itinerary:[],requirements:{},proposal:[]} as unknown as Snapshot
 const student={keys:['intro'],revision:2,chapters:{intro:{content:'<试验>\n'+('观察\n'.repeat(30))}},chapterFacts:{intro:'活动日程'}} as unknown as Handbook
 const teacher={...student,chapterFacts:{intro:'教师联络字段'}}
 const project=composeProject(snap,[student,teacher])
 assert.equal(project.sheets[0].match(/观察/g)?.length,30)
 assert.match(project.sheets[0],/活动日程/)
 assert.match(project.sheets[0],/&lt;试验&gt;/)
 assert.doesNotMatch(project.sheets[0],/教师联络字段/)
 assert.match(project.sheets[1],/教师联络字段/)
 assert.throws(()=>composeProject(snap,[student,{...teacher,revision:3}]))
})
test('隔离项目、版本冲突、重复请求、原图取回和付款确认',async t=>{
 const root=await mkdtemp(join(tmpdir(),'books-'))
 let calls=0
 const oldBase=process.env.YX_IMAGE_GATEWAY_BASE_URL,oldKey=process.env.DSH_IMAGE_GEN_OPENAI_COMPAT_KEY
 process.env.YX_IMAGE_GATEWAY_BASE_URL='http://mock'
 process.env.DSH_IMAGE_GEN_OPENAI_COMPAT_KEY='test'
 const route=bookRoute({root,base:'http://test',token:()=>'test',fetcher:async url=>{
   if(String(url).endsWith('generations')){calls++;return Response.json({data:[{b64_json:'iVBORw0KGgo='}]})}
   return Response.json({projectId:'p',revision:2})
 }})
 const app=createServer(route);await new Promise<void>(r=>app.listen(0,'127.0.0.1',r))
 t.after(async()=>{app.close();await rm(root,{recursive:true,force:true})
 if(oldBase)process.env.YX_IMAGE_GATEWAY_BASE_URL=oldBase;else delete process.env.YX_IMAGE_GATEWAY_BASE_URL
 if(oldKey)process.env.DSH_IMAGE_GEN_OPENAI_COMPAT_KEY=oldKey;else delete process.env.DSH_IMAGE_GEN_OPENAI_COMPAT_KEY})
 const base='http://127.0.0.1:'+(app.address() as {port:number}).port+'/book-studio/'
 const api=(op:string,data?:unknown,project='p',rev='2')=>fetch(base+project+'/'+op+'?rev='+rev,{method:data?'POST':'GET',headers:{'X-Book-Workspace':'1','content-type':'application/json'},body:data?JSON.stringify(data):undefined})
 assert.equal((await fetch(base+'p/draft?rev=2')).status,403)
 assert.equal((await api('draft',undefined,'other')).status,403)
 const id=randomUUID(),{etag}=await (await api('draft')).json()
 const update={etag,value:{all:[[{pending:{id}}],[]],assets:{},settings:{}}}
 assert.equal((await api('draft',update,'p','1')).status,409)
 assert.equal((await api('draft',update)).status,200)
 assert.equal((await api('draft',update)).status,409)
 const q={id,model:'gpt-image-2.6-flare',size:'1536x1024',prompt:'仅测试'}
 assert.equal((await api('image',q)).status,400)
 const confirmed={...q,consent:'user-confirmed-paid-image'}
 assert.equal((await api('image',confirmed)).status,200)
 assert.notEqual((await api('image',confirmed)).status,200)
 assert.equal((await api('result',undefined,'p','2&id='+id)).status,200)
 assert.equal(calls,1)
})
