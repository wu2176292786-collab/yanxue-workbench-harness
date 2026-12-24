// Run against an empty, temporary data directory. No production browser, model, or project is used.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { apply } from '../../study-material-design/src/index.ts'

test('Agent 顶栏新建、切换、取消删除、删除其它项目、当前项目和最后一项', {timeout: 60000}, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'project-actions-'))
  const stateFile = join(dir, 'state.json')
  const host = '127.0.0.1'
  const original = process.env
  process.env = { ...original, NODE_ENV:'test', DSH_HOME: dir, YX_DATA_DIR: dir, AUTH_REQUIRED:'false',
    TENANT_AUTH_MODE:'off', YX_LOCAL_TRUST_BROWSER:'1', DATABASE_URL:'', YX_TELEMETRY:'off' }
  delete process.env.YX_TENANT_TOKEN
  delete process.env.YX_TENANT_TOKEN_FILE
  delete process.env.YX_TENANT_ID
  const { buildApp } = await import('../../../study-mock/server/src/app.ts')
  const { JsonlProjectStore } = await import('../../../study-mock/server/src/projects/store.ts')
  const { JsonlPlanningStore } = await import('../../../study-mock/server/src/planning/store.ts')
  const { MemoryAuthStore } = await import('../../../study-mock/server/src/auth/store.ts')
  const { LogSmsSender } = await import('../../../study-mock/server/src/auth/sms.ts')
  const { LocalStorageDriver } = await import('../../../study-mock/server/src/storage/index.ts')
  const projectStore = new JsonlProjectStore(join(dir, 'projects.jsonl'))
  const backend = buildApp({ projectStore, planningStore:new JsonlPlanningStore(join(dir, 'planning.jsonl')),
    authStore:new MemoryAuthStore(), smsSender:new LogSmsSender(), storage:new LocalStorageDriver(), drivers:{storage:'local',authStore:'memory'} })
  let browser, server
  t.after(async () => {
    await browser?.close()
    server?.closeAllConnections(); server?.close()
    await backend.close()
    process.env = original
    rmSync(dir, { recursive:true, force:true })
  })
  const studyApiBase = await backend.listen({ host, port:0 })
  const create = async (name, school) => {
    const result = await backend.inject({method:'POST',url:'/api/projects',payload:{name,school,activityDate:'2027-04-12'}})
    assert.equal(result.statusCode,201)
    return result.json().project.projectId
  }
  const first = await create('湿地里的候鸟', '白鹭小学')
  const second = await create('从一滴水到一条河', '青禾中学')
  writeFileSync(stateFile,JSON.stringify({projectId:first,links:{[first]:['session-first']}}))
  let handler
  apply({ on() {}, inject(){}, effect:f=>f(), tools:{register(){}}, systemPrompt:{context(){}},skills:{register(){}},webServer:{register:h=>{handler=h.handler}} },{studyApiBase,stateFile})
  const moduleDir = resolve('node_modules')
  const bundle = await build({write:false,bundle:true,platform:'browser',jsx:'automatic',define:{__COLLAB_DEMO__:'false'},
    alias:{react:join(moduleDir,'react'),'react-dom':join(moduleDir,'react-dom')},
    stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
      import { createRoot } from 'react-dom/client'
      import { useState } from 'react'
      import { apply } from '../study-material-design/src/client/index.tsx'
      import { PlanningStudio } from './src/client/Studio.tsx'
      import { STUDIO_CSS } from './src/client/styles.ts'
      let Header,props,open,seq=0
      const list={ids:['session-first'],byId:{'session-first':{updatedAt:1,title:'原对话',blank:false}}}
      const workspace = {workspaceId:'test',sessionIds:list.ids, createdAt:new Date().toISOString()}
      const drafts = {'session-first':'原来的未发草稿'}
      window.switchCount=0
      window.addEventListener('study:workspace-changed',()=>window.switchCount++)
      apply({effect:f=>f(),on(){},locale:{register(){},bind:()=>s=>s},theme:{getTheme:()=>({preference:'light'}),overrideTokens(){}},
        slots:{inject:(name,cb)=>cb(),register:(slot,View)=>{if(slot.name==='conversation.session.header'){Header=View;props=slot.inject()}}},
        sidebarRightTabs:{register(){}},sidebarRight:{openTab(kind){window.rightTab=kind}, isExpanded:()=>true},layout:{selectPanel(){}},
        get:name=>name==='workspaces'?{list:{getSnapshot:()=>({items:[workspace]})}}:{input:{requestDraftInitialization:(id,options)=>{drafts[id]??=options.prompt}}},
        sessions:{list:{getSnapshot:()=>list},binding:id=>id,create:async()=>{const id='session-'+(++seq);list.ids.push(id);list.byId[id]={updatedAt:seq,blank:true};return id}},
        uiWorkspace:{openSession:id=>open(id)}
      })
      const css=document.createElement('style'); css.textContent=STUDIO_CSS;document.head.append(css)
      function Page(){const [id,setId]=useState('session-first');open=setId;return <main>
        <section><Header {...props} useSessionList={fn=>fn(list)} sessionId={id}/><p id="draft">{drafts[id]}</p></section>
        <div style={{height:'100vh',overflow:'hidden'}}><PlanningStudio sessionId={id} askAgent={()=>'failed'}/></div>
      </main>}
      createRoot(document.getElementById('app')).render(<Page />)
    `}})
  let deletes=0, creates=0, failFocus=false, denyDelete=false
  server=createServer((req,res)=>{
    if(req.url==='/')return res.end('<!doctype html><meta charset="utf-8"><style>body{margin:0;background:#fff;color:#202226;font:14px system-ui}main{display:grid;grid-template-columns: minmax(0,1fr) minmax(0,1fr)}#draft{padding:20px;color:#727887}@media(max-width:740px){main{display:block}}</style><div id="app"></div><script src="/app.js"></script>')
    if(req.url==='/app.js')return res.end(bundle.outputFiles[0].contents)
    if(req.url.startsWith('/__yx/credits'))return res.writeHead(404).end('{}')
    if(req.url==='/study/api/projects'&&req.method==='POST')creates++
    if(req.method==='DELETE'){
      deletes++
      if(denyDelete)return res.writeHead(403).end(JSON.stringify({message:'你没有删除权限'}))
    }
    if(failFocus&&req.url==='/study/api/workspace-focus')return res.writeHead(503).end(JSON.stringify({message:'请稍后再试'}))
    return handler(req,res)
  })
  await new Promise(ok=>server.listen(0,host,ok))
  const url='http://'+host+':'+server.address().port
  browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_EXECUTABLE_PATH})
  const page=await browser.newPage({viewport:{width:1240,height:800}})
  const errors=[];page.on('pageerror',e=>errors.push(e.message));page.setDefaultTimeout(6000)
  await page.route('**/*',route=>new URL(route.request().url()).origin===url?route.continue():route.abort())
  const shot=async name=>{if(process.env.PROJECT_SCREENSHOTS)await page.screenshot({path:join(process.env.PROJECT_SCREENSHOTS,name+'.png'),animations:'disabled'})}
  t.after(()=>{if(errors.length)console.error(errors)})
  await page.goto(url)
  const title=page.locator('.st-projswitch'), menu=page.getByRole('dialog',{name:'切换研学项目'})
  const createButton=menu.getByRole('button',{name:'新建项目'}), name=page.getByLabel('项目名称',{exact:true})
  const del=label=>menu.getByRole('button',{name:'删除项目 '+label,exact:true})
  const confirm=page.getByRole('button',{name:'确认删除',exact:true})
  const heading=async text=>title.getByText(text,{exact:true}).waitFor()
  const current=()=>JSON.parse(readFileSync(stateFile,'utf8')).projectId
  await heading('湿地里的候鸟');await title.click();await del('从一滴水到一条河').waitFor();await shot('menu')
  await createButton.click();await name.waitFor();await name.fill('  ');await name.press('Enter');await page.getByText('请填写项目名称').waitFor();assert.equal(creates,0)
  await name.fill('春日自然笔记');await shot('create');await name.press('Enter');await heading('春日自然笔记')
  const added=current();assert.notEqual(added,first);assert.equal(creates,1)
  await page.waitForFunction(()=>document.querySelector('.sp-project')?.selectedOptions[0].text==='春日自然笔记')
  // 策划下拉也应进入该项目自己的对话，不能把新项目的预填指令关联给旧项目。
  const planning = page.locator('.sp-project')
  await planning.selectOption(first);await heading('湿地里的候鸟')
  assert.equal(await page.locator('#draft').textContent(),'原来的未发草稿')
  assert.deepEqual(JSON.parse(readFileSync(stateFile,'utf8')).links[first],['session-first'])
  await page.waitForFunction(()=>window.rightTab==='study-planning')
  await page.waitForFunction(id=>document.querySelector('.sp-project')?.value===id,first)
  await planning.selectOption(added);await heading('春日自然笔记')
  assert.ok((await page.locator('#draft').textContent()).includes(added))
  await title.click();await del('从一滴水到一条河').click();await confirm.waitFor();await shot('delete');await page.keyboard.press('Escape');await menu.waitFor();assert.equal(deletes,0)
  const changes=await page.evaluate(()=>window.switchCount)
  denyDelete=true;await del('从一滴水到一条河').click();await confirm.click();await page.getByRole('alert').getByText('你没有删除权限').or(page.getByText('你没有删除权限',{exact:true})).first().waitFor();assert.ok(await projectStore.getProject(second));denyDelete=false
  await confirm.click();await menu.getByText('2 个项目').waitFor();assert.equal(current(),added);assert.equal(await page.evaluate(()=>window.switchCount),changes);assert.equal(await projectStore.getProject(second),null)
  await page.waitForFunction(()=>document.querySelector('.sp-project')?.options.length===2)
  await del('春日自然笔记').click();await confirm.click();await heading('湿地里的候鸟');assert.equal(current(),first);assert.equal(await page.locator('#draft').textContent(),'原来的未发草稿')
  await title.click();await del('湿地里的候鸟').click();await confirm.click();await heading('新的研学项目');assert.equal(current(),null)
  await page.getByText('还没有研学项目',{exact:true}).waitFor();await title.click();await menu.getByText('还没有项目',{exact:true}).waitFor()
  for (const width of [365, 1024, 320, 365]) {
    await page.setViewportSize({width, height:720})
    const bounds=await menu.boundingBox()
    assert.ok(bounds.x>=0 && bounds.x+bounds.width<=width, `menu extends outside ${width}px viewport`)
  }
  await shot('empty')
  await createButton.click();await name.fill('重新出发');failFocus=true;await name.press('Enter');await page.getByText(/项目已创建，未能打开/).waitFor();failFocus=false
  assert.equal(creates,2);assert.equal((await projectStore.listProjects({limit:100})).total,1)
  await title.click();await menu.locator('.st-recent-item').filter({hasText:'重新出发'}).click();await heading('重新出发');await shot('mobile')
  const duplicate=await create('重新出发','第二所学校')
  await title.click()
  await del('重新出发 · '+duplicate.slice(-6)).click()
  await confirm.click()
  await menu.getByText('1 个项目').waitFor()
  assert.equal(await projectStore.getProject(duplicate),null)
  assert.ok(await projectStore.getProject(current()))
  assert.deepEqual(errors,[])
})
