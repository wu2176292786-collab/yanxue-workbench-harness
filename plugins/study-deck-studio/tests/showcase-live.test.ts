import assert from 'node:assert/strict'
import test from 'node:test'
import {createHash} from 'node:crypto'
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises'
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

// Local HTTP entry with the actual gateway adapter and a synthetic provider only.
async function batchHarness(t:import('node:test').TestContext,count:number,slides?:string[]) {
  const root=await mkdtemp(join(tmpdir(),'showcase-batch-'))
  const source=await fixture(slides??Array.from({length:count},(_,i)=>'研学项目第 '+(i+1)+' 页'))
  const path=join(root,'demo.pptx')
  await writeFile(path,source)
  const submissions:string[]=[], lookups:string[]=[], invalid:string[]=[]
  const success=()=>Response.json({data:[{b64_json:candidate.toString('base64')}]},{headers:{'x-yx-ppt-metered':'1'}})
  const pending=()=>new Response(null,{status:202})
  const hooks={
    pilot:true,capability:true,stale:false,
    render:async (_page:number)=>original,
    submit:async (_idem:string,_form:FormData)=>success(),
    lookup:async (_idem:string)=>pending(),
  }
  const broker:typeof fetch=async(raw,init)=>{
    const url=new URL(String(raw)), hdr=new Headers(init?.headers)
    if(hdr.get('authorization')!=='Bearer '+key||init?.redirect!=='error')invalid.push('authorization')
    if(url.pathname==='/v1/showcase/paid-status')return Response.json({mode:'ppt-existing-credits-v1',
      paidResult:hooks.capability && hdr.get('x-yx-ppt-receipt')==='v1'})
    if(url.pathname==='/v1/showcase/paid-result'&&init?.method==='GET'){
      const id=url.searchParams.get('key')!
      lookups.push(id)
      return hooks.lookup(id)
    }
    if(url.pathname!=='/v1/images/edits'||init?.method!=='POST'||hdr.get('x-yx-ppt-receipt')!=='v1'||
      hdr.get('x-yx-ppt-page')!=='v1'||!(init.body instanceof FormData)||!init.body.has('image'))invalid.push('route')
    const idem=hdr.get('idempotency-key')!
    submissions.push(idem)
    return hooks.submit(idem,init!.body as FormData)
  }
  let live:ReturnType<typeof createLiveShowcase>|undefined
  let server:ReturnType<typeof createServer>|undefined, api=''
  async function close() {
    server?.close();server=undefined
    await live?.close();live=undefined
  }
  async function boot(tenant=env.YX_TENANT_ID,instance=env.YX_INSTANCE_ID) {
    await close()
    const gateway=createLiveImageGateway({...env,YX_TENANT_ID:tenant,YX_INSTANCE_ID:instance},broker)!
    live=createLiveShowcase({gateway,tenant,host,deckRoot:root,runtime:'unused',batchEnabled:hooks.pilot,
      renderForTest:async(_s,p)=>hooks.render(p),
      artifactForTest:async()=>({entry:{artifactId:'demo',title:'课程',type:'proposal',stale:hooks.stale},deckPath:'demo.pptx',revision:1})})
    server=createServer((req,res)=>void live!.handler(req,res,new URL(req.url!,'http://localhost')))
    await new Promise<void>(r=>server!.listen(0,'127.0.0.1',r))
    api='http://127.0.0.1:'+(server.address() as import('node:net').AddressInfo).port+'/study-deck/api/showcase'
  }
  t.after(async()=>{await close();await rm(root,{force:true,recursive:true});assert.deepEqual(invalid,[])})
  await boot()
  const q='?project=p_fixture&artifact=demo&version='+sha(source)
  const get=async()=>{const r=await fetch(api+q);assert.equal(r.status,200);return await r.json() as any}
  async function until(state:string) {
    for(let i=0;i<200;i++){
      const body=await get()
      if(body.batch?.state===state)return body
      await new Promise(r=>setTimeout(r,10))
    }
    assert.fail('did not reach '+state)
  }
  const post=(action:string,args:object={},headers:Record<string,string>={})=>fetch(api+q,{method:'POST',
    headers:{origin,'sec-fetch-site':'same-origin','content-type':'application/json',...headers},
    body:JSON.stringify({mode:'live',action,...args})})
  return {get,post,until,boot,close,hooks,submissions,lookups,source,path,success,pending,
    download:()=>fetch(api+'/download'+q+'&mode=live'),
    page:(number:number)=>({page:number,expectedAttempt:1,expectedDecisionVersion:0})}
}

