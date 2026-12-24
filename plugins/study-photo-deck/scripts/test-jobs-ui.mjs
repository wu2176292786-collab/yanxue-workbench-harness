// Pass a freshly unpacked 0.3.6 package. No profile, external network or paid calls.
import {once} from 'node:events'
import {createServer} from 'node:http'
import {spawn} from 'node:child_process'
import {readFileSync,rmSync,mkdtempSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {tmpdir} from 'node:os'
import {createRequire} from 'node:module'
import {Readable} from 'node:stream'
import {setTimeout as wait} from 'node:timers/promises'
import assert from 'node:assert/strict'
import {generateContent} from '../server/content-gen.ts'

const root=fileURLToPath(new URL('../',import.meta.url))
const pkg=resolve(process.argv[2])
const require=createRequire(resolve(process.env.TEST_DEPS || '../study-planning','package.json'))
const {chromium}=require('playwright')
const {build}=require('esbuild')
const {apply}=await import(pathToFileURL(join(pkg,'lib/index.js')).href)
const client=readFileSync(join(pkg,'lib/client.js'),'utf8')
const loader=(await build({stdin:{resolveDir:root,contents:`
  const React=require('react'), jsx=require('react/jsx-runtime')
  const {createRoot}=require('react-dom/client')
  window.__ModuleLoader__={load({factory}){
    const {apply}=factory(id=>id==='react'?React:jsx)
    apply({layout:{selectPanel(){}},effect:f=>f(),slots:{inject(k,f){f()},register(o,c){
      if(o.name==='main') createRoot(document.getElementById('app')).render(React.createElement(c))
    }}})
  }}
`},bundle:true,write:false})).outputFiles[0].text
process.env.YX_DECK_LLM_MOCK='1'
const {content}=await generateContent('茶园',6)
const safe='每人1份观察记录单，完成本次观察任务'
content.grouping={heading:'分组与职责',cards:[{title:'记录员',body:safe}]}
content.preparation={heading:'行前准备',cards:[{title:'携带',body:'纸笔'}]}
content.venue={heading:'茶园实景',body:'观察梯田',photoScene:'茶园梯田'}
const projectId='p_demo035'
const snap={projectName:'茶园观察',requirements:{students:38},budgetItems:[{unitPriceMinor:61789}],
  proposal:{m09:{content:'采购价617.89元'}},itinerary:Array.from({length:12},(_,i)=>({
    title:i===11?'返校终点交接':'茶园观察'+(i+1),day:i<8?1:2,startAt:'09:00',activity:i===0?'每人1份任务卡':'小组活动'}))}
let texts=0,images=0,loseReceipt=false
const fake=createServer(async(req,res)=>{
  let input=''
  for await(const b of req)input+=b
  assert.doesNotMatch(input,/61789|617\.89|采购价/)
  if(req.url==='/v1/images/generations'){
    images++;await wait(2150)
    res.end(JSON.stringify({data:[{b64_json:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='}]}))
  }else{
    assert.equal(req.url,'/v1/chat/completions')
    texts++; await wait(3200)
    res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(content)}}]}))
  }
})
fake.listen(0,'127.0.0.1');await once(fake,'listening')
const url='http://127.0.0.1:'+fake.address().port
const dir=mkdtempSync(join(tmpdir(),'ui-036-'))
const child=spawn(process.execPath,['--input-type=module','-e',
  "import http from 'node:http';const listen=http.Server.prototype.listen;http.Server.prototype.listen=function(...a){this.once('listening',()=>process.send(this.address().port));return listen.apply(this,a)};await import('./server/workspace.ts')"],
  {cwd:root,stdio:['ignore','ignore','inherit','ipc'],env:{YX_DECK_DATA_DIR:dir,YX_DECK_LLM_KEY:'fake',YX_DECK_LLM_BASE:url,YX_PHOTO_DECK_API_BASE:url,YX_PHOTO_DECK_API_KEY:'fake',YX_DECK_WORKSPACE_PORT:'0',YX_DECK_BIND:'127.0.0.1'}})
