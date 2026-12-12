import assert from 'node:assert/strict'
import test from 'node:test'
import {createHash} from 'node:crypto'
import {mkdtemp,rm,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createServer} from 'node:http'
import {fixture,png} from './showcase.test.ts'
import {createLiveShowcase} from '../src/showcase-live.ts'
import {createLiveImageGateway} from '../src/showcase-live-gateway.ts'

const host='i-fixture.i.example.test', origin='https://'+host
const key='sk-example-workbench-test-token'
const env={YX_TENANT_ID:'tenant-test',YX_INSTANCE_ID:'instance-test',YX_GATEWAY_VIRTUAL_KEY:key,DSH_IMAGE_GEN_OPENAI_COMPAT_KEY:key,
  YX_IMAGE_GATEWAY_BASE_URL:'http://172.32.40.10:4000/v1'}
const original=png(30,40,50),candidate=png(65,75,85)
const sha=(v:Uint8Array)=>createHash('sha256').update(v).digest('hex')

test('existing-priced host transport requests one inline image, with no fallback or second debit',async()=>{
  assert.equal(createLiveImageGateway({...env,YX_IMAGE_GATEWAY_BASE_URL:'https://example.test/v1'}),null)
  assert.equal(createLiveImageGateway({...env,YX_TENANT_ID:'__prewarm__'}),null)
  let attempts=0
  const gateway=createLiveImageGateway(env,async (url,init)=>{
    attempts++
    assert.equal(url,env.YX_IMAGE_GATEWAY_BASE_URL+'/images/edits')
    assert.equal(init?.redirect,'error')
    const headers=new Headers(init?.headers)
    assert.equal(headers.get('authorization'),'Bearer '+key)
    assert.match(headers.get('idempotency-key')??'',/^[a-f0-9]{64}$/)
    const form=init?.body as FormData
    assert.equal(form.get('response_format'),'b64_json')
    assert.equal(form.has('n'),false)
    assert.equal(attempts,1)
    return Response.json({data:[{b64_json:candidate.toString('base64')}]},{headers:{'x-yx-ppt-metered':'1'}})
  })!
  const got=await gateway.submit({key:'stable-attempt',input:original,style:'原图'})
  assert.equal(got.kind,'complete');assert.equal(attempts,1)
})

test('formal route opens with zero images, clicks once per page, keeps result on browser loss, exports separately',async t=>{
  const root=await mkdtemp(join(tmpdir(),'paid-showcase-test-'))
  const source=await fixture(['合成演示'])
  await writeFile(join(root,'demo.pptx'),source)
  let calls=0
  const upstream=Promise.withResolvers<void>(),reached=Promise.withResolvers<void>()
  const live=createLiveShowcase({tenant:'tenant-test',host,deckRoot:root,runtime:'unused',renderForTest:async()=>original,
    artifactForTest:async()=>({entry:{artifactId:'demo',title:'演示',type:'proposal'},deckPath:'demo.pptx',revision:1}),
    gateway:{model:'gpt-image-2.6-sunburst',async available(){return true},async submit(){calls++;reached.resolve();await upstream.promise;return {kind:'complete',png:candidate}}},
  })
  const server=createServer((req,res)=>void live.handler(req,res,new URL(req.url!,'http://localhost')))
  await new Promise<void>(r=>server.listen(0,'127.0.0.1',r))
  t.after(async()=>{upstream.resolve();await live.close();server.close();await rm(root,{force:true,recursive:true})})
  const addr=server.address() as import('node:net').AddressInfo
  const api='http://127.0.0.1:'+addr.port+'/study-deck/api/showcase'
  const q='?project=p_fixture&artifact=demo&version='+sha(source)
  const get=()=>fetch(api+q).then(r=>r.json()) as Promise<any>
  const post=(a:object,which=origin,signal?:AbortSignal)=>fetch(api+q,{method:'POST',signal,
    headers:{'content-type':'application/json','sec-fetch-site':'same-origin',origin:which},body:JSON.stringify({mode:'live',...a})})
  const attempt={action:'generate',page:1,expectedAttempt:1,expectedDecisionVersion:0}
  assert.equal((await get()).pages[0].state,'ready');assert.equal(calls,0)
  assert.equal((await post(attempt,'https://evil.example')).status,403)
  assert.equal((await post({...attempt,expectedAttempt:2})).status,409)
  assert.equal(calls,0)
  await post(attempt,origin+':9500')
  await reached.promise
  await post(attempt)
  assert.equal((await get()).pages[0].state,'submitted')
  assert.equal(calls,1)
  upstream.resolve()
  let next
  for(let n=0;n<50;n++){
    next=await get()
    if(next.pages[0].state==='review')break
    await new Promise(r=>setTimeout(r,10))
  }
  assert.equal(next.pages[0].state,'review')
  assert.equal(next.pages[0].candidate.sha,sha(candidate))
  await post(attempt);assert.equal(calls,1)
  assert.equal((await post({action:'export',expectedDecisions:[0]})).status,409)
  assert.equal((await post({action:'choose',page:1,expectedAttempt:1,expectedDecisionVersion:0,
    picked:'candidate',sha:sha(candidate),confirmReviewed:true})).status,200)
  assert.equal((await post({action:'export',expectedDecisions:[1]})).status,200)
  const out=await fetch(api+'/download'+q+'&mode=live')
  assert.equal(out.status,200);assert.notEqual(sha(new Uint8Array(await out.arrayBuffer())),sha(source))
})

test('40 pages open without dispatch; 41 and 86 are rejected with actionable counts, not a stale-version error', async t => {
  const root = await mkdtemp(join(tmpdir(), 'showcase-limit-'))
  let calls = 0
  const live = createLiveShowcase({tenant:'tenant-test', host, deckRoot:root, runtime:'unused',
    renderForTest:async()=>{throw Error('GET cannot render')},
    artifactForTest:async()=>({entry:{artifactId:'demo', title:'课程', type:'proposal'},deckPath:'demo.pptx',revision:1}),
    gateway:{model:'gpt-image-2.6-sunburst',async available(){return true},async submit(){calls++;throw Error('GET cannot charge')}},
  })
  const server = createServer((req,res)=>void live.handler(req,res,new URL(req.url!,'http://localhost')))
  await new Promise<void>(r=>server.listen(0,'127.0.0.1',r))
  t.after(async()=>{await live.close();server.close();await rm(root,{force:true,recursive:true})})
  const addr=server.address() as import('node:net').AddressInfo
  const api='http://127.0.0.1:'+addr.port+'/study-deck/api/showcase?project=p_fixture&artifact=demo&version='
  for (const count of [40,41,86]) {
    const source = await fixture(Array.from({length:count}, (_,i)=>'第 '+(i+1)+' 页'))
    await writeFile(join(root,'demo.pptx'),source)
    const res = await fetch(api+sha(source))
    const body = await res.json() as any
    if (count === 40) {
      assert.equal(res.status,200)
      assert.equal(body.pages.length,40)
      assert.equal(body.pages.at(-1).number,40)
    } else {
      assert.equal(res.status,409)
      assert.equal(body.code,'showcase_page_limit')
      assert.equal(body.pageCount,count)
      assert.equal(body.limit,40)
      assert.match(body.message,/校方汇报精简版/)
      assert.doesNotMatch(body.message,/刷新/)
    }
    assert.equal(calls,0)
  }
  const stale = await fetch(api+'0'.repeat(64))
  assert.equal(stale.status,409)
  assert.equal((await stale.json() as any).code,'source_changed')
})
