/** One page; actual Office + isolated control plane and gateway. All identities, ledger and edits synthetic.
 * Run with Node 24, from a checkout with local runtime dependencies. No URL or credentials accepted. */
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { createGatewayFront } from '../../../services/gateway-front/src/app.ts'
import { loadFrontConfig } from '../../../services/gateway-front/src/config.ts'
import { createShowcaseStyle } from '../src/showcase-style.ts'
import Pptx from 'pptxgenjs'
import { createShowcaseBackend } from '../src/showcase-jobs.ts'
import { createShowcaseOfficeRenderer } from '../src/showcase-office.ts'
import { createShowcaseTransport } from '../src/showcase-transport.ts'
import { createIsolatedShowcaseGateway } from '../../../services/gateway-front/src/showcase-isolated.ts'
import { createShowcaseCanary } from '../../../services/spawner/src/showcase-canary.ts'
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const random = () => randomBytes(32).toString('hex')

test('synthetic PPT → approval → isolated dispatch → lost reply → restart → restore and settle once',async t=>{
  const root=await mkdtemp(join(tmpdir(),'yx-acceptance-'))
  const signingSecret=random(), gatewayKey='sk-'+random(), session=random(), decision=random()
  const actor={actorId:'operator-test',tenantId:'tenant-test',instanceId:'instance-test'}
  const scope={owner:actor.tenantId,project:'p_qa'}
  const model='gpt-image-2.6-sunburst'
  const facts=['合成预算','交通：¥1,240','餐费：¥865','合计：¥2,105']
  const style=createShowcaseStyle({model})
  const dbPath=name=>join(root,name+'.sqlite')
  const instance={id:actor.instanceId,user_id:actor.actorId,tenant_id:actor.tenantId,status:'ready',gateway_key_id:'fixture-key'}
  const ledger=new DatabaseSync(dbPath('ledger'))
  ledger.exec('CREATE TABLE charges(k TEXT PRIMARY KEY,amount REAL NOT NULL)')
  let chargeAttempts=0, acknowledged=false, calls=0,slot,sourceImage,approved,canary,gateway,queryDb,controlDb,jobs
  t.after(async()=>{
    jobs?.close(); gateway?.close(); queryDb?.close(); controlDb?.close(); ledger.close()
    await rm(root,{recursive:true,force:true})
  })
  const openControl=()=>{
    controlDb=new DatabaseSync(dbPath('control'))
    canary=createShowcaseCanary({mode:'isolated-pilot',legacyIngestDisabled:true,signingSecret,slot,db:controlDb,
      sessions:{async resolve(value){return value===session ? {userId:actor.actorId,tenantId:actor.tenantId} : null}},
      instances:{async findLiveByUser(id){return id===actor.actorId ? instance:null}},
      credits:{
        async pricingMap(){return new Map([[model,{model,kind:'image',imageCredits:0.5,costImageCny:0.05}]])},
        async charge(input){
          chargeAttempts++
          const applied=ledger.prepare('INSERT OR IGNORE INTO charges VALUES(?,?)').run(input.idempotencyKey,input.priceCredits).changes===1
          if(applied) throw Error('fixture ledger acknowledgement lost')
          return {applied,duplicate:!applied}
        },
      },
      confirmed:async({confirmationId})=>confirmationId===decision,
    })
  }
  const openGateway=()=>{
    const {slotId,artifactId,gatewayKeyId,...binding}=slot
    gateway=createIsolatedShowcaseGateway({mode:'isolated-pilot',signingSecret,receiptPath:dbPath('receipts'),
      gatewayKey,grants:[binding],gatewayUrl:'http://showcase-gateway-front:4000',size:'1280x720',pinnedNoFallback:true})
  }
  const config=loadFrontConfig({
    YX_SHOWCASE_ISOLATED_FRONT:'1', YX_LITELLM_URL:'http://showcase-litellm:4000',
    YX_IMAGE_MODEL_IDS:model, YX_IMAGE_QUOTA_ENABLED:'1', YX_IMAGE_DAILY_LIMIT:'1',
    YX_IMAGE_MAX_PER_REQUEST:'1', YX_CREDITS_EVENTS_ENABLED:'0',
  })
  let reserved=0, settled=0
  config.quota.store={
    async reserve({day,userKeyHash,idempotencyKey,count,limit}) {
      assert.equal(idempotencyKey,approved.requestSha)
      assert.equal(count,1);assert.equal(++reserved,1)
      return {status:'reserved',reservation:{day,userKeyHash,idempotencyKey,reserved:count},used:1,limit,remaining:0}
    },
    async settle({actual,limit}) {
      assert.equal(actual,1);assert.equal(++settled,1)
      return {applied:true,used:1,actual,limit,remaining:0}
    },
  }
  const front=createGatewayFront(config)
  await new Promise((resolve,reject)=>front.server.once('error',reject).listen(0,'127.0.0.1',resolve))
  t.after(()=>front.close())
  const loopback='http://127.0.0.1:'+front.server.address().port+'/v1/images/edits'
  const localFetch=globalThis.fetch
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    if(String(url)==='http://showcase-litellm:4000/v1/images/edits'){
      calls++
      assert.equal(options.method,'POST')
      assert.ok(Buffer.from(options.body).includes(sourceImage))
      return Response.json({data:[{b64_json:sourceImage.toString('base64')}]})
    }
    assert.equal(calls,0)
    assert.equal(String(url),'http://showcase-gateway-front:4000/v1/images/edits')
    assert.equal(options.method,'POST')
    assert.equal(options.body.get('model'),model)
    assert.equal(options.body.has('n'),false)
    assert.equal(options.body.get('response_format'),'b64_json')
    const input=options.body.get('image') ?? options.body.get('image[]')
    assert.equal(sha(Buffer.from(await input.arrayBuffer())),slot.imageSha)
    return localFetch(loopback,{...options,redirect:'error'})
  })
  const openJobs=()=>{
    queryDb=new DatabaseSync(dbPath('queries'))
    jobs=createShowcaseBackend(dbPath('jobs'),{
      render:createShowcaseOfficeRenderer(resolve(import.meta.dirname,'../../../runtime')),
      async review(){return {state:'needs-review',findings:['合成页，原图回声，非模型验收']}},
      ...createShowcaseTransport(queryDb,scope,actor,{
        async prepare(input) {
          sourceImage=Buffer.from(input.input)
          const {prompt}=style.prepare({imageSha:sha(sourceImage),kind:"budget",facts})
          slot={...actor,projectId:scope.project,slotId:'slot-qa',artifactId:'a_qa',gatewayKeyId:instance.gateway_key_id,
            sourceSha:input.sourceSha,imageSha:sha(sourceImage),promptSha:sha(prompt),model,page:1,attempt:1,requestKey:input.key,maxCostMinor:500000}
          openControl();openGateway()
          await assert.rejects(()=>canary.prepare(random()))
          const challenge=await canary.prepare(session)
          await assert.rejects(()=>canary.approve(session,challenge.challengeId,random()))
          assert.equal(calls,0)
          approved=await canary.approve(session,challenge.challengeId,decision)
          await assert.rejects(()=>canary.approve(session,challenge.challengeId,decision))
          return {...approved.scope,prompt,token:approved.token}
        },
        async submit(caller,edit,token) {
          const reply=await gateway.submit(caller,edit,token)
          assert.equal(reply.requestSha,approved.requestSha)
          assert.equal(reply.receipt.state,'completed')
          acknowledged=true
          throw Error('synthetic disconnection after gateway durable commit')
        },
        lookup:(caller,key,digest)=>gateway.lookup(caller,key,digest),
      }),
    })
  }
  const ppt=new Pptx()
  ppt.layout='LAYOUT_WIDE'
  ppt.addSlide().addText(facts.join('\n'),{x:1,y:1,w:10,h:4,fontSize:26})
  openJobs()
  const task=await jobs.start(scope,'synthetic-one-page',await ppt.write({outputType:'nodebuffer'}),'合成预算页','a_qa')
  const after=await jobs.process(scope,task.id,1)
  assert.equal(after.pages[0].state,'uncertain')
  assert.equal(calls,1)
  assert.ok(approved)
  assert.ok(acknowledged)
  assert.equal(ledger.prepare('SELECT count(*) AS n FROM charges').get().n,0)
  jobs.close();queryDb.close();gateway.close();controlDb.close()
  openControl();openGateway();openJobs()
  await jobs.reconcile(scope,task.id,1)
  const restored=jobs.image(scope,task.id,1,'candidate')
  assert.equal(sha(restored),slot.imageSha)
  const receipt=await gateway.lookup(actor,slot.requestKey,approved.requestSha)
  const settle=()=>canary.settle({requestSha:approved.requestSha,receipt})
  assert.equal((await canary.settle({requestSha:approved.requestSha,receipt:null})).action,'hold')
  await assert.rejects(settle,/ledger acknowledgement lost/)
  controlDb.close();openControl()
  assert.equal((await settle()).action,'duplicate')
  assert.equal(chargeAttempts,2)
  assert.equal((await settle()).action,'duplicate')
  assert.deepEqual(ledger.prepare('SELECT amount FROM charges').all().map(r=>r.amount),[0.5])
  await assert.rejects(()=>jobs.export(scope,task.id))
  jobs.decide(scope,task.id,1,{picked:'candidate',actor:actor.actorId,sha:sha(restored),note:'合成回声，仅验流程'})
  assert.deepEqual((await jobs.export(scope,task.id)).manifest.pageShas,[slot.imageSha])
  assert.equal(calls,1);assert.equal(reserved,1);assert.equal(settled,1)
})