test('whole-deck entry: 24 pages, duplicate starts, two concurrent, no charge on GET, manual review before separate export',async t=>{
  const b=await batchHarness(t,24)
  const gate=Promise.withResolvers<void>()
  let inflight=0,peak=0
  b.hooks.submit=async()=>{
    peak=Math.max(++inflight,peak)
    await gate.promise
    await new Promise(r=>setTimeout(r,2))
    inflight--
    return b.success()
  }
  try{
    assert.equal((await b.get()).batch.state,'idle')
    assert.equal(b.submissions.length,0)
    assert.equal((await b.post('batch',{}, {'x-yx-actor':'agent'})).status,403)
    assert.equal((await b.post('batch',{}, {origin:'https://wrong.example'})).status,403)
    const [a,d]=await Promise.all([b.post('batch'),b.post('batch')])
    assert.equal(a.status,202);assert.equal(d.status,202)
    const running=await a.json() as any
    assert.deepEqual(running.batch,{enabled:true,state:'running',total:24,queued:22,active:2,completed:0,uncertain:0,failed:0})
    for(let i=0;i<100 && b.submissions.length<2;i++)await new Promise(r=>setTimeout(r,5))
    assert.equal(b.submissions.length,2)
    assert.equal((await b.post('generate',b.page(4))).status,409)
    assert.equal((await b.post('export',{expectedDecisions:Array(24).fill(0)})).status,409)
  }finally{gate.resolve()}
  const result=await b.until('review')
  assert.equal(peak,2);assert.equal(b.submissions.length,24);assert.equal(new Set(b.submissions).size,24)
  assert.deepEqual(b.lookups,[])
  assert.equal(result.batch.completed,24)
  assert.equal(result.pages.every((p:any)=>p.state==='review'&&!p.canRetry&&p.sourceSha===sha(original)&&p.candidate.sha===sha(candidate)),true)
  assert.equal((await b.post('retry',b.page(1))).status,409)
  assert.equal((await b.post('export',{expectedDecisions:Array(24).fill(0)})).status,409)
  for(let n=1;n<=24;n++){
    const r=await b.post('choose',{...b.page(n),picked:n===2?'source':'candidate',confirmReviewed:true,sha:sha(n===2?original:candidate)})
    assert.equal(r.status,200)
  }
  assert.equal((await b.post('export',{expectedDecisions:Array(24).fill(1)})).status,200)
  assert.equal((await b.get()).batch.state,'done')
  assert.equal((await b.download()).status,200)
  assert.equal(b.submissions.length,24)
})

test('restarts: two unknown pages hold capacity, tenant isolation, same receipt after instance rotation, automatic continuation without browser',async t=>{
  const b=await batchHarness(t,4)
  b.hooks.submit=async()=>{throw Error('lost response')}
  await b.get()
  await b.post('batch')
  const waiting=await b.until('waiting')
  assert.equal(waiting.batch.uncertain,2)
  assert.equal(waiting.batch.queued,2)
  assert.equal((await b.post('retry',b.page(1))).status,409)
  await b.post('batch')
  await b.close()
  assert.equal(b.submissions.length,2)
  const saved=[...b.submissions]
  b.lookups.length=0
  await b.boot('other-tenant')
  assert.equal((await b.get()).batch.state,'idle')
  assert.deepEqual(b.lookups,[])
  b.hooks.lookup=async()=>b.success()
  b.hooks.submit=async()=>b.success()
  await b.boot(env.YX_TENANT_ID,'replacement-instance')
  for(let i=0;i<200 && b.submissions.length<4;i++)await new Promise(r=>setTimeout(r,5))
  assert.equal(b.submissions.length,4)
  assert.deepEqual([...b.lookups].sort(),saved.sort())
  assert.equal((await b.until('review')).batch.completed,4)
  assert.equal(new Set(b.submissions).size,4)
})

