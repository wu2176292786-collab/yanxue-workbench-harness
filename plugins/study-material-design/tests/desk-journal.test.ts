import {test,type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DeskJournal,snapshot} from '../src/desk-journal.ts'
import {parseAdvice,consult} from '../src/desk-consult.ts'
import {propose} from '../src/client/desk/agentEdits.ts'
import {defaultModel} from '../src/desk-roles.ts'
const item={id:'i',status:'editing',name:'宣传海报',materialId:'poster',quantity:1,sizeIndex:0,
 versions:[{version:1,design:{title:'古桥',body:'不可发送的学生信息',background:null}}]} as any
const doc={projectId:'A',project:{school:'青禾中学',theme:'古桥'},access:{actorId:'u',canWrite:true},revision:3,state:{items:[item]}} as any
const s=snapshot(doc,'i','title')
const input={question:'请将主标题改成古桥寻踪',role:'material-designer',consent:'bill-text'}
const data={reply:'建议修改',edits:[{target:'title',property:'text',value:'古桥寻踪'},{target:'title',property:'color',value:'#185242'}]}
const parsed=parseAdvice(JSON.stringify(data),input.role)
function stores(t:TestContext){
 const home=mkdtempSync(join(tmpdir(),'designer-'))
 const open=()=>{const j=new DeskJournal(home);t.after(()=>j.db.close());return j}
 t.after(()=>rmSync(home,{recursive:true,force:true}))
 return {a:open(),b:open(),open}
}
test('同一项目共享偏好，另一项目、成员、物料不能串话。历史在重载后可读',async t=>{
 const {a,b,open}=stores(t)
 a.remember(s,'青绿水墨','')
 assert.throws(()=>b.remember(s,'过期偏好',''))
 assert.throws(()=>a.remember(s,'13800000000','青绿水墨'))
 await a.ask(s,input,async()=>parsed)
 const other=snapshot({...doc,projectId:'B'},'i','title')
 assert.deepEqual(b.read(other),{note:'',history:[]})
 assert.equal(b.read({...s,item:'different'}).note,'青绿水墨')
 assert.equal(b.read({...s,item:'different'}).history.length,0)
 assert.equal(b.read(snapshot({...doc,access:{canWrite:true,actorId:'u2'}},'i','title')).note,'')
 assert.throws(()=>snapshot({...doc,access:{actorId:'u',canWrite:false}},'i','title'))
 assert.throws(()=>snapshot(doc,'not-mine','title'))
 const c=open()
 assert.equal(c.read(s).history[0].question,input.question)
 await c.ask(s,{...input,question:'再向下移一点'},async(_q,_e,_f,context:any)=>{
  assert.equal(context.recent.length,1)
  assert.equal(context.preference,'青绿水墨')
  assert.equal(context.canvas.title.text,'古桥')
  assert(!JSON.stringify(context).includes('不可发送'))
  return parsed
 })
})
test('并发、重放、超时和重启最多发出一次计费请求',async t=>{
 const {a,b,open}=stores(t)
 let calls=0,release!:()=>void
 const gate=new Promise<void>(resolve=>{release=resolve})
 const send=async()=>{calls++;await gate;return parsed}
 const p=a.ask(s,input,send)
 await assert.rejects(b.ask(s,input,send))
 await assert.rejects(b.ask(s,{...input,question:'抢写'},send))
 release()
 const first=await p
 const replay=await open().ask(s,input,send)
 assert(replay.reused);assert.deepEqual(first.turn,replay.turn);assert.equal(calls,1)
 const bad={...input,question:'断网了'}
 await assert.rejects(a.ask(s,bad,async()=>{calls++;throw Error('network')}))
 await assert.rejects(open().ask(s,bad,send))
 assert.equal(b.read(s).pending?.state,'unknown')
 assert.equal(calls,2)
})
test('创建批次和每行先占位。仅未发起的行可续做',t=>{
 const {a,b,open}=stores(t)
 const request={items:[{materialId:'poster',extra:' 水墨 '},{materialId:'banner'}]}
 const id=a.reserve('A',request)
 request.items[0].extra='水墨'
 assert.throws(()=>b.reserve('A',request))
 a.bind(id,[{rowId:'p',revision:1},{rowId:'b',revision:1}])
 assert.throws(()=>a.claim('B','p',{expectedRevision:1}))
 assert.throws(()=>b.claim('A','b',{expectedRevision:2}))
 a.claim('A','p',{expectedRevision:1})
 assert.throws(()=>b.claim('A','p',{expectedRevision:1}))
 assert.deepEqual(open().resumable('A'),[{rowId:'b',revision:1}])
 b.claim('A','b',{expectedRevision:1})
 assert.deepEqual(a.resumable('A'),[])
})
test('多图层修改成组预览，不覆盖未保存、已变版和烘焙文字',()=>{
 const turn={...parsed,version:1,layer:'title',key:'a',at:0,question:'修改'}
 const design=item.versions[0].design
 const result=propose(item,design,'title',turn)!
 assert.equal(result.diff.length,2)
 assert.equal(result.next.title,'古桥寻踪')
 assert.equal(result.next.styles?.title?.color,'#185242')
 assert.equal(design.title,'古桥')
 assert.equal(propose(item,{...design,title:'unsaved'},'title',turn),undefined)
 assert.equal(propose(item,design,'title',{...turn,version:0}),undefined)
 const baked={...design,background:{},pictureText:{words:{title:'旧'}}}
 assert.equal(propose({...item,versions:[{version:1,design:baked}]},baked,'title',turn),undefined)
 for(const property of ['font','x','size','align','html','color']){
  assert.throws(()=>parseAdvice(JSON.stringify({reply:'ok',edits:[{target:'title',property,value:'INVALID'}]}),input.role))
 }
})
test('网关携带幂等键，覆盖动作不授予其他角色',async()=>{
 const answer=await consult({...input,quantity:1,layer:'主标题',material:'海报',text:'古桥'},{
  YX_GATEWAY_BASE_URL:'https://gateway.invalid',YX_GATEWAY_VIRTUAL_KEY:'test'
 },async(_url,init)=>{
  assert.equal(new Headers(init?.headers).get('idempotency-key'),'stable')
  assert.match(String(init?.body),/青禾/)
  return Response.json({model:defaultModel,choices:[{message:{content:JSON.stringify(data)}}]})
 },{school:'青禾'},'stable')
 assert.equal(answer.edits?.length,2)
 assert.equal(parseAdvice(JSON.stringify(data),'safety-reviewer').edits,undefined)
})
