import { test } from 'node:test'
import assert from 'node:assert/strict'
import { queuePress, type PrintProof } from '../src/client/studio/print-api.ts'
test('独立排版只能按原校样、零裁切、3 mm 出血提交，普通制版参数保持原样',async()=>{
  const proof={projectId:'p',rowId:'r',revision:2,mode:'banner',proofId:'a'.repeat(64),dualPress:{maxTop:0,reason:'',compensate:false},
    input:new Blob(['example'],{type:'image/png'})} as PrintProof
  const signal=new AbortController().signal
  const calls:FormData[]=[]
  const send:typeof fetch=async(_,opts)=>{
    const body=opts!.body as FormData
    calls.push(body)
    return Response.json({projectId:'p',rowId:'r',revision:2,proofId:proof.proofId,mode:body.get('mode'),job:{id:'j',dpi:body.get('pressDpi')==='150'?150:75}})
  }
  for(const [bleed,y] of [[3,undefined],[0,0],[5,0],[3,1]]) await assert.rejects(queuePress(proof,bleed!,signal,send,y))
  assert.equal(calls.length,0)
  await queuePress(proof,3,signal,send,0)
  await queuePress({...proof,mode:'standard'},5,signal,send)
  await assert.rejects(queuePress(proof,3,signal,send,0,150))
  const hd={...proof,dualPress:{...proof.dualPress!,hd:true}}
  await assert.rejects(queuePress({...hd,mode:'standard'},3,signal,send,0,150))
  assert.equal((await queuePress(hd,3,signal,send,0,150)).dpi,150)
  assert.deepEqual(calls.map(c=>c.get('pressDpi')),[null,null,'150'])
  const keys=['mode','pressEngine','dualTop','checked','bleed']
  assert.deepEqual(keys.map(k=>calls[0]!.get(k)),['banner','dual-v1','0','yes','3'])
  assert.deepEqual(keys.map(k=>calls[1]!.get(k)),['standard',null,null,null,'5'])
})
