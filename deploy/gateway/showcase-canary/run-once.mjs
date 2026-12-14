/** Only used by the explicitly approved, isolated one-page cloud canary. */
import assert from 'node:assert/strict'
import {createHash,randomBytes} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {readFile,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {createShowcaseBackend,createShowcaseOfficeRenderer,createShowcaseTransport} from '/stage/lib/showcase.js'
import {createIsolatedShowcaseGateway} from '/stage/services/gateway-front/src/showcase-isolated.ts'
import {createShowcaseCanary} from '/stage/services/spawner/src/showcase-canary.ts'

const state='/pilot-state'
const scope={owner:'showcase-canary-tenant',project:'p_showcasecanary'}
const runId=process.env.YX_CANARY_RUN_ID
if(runId!==undefined) assert.match(runId,/^[a-f0-9]{7,16}$/)
const actor={actorId:'showcase-canary-operator',tenantId:scope.owner,instanceId:runId?'showcase-canary-isolated-'+runId:'showcase-canary-isolated'}
const instance={id:actor.instanceId,user_id:actor.actorId,tenant_id:actor.tenantId,status:'ready',gateway_key_id:'isolated-model-limited-key'}
const model='gpt-image-2.6-sunburst'
const prompt='把这张16:9湿地研学PPT整页重新排版绘制为自然科普风，深运河青、米白、右侧克制的湿地插画，增强投屏可读性。原始中文、数量、单价、金额和列关系一字不改。五项如下：餐费105人、¥46、¥4,830；交通费3辆、¥1,540、¥4,620；场馆费100人、¥42、¥4,200；课程费100人、¥48、¥4,800；保险费105人、¥6、¥630。合计¥19,080。严禁新增文字或数字。'
const sha=b=>createHash('sha256').update(b).digest('hex')
const rand=()=>randomBytes(32).toString('hex')
const source=await readFile('/stage/input/synthetic-budget.pptx')
assert.equal(sha(source),process.env.YX_CANARY_APPROVED_SOURCE_SHA)
assert.equal(process.env.YX_CANARY_OPERATION,'one-synthetic-online-call')
const workerKey=(await readFile('/pilot-secret/worker-key','utf8')).trim()
assert.match(workerKey,/^sk-[A-Za-z0-9_-]{16,512}$/)
const opener=label=>new DatabaseSync(join(state,label+'.sqlite'))
const signingSecret=rand(), sessionCredential=rand(), confirmation=rand()
let slot, issued, jobs, queryDb, gateway, controlDb, canary
const billing=opener('isolated-billing')
billing.exec('CREATE TABLE IF NOT EXISTS charges(k TEXT PRIMARY KEY, credits REAL NOT NULL)')
const openControl=()=>{
 controlDb=opener('control')
 canary=createShowcaseCanary({mode:'isolated-pilot',legacyIngestDisabled:true,signingSecret,slot,db:controlDb,
   sessions:{async resolve(value){return value===sessionCredential?{userId:actor.actorId,tenantId:actor.tenantId}:null}},
   instances:{async findLiveByUser(who){return who===actor.actorId?instance:null}},
   credits:{
     async pricingMap(){return new Map([[model,{model,kind:'image',imageCredits:10,costImageCny:1}]])},
     async charge(entry){
       const applied=billing.prepare('INSERT OR IGNORE INTO charges VALUES(?,?)').run(entry.idempotencyKey,entry.priceCredits).changes===1
       return {applied,duplicate:!applied}
     }
   },
   confirmed:async({confirmationId})=>confirmationId===confirmation,
 })
}
const openGateway=()=>{
 const {slotId,artifactId,gatewayKeyId,...binding}=slot
 gateway=createIsolatedShowcaseGateway({mode:'isolated-pilot',signingSecret,receiptPath:join(state,'gateway-receipts.sqlite'),
   gatewayKey:workerKey,grants:[binding],gatewayUrl:'http://showcase-gateway-front:4000',size:'1536x864',pinnedNoFallback:true})
}
let observed
const office=createShowcaseOfficeRenderer('/opt/harness/runtime')
const openJobs=()=>{
 queryDb=opener('queries')
 jobs=createShowcaseBackend(join(state,'jobs.sqlite'),{
   render:office,
   async review(){return {state:'needs-review',findings:['真实候选，须人工逐行核对金额，不自动采用。']}},
   ...createShowcaseTransport(queryDb,scope,actor,{
     async prepare(input){
       assert.equal(input.sourceSha,process.env.YX_CANARY_APPROVED_SOURCE_SHA)
       assert.equal(input.page,1)
       slot={...actor,projectId:scope.project,slotId:'synthetic-one-page-slot',artifactId:'synthetic-budget',
         gatewayKeyId:instance.gateway_key_id,sourceSha:input.sourceSha,imageSha:sha(input.input),promptSha:sha(prompt),
         model,page:1,attempt:1,requestKey:input.key,maxCostMinor:10_000_000}
       openControl();openGateway()
       const challenge=await canary.prepare(sessionCredential)
       await assert.rejects(()=>canary.approve(sessionCredential,challenge.challengeId,rand()))
       issued=await canary.approve(sessionCredential,challenge.challengeId,confirmation)
       await assert.rejects(()=>canary.approve(sessionCredential,challenge.challengeId,confirmation))
       await writeFile(join(state,'source.png'),input.input,{mode:0o600})
       await writeFile(join(state,'approved-scope.json'),JSON.stringify({slot,requestSha:issued.requestSha,provider:model}),{mode:0o600})
       return {...issued.scope,prompt,token:issued.token}
     },
     async submit(caller,edit,token){
       // Even a fresh process cannot make a second paid request for this test.
       await writeFile(join(state,'dispatch-invoked-once'),sha(edit.image),{mode:0o600,flag:'wx'})
       const reply=await gateway.submit(caller,edit,token)
       assert.equal(reply.requestSha,issued.requestSha)
       observed=reply.receipt.state
       console.log('isolated_gateway_receipt='+observed)
       throw Error('canary discards first reply to exercise receipt recovery')
     },
     lookup(caller,key,digest){return gateway.lookup(caller,key,digest)}
   }),
 })
}
try{
 openJobs()
 const task=await jobs.start(scope,runId?'approved-one-live-page-'+runId:'approved-one-live-page',source,'湿地研学费用明细 · 单页隔离试点','synthetic-budget')
 const first=await jobs.process(scope,task.id,1)
 console.log('workbench_state_before_restart='+first.pages[0].state)
 if(!slot||!issued)throw Error('approval or rendering did not finish')
 jobs.close();jobs=undefined;queryDb.close();queryDb=undefined;gateway.close();gateway=undefined;controlDb.close();controlDb=undefined
 openControl();openGateway();openJobs()
 const after=await jobs.reconcile(scope,task.id,1)
 console.log('workbench_state_after_reconcile='+after.pages[0].state)
 const receipt=await gateway.lookup(actor,slot.requestKey,issued.requestSha)
 if(receipt?.state!=='completed'){
   console.log('CANARY_BLOCKED_NO_RETRY receipt='+(receipt?.state??observed??'missing'))
   process.exitCode=11
 }else{
   const candidate=jobs.image(scope,task.id,1,'candidate')
   assert.equal(sha(candidate),receipt.sha256)
   assert.notEqual(sha(candidate),slot.imageSha)
   const settle=()=>canary.settle({requestSha:issued.requestSha,receipt})
   assert.equal((await settle()).action,'charge')
   assert.equal((await settle()).action,'duplicate')
   assert.deepEqual(billing.prepare('SELECT credits FROM charges').all().map(row=>row.credits),[10])
   await assert.rejects(()=>jobs.export(scope,task.id))
   await writeFile(join(state,'candidate.png'),candidate,{mode:0o600})
   await writeFile(join(state,'acceptance.json'),JSON.stringify({mode:'synthetic-isolated-real-provider',pages:1,provider:model,
      approvedSourceSha:slot.sourceSha,returnedPngSha:receipt.sha256,visualReviewRequired:true,testLedgerDebits:1,testCredits:10}),{mode:0o600})
   console.log('CANARY_PASS real PNG recovered after lost reply; isolated ledger debited once; page still requires review.')
 }
}finally{
 jobs?.close();queryDb?.close();gateway?.close();controlDb?.close();billing.close()
}
