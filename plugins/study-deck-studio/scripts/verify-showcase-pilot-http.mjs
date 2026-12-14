/** Offline smoke of the same authenticated-workbench handler. The host's cookie gate
 * is covered by a separate full-host test; this script does not emulate authentication.
 * No gateways or real models run.
 */
import { createServer } from 'node:http'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { apply } from '../lib/index.js'
const sourceFile=process.env.YX_SHOWCASE_SOURCE
if(!sourceFile)throw Error('Set YX_SHOWCASE_SOURCE to the synthetic 3-slide source from verify-showcase-offline.mjs')
const runtime=process.env.YX_PPT_HOST_RUNTIME||resolve(dirname(fileURLToPath(import.meta.url)),'..','..','..','runtime')
const dir=await mkdtemp(join(tmpdir(),'yx-pilot-http-'))
const source=await readFile(sourceFile)
const dig=()=>createHash('sha256').update(source).digest('hex')
await writeFile(join(dir,'sample.pptx'),source)
process.env.YX_PPT_SHOWCASE_MODE='offline-fixture'
process.env.YX_PPT_SHOWCASE_FIXTURE_PROJECT='p_test'
process.env.YX_PPT_SHOWCASE_FIXTURE_ARTIFACT='fixture-ppt'
process.env.YX_PPT_HOST_RUNTIME=runtime
const fixture={projectId:'p_test',revision:3,artifacts:[{artifactId:'fixture-ppt',url:'/study-deck/files/sample.pptx',type:'proposal',title:'三页合成稿',stale:false}]}
const listen=async handler=>{
  const s=createServer(handler)
  await new Promise(resolve=>s.listen(0,'127.0.0.1',resolve))
  return [s,'http://127.0.0.1:'+s.address().port]
}
const [backend,api]=await listen((req,res)=>res.end(JSON.stringify(fixture)))
let host
try{
  let handler, base
  apply({tools:{register(){}},webServer:{register(r){handler=r.handler}},skills:{register(){}},effect(f){f()}},
    {deckRoot:dir,studyApiBase:api})
  ;[host,base]=await listen(handler)
  const q='?project=p_test&artifact=fixture-ppt&version='+dig()
  const root=base+'/study-deck/api/showcase'
  assert.equal((await fetch(root+q.replace('fixture-ppt','other'))).status,404)
  assert.equal((await fetch(root+q.replace(dig(),'1'.repeat(64)))).status,409)
  const act=(payload, same=true)=>fetch(root+q,{method:'POST',headers:{'content-type':'application/json',...(same?{'sec-fetch-site':'same-origin'}:{})},
    body:JSON.stringify(payload)})
  assert.equal((await act({action:'start',confirmOffline:true},false)).status,403)
  assert.equal((await act({action:'start'})).status,400)
  assert.equal((await act({action:'start',confirmOffline:true})).status,200)
  assert.equal((await act({action:'export'})).status,400)
  let state
  for(let i=0;i<60;i++){
    state=(await (await fetch(root+q)).json()).job
    if(state.pages.every(p=>p.state==='review'))break
    await delay(250)
  }
  assert.equal(state.pages.length,3)
  assert.ok(state.pages.every(p=>p.state==='review'),JSON.stringify(state))
  assert.equal((await fetch(root+'/page'+q+'&page=1&which=candidate&sha=old')).status,409)
  const png=await fetch(root+'/page'+q+'&page=1&which=candidate&sha='+state.pages[0].candidate.sha)
  assert.equal(png.status,200)
  assert.equal(png.headers.get('content-type'),'image/png')
  assert.equal((await act({action:'choose',page:1,picked:'candidate',sha:state.pages[0].candidate.sha})).status,400)
  for(const page of state.pages){
    const picked=page.number===2?'source':'candidate'
    assert.equal((await act({action:'choose',page:page.number,picked,sha:picked==='source'?page.sourceSha:page.candidate.sha,confirmReviewed:true,expectedAttempt:page.attempt,expectedDecisionVersion:page.decisionVersion})).status,200)
  }
  const previouslyOpen=state.pages[0]
  const replacedChoice=await act({action:'choose',page:1,picked:'source',sha:previouslyOpen.sourceSha,confirmReviewed:true,
    expectedAttempt:previouslyOpen.attempt,expectedDecisionVersion:previouslyOpen.decisionVersion})
  assert.equal(replacedChoice.status,400)
  assert.match((await replacedChoice.json()).message,/刷新/)
  const accepted=(await (await fetch(root+q)).json()).job
  assert.equal((await act({action:'export',expectedDecisions:[0,0,0]})).status,400)
  assert.equal((await act({action:'export',expectedDecisions:accepted.pages.map(p=>p.decisionVersion)})).status,200)
  const ppt=await fetch(root+'/download'+q)
  assert.equal(ppt.status,200)
  assert.equal(Buffer.from(await ppt.arrayBuffer()).subarray(0,2).toString(),'PK')
  assert.deepEqual(await readFile(join(dir,'sample.pptx')),source)
  fixture.artifacts[0].stale=true
  assert.equal((await fetch(root+'/download'+q)).status,409)
  console.log('PASS: scoped workbench HTTP start, cross-origin fence, 3 live page rasters, explicit page decisions, versioned image URLs and image-only PPTX download. No AI calls.')
}finally{
  host?.closeAllConnections();host?.close();backend.closeAllConnections();backend.close()
  await rm(dir,{recursive:true,force:true})
}