test('only proof of non-charge or a local render error allows an explicit retry; no auto-retry',async t=>{
  const b=await batchHarness(t,2)
  b.hooks.render=async n=>{if(n===1)throw Error('offline render failed');return original}
  b.hooks.submit=async idem=>new Response(null,{status:409,headers:{'x-yx-ppt-uncharged':'1','x-yx-ppt-key':idem}})
  await b.get();await b.post('batch')
  const failed=await b.until('blocked')
  assert.equal(failed.batch.failed,2)
  assert.equal(failed.pages.every((p:any)=>p.canRetry),true)
  assert.equal(b.submissions.length,1)
  await b.post('batch')
  assert.equal((await b.get()).batch.failed,2)
  b.hooks.render=async()=>original
  b.hooks.submit=async()=>b.success()
  assert.equal((await b.post('retry',b.page(1))).status,202)
  await b.until('blocked')
  assert.equal((await b.post('retry',b.page(1))).status,409)
  assert.equal((await b.post('retry',b.page(2))).status,202)
  assert.equal((await b.until('review')).pages.every((p:any)=>p.attempt===2&&!p.canRetry),true)
  assert.equal(b.submissions.length,3)
  assert.equal(new Set(b.submissions).size,3)
})

test('pilot requires host opt-in and server capability; stale planning pauses unsubmitted work until explicit resume',async t=>{
  const b=await batchHarness(t,3)
  b.hooks.capability=false
  assert.equal((await b.get()).batch,undefined)
  assert.equal((await b.post('batch')).status,503)
  b.hooks.capability=true;b.hooks.pilot=false
  await b.boot()
  assert.equal((await b.get()).batch,undefined)
  assert.equal((await b.post('batch')).status,503)
  b.hooks.pilot=true
  await b.boot()
  b.hooks.render=async()=>{b.hooks.stale=true;return original}
  assert.equal((await b.post('batch')).status,202)
  await b.close()
  await b.boot()
  await new Promise(r=>setTimeout(r,80))
  b.hooks.stale=false
  assert.equal((await b.until('blocked')).batch.queued,3)
  assert.equal(b.submissions.length,0)
  b.hooks.render=async()=>original
  await b.post('batch')
  assert.equal((await b.until('review')).batch.completed,3)
  assert.equal(b.submissions.length,3)
})

test('receipt lookup does not turn plain 409, mismatched proof, unmetered body or malformed data into success/retry',async()=>{
  const attempt='test-lookup'
  const responses=[
    new Response(null,{status:409}),
    new Response(null,{status:409,headers:{'x-yx-ppt-uncharged':'1','x-yx-ppt-key':'0'.repeat(64)}}),
    Response.json({data:[{b64_json:candidate.toString('base64')}]}),
    Response.json({data:[{b64_json:'hello'}]},{headers:{'x-yx-ppt-metered':'1'}}),
  ]
  let used=0
  const g=createLiveImageGateway(env,async()=>responses[used++])!
  for(const _r of responses) assert.equal((await g.lookup({key:attempt})).kind,'pending')
  assert.equal(used,responses.length)
})

