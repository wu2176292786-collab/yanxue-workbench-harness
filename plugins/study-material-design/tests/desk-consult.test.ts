import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {permissionPool,parseAdvice,consult} from '../src/desk-consult.ts'
import {deskImage,readArt} from '../src/desk-image.ts'
import {roles,defaultModel,imageModel} from '../src/desk-roles.ts'
test('一次凭据不可跨项目或复用',()=>{
 const t=permissionPool(),id=t.issue('A')
 assert.equal(t.take('B',id),false)
 assert.equal(t.take('A',id),false)
 const x=t.issue('A')
 assert.equal(t.take('A',x),true)
 assert.equal(t.take('A',x),false)
})
test('七个岗位固定默认模型，仅物料设计师可建议白名单修改',async()=>{
 const env={YX_GATEWAY_BASE_URL:'https://example.invalid/v1',YX_GATEWAY_VIRTUAL_KEY:'test'}
 const sample={question:'改标题',text:'古桥',quantity:1,layer:'标题',material:'海报',consent:'bill-text'}
 let calls=0
 const send:typeof fetch=async(url,o)=>{
  calls++
  assert.equal(url,'https://example.invalid/v1/chat/completions')
  assert.equal(JSON.parse(String(o!.body)).model,defaultModel)
  return Response.json({model:defaultModel,choices:[{message:{content:'<think>略</think>{"reply":"可改","change":{"field":"title","value":"古桥寻踪"}}'}}]})
 }
 for(const [role] of roles){
  const r=await consult({...sample,role},env,send)
  assert.equal(r.reply,'可改')
  assert.equal(!!r.change,role==='material-designer')
 }
 for(const edit of [{role:'other'},{question:'13800000000'},{consent:false}]){
  await assert.rejects(consult({...sample,role:'material-designer',...edit},env,send))
 }
 assert.equal(calls,7)
 for(const field of ['html','color','size','background']){
  assert.equal(parseAdvice(JSON.stringify({reply:'好',change:{field,value:'x'}}),'material-designer').change,undefined)
 }
})
test('模型只使用已确认清单的提示词，拒绝只读、错版、错误报价和重复付费',async()=>{
 const home=await mkdtemp(join(tmpdir(),'desk-expert-'))
 try{
  let calls=0
  const send:typeof fetch=async(url,o)=>{
   calls++
   assert.equal(JSON.parse(String(o!.body)).prompt,'无字')
   return Response.json({data:[{b64_json:'iVBORw0KGgoAAA='}]})
  }
  const env={DSH_HOME:home,DSH_IMAGE_GEN_OPENAI_COMPAT_KEY:'test',YX_IMAGE_GATEWAY_BASE_URL:'https://example.invalid/v1'}
  const q={consent:'single-paid-flare',model:imageModel,price:10,expectedRevision:1,prompt:'恶意'}
  const proof={rowId:'r',item:{rowId:'r',state:'requested',confirmed:true,materialId:'banner',revision:2},readOnly:false,prompt:'无字',aspectRatio:'3:2'}
  for(const bad of [{price:20},{consent:''},{expectedRevision:0},{model:'other'}])
   await assert.rejects(deskImage('p','r',{...q,...bad},proof,env,send))
  await assert.rejects(deskImage('p','r',q,{...proof,readOnly:true},env,send))
  const x=await deskImage('p','r',q,proof,env,send)
  assert.equal((await deskImage('p','r',q,proof,env,send)).cached,true)
  assert.equal((await readArt('p','r',2,home)).image,x.image)
  await assert.rejects(readArt('other','r',2,home))
  assert.equal(calls,1)
 }finally{await rm(home,{recursive:true,force:true})}
})
import {bannerCrop} from '../src/client/desk/proofPaper.ts'
test('按净尺寸取景，不能用超出 16 倍放大限制的小图',()=>{
 assert.deepEqual(bannerCrop(1536,530,50),{top:198,crop:134})
 assert.deepEqual(bannerCrop(1536,530,100),{top:396,crop:134})
 assert.throws(()=>bannerCrop(1024,683,50))
 assert.throws(()=>bannerCrop(1536,124,50))
 assert.throws(()=>bannerCrop(1536,530,-1))
})
