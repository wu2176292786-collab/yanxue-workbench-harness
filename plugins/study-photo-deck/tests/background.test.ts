// Network is limited to local fakes. Child environment never inherits model keys.
import {test, type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {spawn} from 'node:child_process'
import {mkdtempSync,rmSync,readFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {fileURLToPath} from 'node:url'
import {setTimeout as wait} from 'node:timers/promises'
import {generateContent} from '../server/content-gen.ts'

const safe='每人1份观察记录单，完成本次观察任务'
const pixel='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
async function lab(t:TestContext, delay=150, extra:Record<string,string>={}) {
  const root=mkdtempSync(join(tmpdir(),'deck-local-'))
  const old=process.env.YX_DECK_LLM_MOCK
  process.env.YX_DECK_LLM_MOCK='1'
  const {content}=await generateContent('茶园',6)
  if(old===undefined) delete process.env.YX_DECK_LLM_MOCK
  else process.env.YX_DECK_LLM_MOCK=old
  const hits:string[]=[]
  const stub=createServer(async(req,res)=>{
    const chunks=[];for await (const chunk of req) chunks.push(chunk)
    const body=JSON.parse(Buffer.concat(chunks).toString())
    const photo=req.url==='/v1/images/generations'
    const text=photo ? body.prompt : body.messages[1].content
    hits.push(text)
    await wait(delay)
    if(text.includes('断线')) {res.destroy();return}
    if(photo){res.end(JSON.stringify({data:[{b64_json:pixel}]}));return}
    const c=structuredClone(content)
    c.venue={heading:'茶园实景',body:'观察梯田'}
    c.preparation={heading:'行前准备',cards:[{title:'材料',body:'备好纸笔'}]}
    c.grouping={heading:'分工',cards:[{title:'分组',body:'观察嫩叶'}]}
    c.grouping.cards[0]!.body=safe+(text.includes('混写')?'，采购价617.89元':'')
    res.end(JSON.stringify({choices:[{message:{content:text.includes('残缺')?'invalid':JSON.stringify(c)}}]}))
  })
  stub.listen(0,'127.0.0.1');await once(stub,'listening')
  const base='http://127.0.0.1:'+(stub.address() as any).port
  async function start(){
    const child=spawn(process.execPath,['--input-type=module','-e',
      "import http from 'node:http';import {pathToFileURL} from 'node:url';const listen=http.Server.prototype.listen;http.Server.prototype.listen=function(...args){this.once('listening',()=>process.send(this.address().port));return listen.apply(this,args)};await import(pathToFileURL(process.argv[1]).href)",
      fileURLToPath(new URL('../server/workspace.ts',import.meta.url))],
      {stdio:['ignore','ignore','inherit','ipc'],env:{YX_DECK_WORKSPACE_PORT:'0',YX_DECK_BIND:'127.0.0.1',
      YX_DECK_INTERNAL_SECRET:'local-test',YX_DECK_DATA_DIR:root,YX_DECK_LLM_BASE:base,YX_DECK_LLM_KEY:'fake',
      YX_PHOTO_DECK_API_BASE:base,YX_PHOTO_DECK_API_KEY:'fake',...extra}})
    const [port]=await Promise.race([once(child,'message'),once(child,'exit').then(()=>{throw Error('start failed')})])
    return {child,port}
  }
  let instance=await start()
  async function stop(){
    if(instance.child.exitCode===null&&!instance.child.killed){instance.child.kill();await once(instance.child,'exit')}
  }
  t.after(async()=>{await stop();stub.closeAllConnections();stub.close();rmSync(root,{recursive:true,force:true})})
  const api=async (path:string,body?:any,project='p_one',tenant='local',doc='proposal')=>{
    const r=await fetch('http://127.0.0.1:'+instance.port+'/api/'+path+'?project='+project+'&document='+doc,
      {headers:{'x-yx-internal':'local-test','x-yx-tenant':tenant},...body?{method:'POST',body:JSON.stringify(body)}:{}})
    return {code:r.status,...await r.json() as any}
  }
  async function finish(id:string,project='p_one'){
    const end=Date.now()+delay*4+5000
    while(Date.now()<end){
      const {job}=await api('jobs/'+id,undefined,project)
      if(job.status!=='running')return job
      await wait(delay>2000?1500:50)
    }
    throw Error('job timeout')
  }
  const rev=(await api('state')).revision
  return {root,hits,api,finish,restart:async()=>{await stop();instance=await start()},
    text:{brief:'四年级的茶园观察',pageCount:11,requestId:'text-local-test-123',expectedRevision:rev},
    photos:{requestId:'photo-local-test-123',expectedRevision:rev,items:[{targetPage:0,scene:'茶园入口'},{targetPage:1,scene:'茶树枝叶'}]}}
}

test('文案和配图均可超过原 120 秒，提交立即返回，关页后只查进度', {timeout:170000}, async t=>{
  const delay=process.env.PPT_SLOW_TEST==='1'?125000:300
  const {api,text,photos,hits,finish,restart,root}=await lab(t,delay)
  const start=Date.now()
  const p={...photos,items:photos.items.slice(0,1)}
  const [first,img]=await Promise.all([api('jobs/content',text),api('jobs/photos',p,'p_other')])
  assert.equal(first.code,202);assert.equal(img.code,202)
  t.diagnostic('accept ms '+(Date.now()-start))
  assert(Date.now()-start<2000)
  assert.equal((await api('jobs/pending',undefined,'p_new','local','handbook')).active,true)
  assert.equal((await api('jobs/pending',undefined,'p_one','other')).active,false)
  const dup=await api('jobs/content',{...text,requestId:'other-click-1234'})
  assert.equal(dup.job.id,first.job.id)
  assert.equal((await api('jobs/photos',photos)).code,409)
  for(const scope of [['p_other'],['p_one','other'],['p_one','local','handbook']]){
    assert.equal((await api('jobs/'+first.job.id,undefined,...scope)).code,404)
  }
  const [a,b]=await Promise.all([finish(first.job.id),finish(img.job.id,'p_other')])
  assert.equal((await api('jobs/pending')).active,false)
  t.diagnostic(JSON.stringify({elapsedMs:Date.now()-start,text:a.status,image:b.status,hits:hits.length}))
  assert.equal(a.status,'succeeded');assert.equal(b.status,'succeeded')
  assert.equal(hits.length,2)
  assert(JSON.stringify((await api('state')).pages).includes(safe))
  assert.equal((await api('jobs/content',{...text,brief:'内容修改'})).code,409)
  await restart()
  assert.equal((await api('jobs/content',text)).job.id,a.id)
  assert.equal((await api('jobs/photos',p,'p_other')).job.id,b.id)
  assert.equal(hits.length,2)
  assert(!readFileSync(join(root,'workspaces/local/p_one/.generation-jobs.json'),'utf8').includes(text.brief))
})

test('连点、关页、服务重启均不会补发，未知结果须单独确认',async t=>{
  const {api,photos,hits,restart,finish}=await lab(t,500)
  const requests=await Promise.all(Array.from({length:8},()=>api('jobs/photos',photos)))
  const id=requests[0].job.id
  assert(requests.every(r=>r.job.id===id))
  for(let i=0;i<50&&!hits.length;i++)await wait(10)
  assert.equal(hits.length,1)
  await restart()
  const old=(await api('jobs/latest')).job
  assert.equal(old.status,'interrupted')
  assert.equal((await api('jobs/photos',photos)).job.id,id)
  const changed={...photos,requestId:'different-local-0123',items:[photos.items[1]]}
  assert.equal((await api('jobs/photos',changed)).code,409)
  assert.equal(hits.length,1)
  const accepted=await api('jobs/photos',{...changed,acknowledge:id})
  assert.equal((await finish(accepted.job.id)).status,'succeeded')
  assert.equal(hits.length,2)
})

test('批量逐页处理，已保存张数准确，停止后续配图且不撤销已提交的单张',async t=>{
  const {api,photos,hits,finish}=await lab(t)
  const bad={...photos,items:[photos.items[0],photos.items[0]]}
  assert.equal((await api('jobs/photos',bad)).code,400)
  assert.equal(hits.length,0)
  const {job}=await api('jobs/photos',photos)
  assert.equal(job.page,1)
  assert.equal((await api('jobs/'+job.id+'/stop',{},'p_other')).code,409)
  assert.equal((await api('jobs/'+job.id+'/stop',{})).job.stopRequested,true)
  const done=await finish(job.id)
  assert.equal(done.completed,1);assert.equal(done.status,'stopped');assert.equal(hits.length,1)
  const first=await api('state')
  assert(first.pages[0].photo.startsWith('ai'))
  const start=await api('jobs/photos',{...photos,expectedRevision:first.revision,requestId:'next-batch-local',items:[photos.items[1],{targetPage:2,scene:'记录叶脉'}]})
  const end=await finish(start.job.id)
  assert.equal(end.completed,2);assert.equal(end.status,'succeeded')
  assert.equal(end.revision,(await api('state')).revision)
  assert.equal(hits.length,3)
})

test('生成过程中人工改稿，文案不覆盖，图片仅存图库，未提交的页面不扣次',async t=>{
  const {api,text,photos,hits,finish}=await lab(t)
  const {job}=await api('jobs/content',text)
  const edit=await api('page/0',{title:'人工修订'})
  assert.equal(edit.code,200)
  assert.equal((await finish(job.id)).status,'conflict')
  assert.equal((await api('state')).pages[0].title,'人工修订')
  const rev=(await api('state')).revision
  const start=await api('jobs/photos',{...photos,expectedRevision:rev})
  await api('page/0',{title:'再次修订'})
  const done=await finish(start.job.id)
  assert.equal(done.status,'conflict');assert.match(done.message,/图库/)
  const current=await api('state')
  assert.equal(current.pages[0].title,'再次修订')
  assert(current.photos.some((p:any)=>p.key.startsWith('ai')))
  assert.equal(hits.length,2)
})

test('敏感字段拒绝落稿，不回显金额。断线、结构错误不重试',async t=>{
  const {api,text,photos,hits,finish}=await lab(t)
  const first=await api('jobs/content',{...text,brief:'测试混写'})
  const bad=await finish(first.job.id)
  assert.equal(bad.status,'failed')
  assert.equal(bad.rule,'POL_AGENT_READ_REDACTED')
  // UUID 和毫秒时间戳可能随机包含 617，只排除已核对格式的系统字段。
  const {id,started,updated,...receipt}=bad
  assert.equal(id,first.job.id)
  assert.match(id,/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/)
  assert(Number.isSafeInteger(started) && Number.isSafeInteger(updated))
  assert(!JSON.stringify(receipt).includes('617'))
  assert.equal((await api('state')).revision,text.expectedRevision)
  const partial=await api('jobs/photos',{...photos,items:[photos.items[0],{targetPage:1,scene:'断线'},{targetPage:2,scene:'请勿发出'}]})
  const result=await finish(partial.job.id)
  assert.equal(result.status,'interrupted')
  assert.equal(result.completed,1);assert.equal(result.page,2)
  assert.equal(hits.length,3)
  const more=await api('jobs/content',{...text,brief:'残缺',requestId:'invalid-local-123'},'p_two')
  await finish(more.job.id,'p_two')
  assert.equal(hits.length,4)
})

test('缓存淘汰不产生第二个写入者。计费额度只计实际提交的各页',async t=>{
  const {api,photos,hits,finish}=await lab(t,200,{YX_DECK_MAX_CACHED_WORKSPACES:'1',YX_DECK_IMG_DAILY_LIMIT:'1'})
  const first=await api('jobs/photos',photos)
  assert.equal((await api('state',undefined,'p_other')).code,429)
  const duplicate=await api('jobs/photos',photos)
  assert.equal(duplicate.job.id,first.job.id)
  const done=await finish(first.job.id)
  assert.equal(done.completed,1)
  assert.equal(done.status,'failed')
  assert.match(done.message,/上限/)
  assert.equal(hits.length,1)
  assert.equal((await api('state',undefined,'p_other')).code,200)
  assert.equal((await api('jobs/latest')).job.id,done.id)
})

test('旧入口与新版共用防重记录，命中本地图库不消耗新的日额度',async t=>{
  const {api,photos,hits,finish}=await lab(t,120,{YX_DECK_IMG_DAILY_LIMIT:'1'})
  const [one]=photos.items
  const {job}=await api('jobs/photos',{...photos,items:[one]})
  const legacy=await api('photos/generate',{...one,expectedRevision:photos.expectedRevision})
  assert.equal(legacy.code,409);assert.equal(legacy.job.id,job.id)
  assert.equal((await api('export',{})).code,409)
  const a=await finish(job.id)
  const b=await api('jobs/photos',{...photos,expectedRevision:a.revision,requestId:'reuse-photo-0001',items:[{...one,targetPage:1}]})
  assert.equal((await finish(b.job.id)).status,'succeeded')
  const end=await api('state')
  assert.equal(end.pages[0].photo,end.pages[1].photo)
  assert.equal(end.photos.length,1)
  assert.equal(hits.length,1)
})

test('手册任务按文档隔离，返回无效结构也只调用一次',async t=>{
  const {api,text,hits}=await lab(t,60)
  const book=(name:string,body?:unknown)=>api(name,body,'p_one','local','handbook')
  const before=await book('state')
  const {job}=await book('jobs/content',{...text,brief:'残缺的手册',expectedRevision:before.revision,pageCount:12})
  assert.equal(job.status,'running')
  assert.equal((await api('jobs/'+job.id)).code,404)
  for(let i=0;i<50&&(await book('jobs/latest')).job.status==='running';i++)await wait(30)
  const after=await book('state')
  assert.equal(after.job.status,'interrupted')
  assert.equal(after.revision,before.revision)
  assert.equal(hits.length,1)
})