let browser,page
try{
  const [port]=await Promise.race([once(child,'message'),once(child,'exit').then(()=>{throw Error('local service failed')})])
  const base='http://127.0.0.1:'+port
  const tools={}
  let entry
  await apply({sessionProjections:{register(){}},tools:{register:t=>tools[t.name]=t},webServer:{register:o=>entry=o.handler},effect:f=>f(),on(){},skills:{register(){}}},{deckApiBase:base,fetchImpl:async(u,o)=>{
    const endpoint=new URL(u)
    if(o.method==='GET'&&endpoint.pathname.endsWith('/planning'))return Response.json(snap)
    if(o.method==='GET'&&endpoint.pathname.endsWith('/handbooks/student'))return Response.json({})
    assert.equal(endpoint.origin,base)
    if(o.method==='POST'){
      assert.equal(endpoint.pathname,'/api/jobs/content')
      assert.equal(JSON.parse(o.body).projectFacts.stops.length,12)
    }
    return fetch(u,o)
  }})
  browser=await chromium.launch({channel:'chrome',headless:true})
  page=await browser.newPage({viewport:{width:1300,height:860}})
  const errors=[]
  page.on('pageerror',e=>{errors.push(e.message);console.error(e.message)})
  page.on('dialog',d=>d.accept())
  page.setDefaultTimeout(12000)
  await page.route('**/*',async route=>{
    const req=route.request(),u=new URL(req.url())
    if(u.origin!=='http://127.0.0.1:4199')return route.abort()
    if(u.pathname==='/shell')return route.fulfill({contentType:'text/html',body:'<meta charset="utf-8"><style>body{margin:0}#app{height:100vh}</style><div id="app"></div>'})
    if(u.pathname==='/study/api/workspace')return route.fulfill({json:{projectId,name:'茶园两日研学'}})
    if(u.pathname==='/study-photo-deck/enter'){
      let status,body
      await entry(Object.assign(Readable.from([req.postDataBuffer()]),{url:u.pathname,method:'POST'}),
        {writeHead:n=>status=n,end:b=>body=JSON.parse(b)})
      return route.fulfill({status,json:body})
    }
    const response=await route.fetch({url:base+u.pathname+u.search,maxRedirects:0})
    if(loseReceipt && u.pathname==='/api/jobs/content'){
      assert.equal(response.status(),202)
      loseReceipt=false
      return route.abort()
    }
    return route.fulfill({response})
  })
  const shell=async()=>{
    await page.goto('http://127.0.0.1:4199/shell')
    await page.addScriptTag({content:loader})
    await page.addScriptTag({content:client})
    await page.frameLocator('iframe').locator('#task-check').waitFor()
  }
  const button=name=>page.getByRole('button',{name,exact:true})
  await shell()
  await button('设计方案').click()
  await page.locator('[aria-label="自定义页数"]').fill('12')
  const check=page.locator('.dialog input[type=checkbox]')
  if(await check.count()) await check.first().check()
  await button('生成 12 页文案').click()
  const status=()=>tools.study_deck_status.execute({projectId,document:'proposal'},{})
  await page.getByText(/正在撰写文案/).waitFor()
  assert.equal((await status()).job.status,'running')
  await button('回工作台看进度').click()
  const frame=page.frameLocator('iframe')
  await frame.locator('#task-info').filter({hasText:'正在撰写文案'}).waitFor()
  await shell()
  await frame.locator('#task-info').filter({hasText:'文案已保存'}).waitFor()
  if(await frame.locator('#task-open').isVisible())await frame.locator('#task-open').click()
  assert.equal((await status()).pageCount,12)
  assert.equal(texts,1)
  await button('批量配图').click()
  const boxes=page.locator('.dialog input[type=checkbox]:enabled')
  await boxes.first().waitFor()
  for(let i=0;i<await boxes.count();i++)await boxes.nth(i).setChecked(i<2)
  await button('确认付费生成 2 张').click()
  await page.getByText(/正在生成第 1 张/).waitFor()
  await shell()
  await frame.locator('#task-info').filter({hasText:'配图 1 / 2'}).waitFor()
  await frame.locator('#task-info').filter({hasText:'配图已完成'}).waitFor()
  assert.equal(images,2)
  assert.equal((await status()).job.completed,2)
  // Lost HTTP receipt: the embedded editor must discover the original job
  // via a read, without a second POST or a second charge.
  await frame.locator('#task-open').click()
  await frame.locator('#content-btn').click()
  await frame.locator('#content-brief').fill('四年级茶园观察课，逐组记录茶叶')
  loseReceipt=true
  await frame.locator('#content-gen-btn').click()
  await frame.locator('#task-info').filter({hasText:'正在撰写文案'}).waitFor()
  await frame.locator('#task-info').filter({hasText:'文案已保存'}).waitFor()
  assert.equal(texts,2)
  assert.equal(loseReceipt,false)
  assert.deepEqual(errors,[])
  console.log('PASS: packaged wizard, status tool, reload during writing and batch, two distinct texts, two pictures, lost receipt')
} catch(e) {
  console.error((await page?.locator('body').innerText().catch(()=>'')).slice(-350))
  throw e
} finally {
  await browser?.close()
  child.kill();fake.closeAllConnections();fake.close()
  rmSync(dir,{recursive:true,force:true})
}
