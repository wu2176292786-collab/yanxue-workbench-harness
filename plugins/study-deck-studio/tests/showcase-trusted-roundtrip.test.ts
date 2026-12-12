import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdtemp,rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import { crc32,deflateSync } from 'node:zlib'
import PptxModule from 'pptxgenjs'
import { createShowcaseBackend } from '../src/showcase-jobs.ts'
import { createShowcaseTransport } from '../src/showcase-transport.ts'
import { createShowcaseDispatcher } from '../../../services/gateway-front/src/showcase-dispatch.ts'
import { createShowcaseReceiptStore } from '../../../services/gateway-front/src/showcase-receipts.ts'
import { createShowcaseChallengeStore } from '../../../services/spawner/src/showcase-challenge.ts'
import { createShowcaseApprovalService, type ShowcaseLiveSlot } from '../../../services/spawner/src/showcase-approval-service.ts'

const sha=(b:Uint8Array|string)=>createHash('sha256').update(b).digest('hex')
function fixturePng(color:number):Buffer{
 const ih=Buffer.alloc(13); ih.writeUInt32BE(640); ih.writeUInt32BE(360,4); ih[8]=8; ih[9]=2
 const row=Buffer.alloc(640*3+1,color); row[0]=0
 const piece=(name:string,body:Buffer)=>{
   const n=Buffer.from(name),c=Buffer.alloc(4),l=Buffer.alloc(4)
   l.writeUInt32BE(body.length); c.writeUInt32BE(crc32(Buffer.concat([n,body])))
   return Buffer.concat([l,n,body,c])
 }
 return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),piece('IHDR',ih),piece('IDAT',deflateSync(Buffer.concat(Array.from({length:360},()=>row)))),piece('IEND',Buffer.alloc(0))])
}
test('confirmed slot → actual signer → durable gateway → reply deliberately lost → workbench restart restores exact candidate',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'yx-trusted-roundtrip-'))
 const actor={tenantId:'tenant-test',instanceId:'instance-test',actorId:'operator-test'}
 const scope={owner:actor.tenantId,project:'p_test'}
 const sameRequest=join(dir,'query.sqlite'), jobsFile=join(dir,'jobs.sqlite')
 const challengeDb=new DatabaseSync(join(dir,'challenges.sqlite'))
 const receipts=createShowcaseReceiptStore(join(dir,'receipts.sqlite'))
 let transportDb=new DatabaseSync(sameRequest)
 let providerCalls=0
 let humanAgrees=false
 let slot:ShowcaseLiveSlot|null=null
 const secret='isolated-fixture-not-a-real-credential-private'
 const original=fixturePng(30), candidate=fixturePng(100)
 const model='fixture-model'
 const pricing=new Map([[model,{model,kind:'image' as const,imageCredits:0.5}]])
 const approvals=createShowcaseApprovalService({challenges:createShowcaseChallengeStore(challengeDb),
   signingSecret:secret,async pricing(){return pricing},
   async getSlot(input){return input.sessionCredential==='fixture-session'&&input.slotId==='fixture-slot'?slot:null},
   async confirmed(input){return humanAgrees&&input.confirmationId==='fixture-human-confirmed'}})
 const gateway=createShowcaseDispatcher({receipts,signingSecret:secret,
   async authorize(_caller,bind){return slot&&bind.requestKey===slot.attempt.requestKey ? {costMinor:500000}:null},
   async dispatch(){providerCalls++;return {kind:'png',bytes:candidate}}})
 const build=()=>createShowcaseBackend(jobsFile,{
   ...createShowcaseTransport(transportDb,scope,actor,{
     async prepare(input){
       const prompt='保持原页预算金额'
       slot={context:{session:{userId:actor.actorId,tenantId:actor.tenantId,tokenHash:sha('fixture-cookie')},
         instance:{id:actor.instanceId,user_id:actor.actorId,tenant_id:actor.tenantId,status:'ready',gateway_key_id:'fixture-keyid'},
         projectId:scope.project,artifactId:'synthetic-artifact'},
         attempt:{sourceSha:input.sourceSha,imageSha:sha(input.input),promptSha:sha(prompt),model,page:input.page,attempt:1,requestKey:input.key}}
       const pending=await approvals.prepare('fixture-session','fixture-slot')
       await assert.rejects(()=>approvals.approve('fixture-session','fixture-slot',pending.challengeId,'fixture-human-confirmed'))
       assert.equal(providerCalls,0)
       humanAgrees=true
       const signed=await approvals.approve('fixture-session','fixture-slot',pending.challengeId,'fixture-human-confirmed')
       await assert.rejects(()=>approvals.approve('fixture-session','fixture-slot',pending.challengeId,'fixture-human-confirmed'))
       return {...signed.scope,prompt,token:signed.token}
     },
     async submit(caller,edit,token){
       assert.equal((await gateway.submit(caller,edit,token)).receipt.state,'completed')
       throw Error('simulate response lost before client receives it')
     },
     lookup(caller,key,hash){return gateway.lookup(caller,key,hash)},
   }),
   async render(){return original},async review(){return {state:'needs-review',findings:[]}},
 })
 let jobs=build()
 try{
   const Pptx=PptxModule as unknown as new()=>{layout:string;addSlide():{addText(x:string,o:object):void};write(x:object):Promise<Buffer>}
   const doc=new Pptx();doc.layout='LAYOUT_WIDE';doc.addSlide().addText('合成预算 ¥4,830',{x:1,y:1,w:10,h:1})
   const task=await jobs.start(scope,'fixture-roundtrip',await doc.write({outputType:'nodebuffer'}),'测试')
   assert.equal((await jobs.process(scope,task.id,1)).pages[0].state,'uncertain')
   assert.equal(providerCalls,1)
   jobs.close();transportDb.close();transportDb=new DatabaseSync(sameRequest);jobs=build()
   await jobs.reconcile(scope,task.id,1)
   assert.deepEqual(Buffer.from(jobs.image(scope,task.id,1,'candidate')),candidate)
   assert.equal(providerCalls,1)
   jobs.decide(scope,task.id,1,{picked:'candidate',sha:sha(candidate),actor:actor.actorId,note:'fixture review'})
   assert.deepEqual((await jobs.export(scope,task.id)).manifest.pageShas,[sha(candidate)])
 }finally{jobs.close();transportDb.close();challengeDb.close();receipts.close();await rm(dir,{recursive:true,force:true})}
})