test('redo p6 pins the reviewed candidate, original image + native text, never redraws adjacent pages or charges twice on double click',async t=>{
  const exact='集合与往程 08:30—09:20 学校 → 科技馆 & 科学探究'
  const b=await batchHarness(t,6,['封面','学习目标','课程重点','小组任务','其他页不可出现在重做请求中',exact])
  await b.get();await b.post('batch')
  const first=await b.until('review')
  const originalCandidate=first.pages[5].candidate.sha
  assert.equal(first.pages[5].canRedo,true)
  const request={...b.page(6),sha:originalCandidate}
  assert.equal((await b.post('redo',request,{'x-yx-actor':'agent'})).status,403)
  assert.equal((await b.post('redo',{...request,sha:'0'.repeat(64)})).status,409)
  assert.equal((await b.post('redo',{...request,expectedDecisionVersion:1})).status,409)
  assert.equal((await b.post('retry',request)).status,409)
  assert.equal(b.submissions.length,6)
  const after=png(88,99,100), forms:FormData[]=[]
  const gate=Promise.withResolvers<void>()
  b.hooks.submit=async(_idem,form)=>{
    forms.push(form)
    await gate.promise
    return Response.json({data:[{b64_json:after.toString('base64')}]},{headers:{'x-yx-ppt-metered':'1'}})
  }
  try {
    const both=await Promise.all([b.post('redo',{...request,prompt:'集合与住宿',facts:['别的文字']}),b.post('redo',request)])
    assert.deepEqual(both.map(r=>r.status).sort(),[202,409])
    assert.equal((await b.get()).pages[5].canRedo,false)
    assert.equal((await b.post('redo',{...request,expectedAttempt:2})).status,409)
    assert.equal((await b.post('choose',{...request,picked:'candidate',confirmReviewed:true})).status,409)
  }finally{gate.resolve()}
  const second=await b.until('review')
  assert.equal(forms.length,1)
  const prompt=String(forms[0].get('prompt'))
  assert.match(prompt,/禁止换词.*改变语义/)
  assert.doesNotMatch(prompt,/住宿|别的文字|其他页不可/)
  assert.deepEqual(JSON.parse(prompt.split('\n')[1]),{facts:[exact]})
  assert.deepEqual(Buffer.from(await (forms[0].get('image') as Blob).arrayBuffer()),original)
  assert.equal(second.pages[5].candidate.sha,sha(after))
  assert.equal(second.pages[5].attempt,2)
  assert.deepEqual(second.pages.slice(0,5),first.pages.slice(0,5))
  assert.equal(new Set(b.submissions).size,7)
  assert.equal((await b.post('redo',{...request,expectedAttempt:2})).status,409)
  assert.equal((await b.post('choose',{...b.page(1),sha:sha(candidate),picked:'candidate',confirmReviewed:true})).status,200)
  assert.equal((await b.post('redo',{...b.page(1),sha:sha(candidate),expectedDecisionVersion:1})).status,409)
  assert.equal((await b.post('redo',{...request,expectedAttempt:2,sha:sha(after)})).status,202)
  assert.equal((await b.until('review')).pages[5].canRedo,false)
  assert.equal((await b.post('redo',{...request,expectedAttempt:3,sha:sha(after)})).status,409)
  assert.equal(b.submissions.length,8)
  assert.deepEqual(await readFile(b.path),b.source)
})

test('redo cannot truncate overlong native text; the first candidate remains selectable without a new call',async t=>{
  const b=await batchHarness(t,1,['行程与课程'.repeat(780)])
  await b.get();await b.post('batch')
  const originalPage=(await b.until('review')).pages[0]
  const r=await b.post('redo',{...b.page(1),sha:sha(candidate)})
  assert.equal(r.status,409)
  assert.equal((await r.json() as any).code,'showcase_not_dispatched')
  assert.deepEqual((await b.get()).pages[0],originalPage)
  assert.equal(b.submissions.length,1)
})

test('unknown paid redo cannot trigger a second automatic or explicit redo, including a restart',async t=>{
  const b=await batchHarness(t,1,['集合与往程'])
  await b.get();await b.post('batch');await b.until('review')
  b.hooks.submit=async()=>b.pending()
  const payload={...b.page(1),sha:sha(candidate)}
  assert.equal((await b.post('redo',payload)).status,202)
  assert.equal((await b.until('waiting')).pages[0].canRedo,false)
  await b.boot()
  assert.equal((await b.post('redo',{...payload,expectedAttempt:2})).status,409)
  assert.equal((await b.post('retry',{...payload,expectedAttempt:2})).status,409)
  await b.post('batch')
  assert.equal((await b.get()).pages[0].state,'uncertain')
  assert.equal(b.submissions.length,2)
  assert.equal(new Set(b.submissions).size,2)
})
