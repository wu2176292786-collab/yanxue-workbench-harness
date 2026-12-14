import assert from 'node:assert/strict'
import test from 'node:test'
import { crc32, deflateSync } from 'node:zlib'
import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createShowcaseDispatcher } from '../src/showcase-dispatch.ts'
import { createShowcaseReceiptStore } from '../src/showcase-receipts.ts'
import { issueShowcaseApproval } from '../../spawner/src/showcase-approval.ts'

function png(){
 const sig=Buffer.from('89504e470d0a1a0a','hex')
 const ih=Buffer.alloc(13);ih.writeUInt32BE(640);ih.writeUInt32BE(360,4);ih[8]=8;ih[9]=2
 const chunk=(name,value)=>{
   const label=Buffer.from(name),sum=Buffer.alloc(4),size=Buffer.alloc(4)
   size.writeUInt32BE(value.length);sum.writeUInt32BE(crc32(Buffer.concat([label,value])))
   return Buffer.concat([size,label,value,sum])
 }
 return Buffer.concat([sig,chunk('IHDR',ih),chunk('IDAT',deflateSync(Buffer.alloc((640*3+1)*360))),chunk('IEND',Buffer.alloc(0))])
}
const scope={tenantId:'tenant-one',instanceId:'instance-one',actorId:'operator-one'}
const secret='showcase-fixture-key-with-at-least-32-bytes'
const image=png()
const digest=x=>createHash('sha256').update(x).digest('hex')
const base={projectId:'p_fixture', sourceSha:'a'.repeat(64), model:'fixture-model', page:1, attempt:1, requestKey:'known-request-021',
 maxCostMinor:280, prompt:'保留时间与金额，湿地绘本风',image}
const grant=edit=>issueShowcaseApproval({session:{userId:scope.actorId,tenantId:scope.tenantId},instance:{id:scope.instanceId,user_id:scope.actorId,tenant_id:scope.tenantId},
 projectId:edit.projectId,humanApproved:true},{...edit,imageSha:digest(edit.image),promptSha:digest(edit.prompt)},secret)

test('real issuer, verifier, ledger: no unapproved dispatch, replay served without a second call, scoped receipt survives reboot',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'yx-showcase-dispatch-'))
 const file=join(dir,'receipts.sqlite')
 let store=createShowcaseReceiptStore(file), calls=0
 const make=()=> createShowcaseDispatcher({signingSecret:secret,receipts:store,async authorize(){return {costMinor:280}},
   async dispatch(_input,_caller, approved){assert.equal(approved.costMinor,280);calls++;return {kind:'png',bytes:image}}})
 try{
  let d=make()
  await assert.rejects(()=>d.submit(scope,base,undefined),{code:'invalid_showcase_approval'})
  await assert.rejects(()=>d.submit(scope,{...base,prompt:'changed'},grant(base)),{code:'invalid_showcase_approval'})
  await assert.rejects(()=>d.submit({...scope,tenantId:'tenant-two'},base,grant(base)),{code:'invalid_showcase_approval'})
  assert.equal(calls,0)
  const accepted=await Promise.all([d.submit(scope,base,grant(base)),d.submit(scope,base,grant(base))])
  assert.equal(calls,1)
  assert.ok(accepted.some(x=>x.receipt.state==='completed'))
  const key=accepted[0].requestSha
  store.close(); store=createShowcaseReceiptStore(file); d=make()
  assert.equal(d.lookup(scope,base.requestKey,key).state,'completed')
  assert.deepEqual(d.lookup(scope,base.requestKey,key).png,image)
  assert.equal(d.lookup({...scope,instanceId:'instance-two'},base.requestKey,key),null)
 }finally{store.close();await rm(dir,{recursive:true,force:true})}
})
test('provider connection lost or invalid PNG means unknown; quote over approved limit never dispatches',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'yx-showcase-dispatch-'))
 const store=createShowcaseReceiptStore(join(dir,'receipts.sqlite'))
 let calls=0, cost=301
 try{
  const d=createShowcaseDispatcher({signingSecret:secret,receipts:store,async authorize(){return {costMinor:cost}},
    async dispatch(){calls++;throw Error('unknown provider outcome')}})
  await assert.rejects(()=>d.submit(scope,base,grant(base)),{code:'showcase_not_authorized'})
  assert.equal(calls,0)
  cost=280
  const out=await d.submit(scope,base,grant(base))
  assert.equal(out.receipt.state,'unknown')
  const replay=await d.submit(scope,base,grant(base))
  assert.equal(replay.receipt.state,'unknown');assert.equal(calls,1)
 }finally{store.close();await rm(dir,{recursive:true,force:true})}
})

test('price drop and proof expired during authoritative lookup also reject before call',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'yx-proof-late-'))
 const receipts=createShowcaseReceiptStore(join(dir,'r.sqlite'))
 let calls=0, advance=0,cost=279
 const verifiedAt=Math.floor(Date.now()/1000)
 const d=createShowcaseDispatcher({signingSecret:secret,receipts,
   nowSec:()=>verifiedAt+advance,async authorize(){if(cost===280)advance=121;return {costMinor:cost}},
   async dispatch(){calls++;return {kind:'png',bytes:image}}})
 try {
   await assert.rejects(()=>d.submit(scope,base,grant(base)),{code:'showcase_not_authorized'});
   cost=280;
   await assert.rejects(()=>d.submit(scope,base,grant(base)),{code:'invalid_showcase_approval'});
   assert.equal(calls,0);
 } finally {receipts.close();await rm(dir,{recursive:true,force:true})}
})
