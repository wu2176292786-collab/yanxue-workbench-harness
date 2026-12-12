import assert from 'node:assert/strict'
import test from 'node:test'
import { crc32, deflateSync } from 'node:zlib'
import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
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
const base={projectId:'p_fixture', sourceSha:'a'.repeat(64), model:'gpt-image-2.6-sunburst', page:1, attempt:1, requestKey:'known-request-021',
 maxCostMinor:280, prompt:'保留时间与金额，湿地绘本风',image}
const grant=edit=>issueShowcaseApproval({session:{userId:scope.actorId,tenantId:scope.tenantId},instance:{id:scope.instanceId,user_id:scope.actorId,tenant_id:scope.tenantId},
 projectId:edit.projectId,humanApproved:true},{...edit,imageSha:digest(edit.image),promptSha:digest(edit.prompt)},secret)

import { createIsolatedShowcaseGateway as create } from '../src/showcase-isolated.ts'
import { loadFrontConfig } from '../src/config.ts'
import { createGatewayFront } from '../src/app.ts'

const origin='http://showcase-gateway-front:4000'
const upstream='http://showcase-litellm:4000'
const env={YX_SHOWCASE_ISOLATED_FRONT:'1',YX_IMAGE_MODEL_IDS:base.model,YX_LITELLM_URL:upstream,
  YX_IMAGE_QUOTA_ENABLED:'1',YX_IMAGE_MAX_PER_REQUEST:'1',YX_IMAGE_DAILY_LIMIT:'3'}
const config={mode:'isolated-pilot',pinnedNoFallback:true,gatewayUrl:origin,gatewayKey:'sk-abc'.repeat(5),
  signingSecret:secret,size:'1536x864',grants:[{...scope,...base,imageSha:digest(image),promptSha:digest(base.prompt)}]}

test('only explicit pinned private deployments with one model, bounded quota and same principal',()=>{
  assert.equal(loadFrontConfig({}).isolatedShowcase,false)
  for(const change of [{YX_LITELLM_URL:'http://litellm:4000'}, {YX_IMAGE_QUOTA_ENABLED:'0'},
    {YX_IMAGE_MODEL_IDS:'other'},{YX_PLATFORM_CATALOG_PATH:'/tmp/not-a-catalog'}]) {
    assert.throws(()=>loadFrontConfig({...env,...change}))
  }
  for(const change of [{mode:undefined},{gatewayUrl:'http://gateway-front:4000'},
    {gatewayUrl:origin+'@other'}, {pinnedNoFallback:false}, {size:'1536x1024'},
    {grants:[...config.grants,{...config.grants[0],actorId:'other',requestKey:'2',page:2}]}]) {
    assert.throws(()=>create({...config,...change}),/isolated/)
  }
})

async function fixture(t) {
  const dir=await mkdtemp(join(tmpdir(),'isolated-pilot-'))
  const options={...config,receiptPath:join(dir,'receipts.db')}
  const worker=create(options)
  t.after(async()=>{worker.close();await rm(dir,{force:true,recursive:true})})
  return {worker,options}
}

test('real front on loopback reserves once, fixed multipart and exact receipt; no control-plane forwarding',async t=>{
  const {worker,options}=await fixture(t)
  const cfg=loadFrontConfig(env)
  let reserves=0,settles=0,fetches=0,received
  cfg.quota.store={
    async reserve({userKeyHash,idempotencyKey,day,count}){
      reserves++
      return {status:'reserved',reservation:{userKeyHash,idempotencyKey,day,reserved:count},used:1,limit:3,remaining:2}
    },
    async settle(){settles++;return {applied:true,used:1,limit:3,remaining:2,actual:1}}
  }
  const front=createGatewayFront(cfg)
  await new Promise(resolve=>front.server.listen(0,'127.0.0.1',resolve))
  t.after(()=>front.close())
  const loopback='http://127.0.0.1:'+front.server.address().port
  const original=globalThis.fetch
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    fetches++
    if(url===origin+'/v1/images/edits' && init.redirect==='error') return original(loopback+'/v1/images/edits',init)
    if(url!==upstream+'/v1/images/edits'||init.redirect!=='error') throw Error('unapproved destination')
    received=new Request(url,init)
    return Response.json({data:[{b64_json:image.toString('base64')}]})
  })
  const other={...scope,actorId:'other'}
  await assert.rejects(worker.submit(other,base,grant(base)))
  await assert.rejects(worker.submit(scope,base,'bad-proof'))
  const stale={...base,attempt:2}
  await assert.rejects(worker.submit(scope,stale,grant(stale)))
  assert.equal(fetches,0)
  assert.equal((await original(loopback+'/key/info')).status,400)
  const token=grant(base)
  const {requestSha,receipt}=await worker.submit(scope,base,token)
  assert.equal(receipt.state,'completed')
  assert.equal((await worker.submit(scope,base,token)).receipt.state,'completed')
  assert.deepEqual([fetches,reserves,settles],[2,1,1])
  assert.equal(received.headers.get('idempotency-key'),requestSha)
  assert.equal(received.headers.get('x-request-id'),'req_'+requestSha.slice(0,26))
  assert.equal(received.headers.get('authorization'),'Bearer '+config.gatewayKey)
  const form=await received.formData()
  assert.deepEqual(['model','prompt','quality','response_format','size'].map(k=>form.get(k)),
    [base.model,base.prompt,'high','b64_json',config.size])
  assert.equal(form.has('n'),false)
  assert.equal(form.has('output_format'),false)
  assert.deepEqual(Buffer.from(await form.get('image').arrayBuffer()),image)
  const otherReader=create(options)
  try {
    assert.equal(otherReader.lookup(other,base.requestKey,requestSha),null)
    assert.deepEqual(otherReader.lookup(scope,base.requestKey,requestSha).png,image)
  } finally {otherReader.close()}
})

for(const [name,reply] of [
  ['redirect',()=>Response.redirect('https://example.invalid')],
  ['url only',()=>Response.json({data:[{url:'https://example.invalid'}]})],
  ['overflow',()=>Response.json({},{headers:{'content-length':'12000000'}})],
  ['connection lost',()=>{throw Error('lost')}],
]) test(name+' results in unknown without retries or fallback',async t=>{
  const {worker}=await fixture(t)
  let calls=0
  t.mock.method(globalThis,'fetch',async()=>{calls++;return reply()})
  for(let i=0;i<2;i++)assert.equal((await worker.submit(scope,base,grant(base))).receipt.state,'unknown')
  assert.equal(calls,1)
})
