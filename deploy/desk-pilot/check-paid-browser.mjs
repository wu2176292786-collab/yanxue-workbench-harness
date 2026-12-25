import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {resolve} from 'node:path'
import {createRequire} from 'node:module'
import test from 'node:test'
import {setup,png} from '../../study-mock/server/test/desk-paid-fixture.mjs'
const require=createRequire(resolve(process.env.DESK_TEST_TOOLS??'.','package.json'))
const {chromium}=require('playwright')
const {build}=require('esbuild')
const I=resolve(import.meta.dirname,'../../plugins/study-material-design')
const U=resolve(process.env.DESK_REPORT_DIR??'dist/desk-browser')
import fs from 'node:fs'
fs.mkdirSync(U,{recursive:true})
const bundled=await build({stdin:{contents:`import {createRoot} from 'react-dom/client';
import {DeskEntry} from './src/client/desk/DeskEntry.tsx';
createRoot(document.querySelector('#root')).render(<DeskEntry select={()=>{}}><div>原工作台</div></DeskEntry>)`,
  resolveDir:I,loader:'tsx'},platform:'browser',jsx:'automatic',define:{__COLLAB_DEMO__:'false'},bundle:true,write:false})
async function paidBrowser(t){
  const x=await setup(t)
  const browser=await chromium.launch({channel:'chrome',headless:true})
  t.after(()=>browser.close())
  const errors=[]
  const proxy=createServer(async(req,res)=>{
    const url=new URL(req.url,origin);
    if(url.pathname==='/'){res.setHeader('content-type','text/html;charset=utf-8');return res.end('<!doctype html><body style="margin:0;height:100vh;font:14px system-ui"><div style="padding:9px 14px;background:#fdf0d9;color:#744a12">物料设计台 0.4.15　·　隔离演练　·　以下为模拟模型和账单，未产生真实费用</div><div id="root" style="height:calc(100vh - 40px);"></div>')}
    if(!url.pathname.startsWith('/study/api/')){res.statusCode=404;return res.end()}
    const path=url.pathname.slice(6)+url.search
    res.setHeader('content-type','application/json')
    if(path==='/api/workspace')return res.end(JSON.stringify({projectId:x.projectId}))
    if(path==='/api/workspace-focus')return res.end('{"ok":true}')
    const parts=[];for await(const part of req)parts.push(part)
    const q=path.startsWith(x.url)?await x.signed(path,parts.length?JSON.parse(Buffer.concat(parts).toString()):undefined):await x.app.inject({url:path,headers:x.A})
    if(q.statusCode>399)errors.push([path,q.statusCode])
    res.writeHead(q.statusCode,{'content-type':q.headers['content-type'],'cache-control':'no-store'})
    res.end(q.rawPayload)
  })
  proxy.listen(0,'127.0.0.1');await once(proxy,'listening')
  const origin='http://127.0.0.1:'+proxy.address().port
  t.after(()=>{proxy.closeAllConnections();proxy.close()})
  const page=async()=>{
    const p=await browser.newPage({viewport:{width:1420,height:944}})
    p.setDefaultTimeout(6800)
    p.on('pageerror',e=>errors.push(e.message))
    await p.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort())
    await p.goto(origin)
    await p.addScriptTag({content:bundled.outputFiles[0].text})
    try{await p.locator('.md-quote summary').filter({hasText:'AI 生成与费用'}).click()}
    catch(e){console.log(errors,(await p.locator('body').innerText()).slice(-250));throw e}
    return p
  }
  t.after(()=>assert.deepEqual(errors,[]))
  return {x,page,origin}
}

test('排队取消后明确未扣费和重做步骤',async t=>{
  const {x,page}=await paidBrowser(t)
  const q=await x.quote('text')
  const p=await page()
  const panel=p.locator('.md-quote').filter({hasText:'AI 生成与费用'})
  await panel.getByRole('checkbox').check()
  await panel.getByRole('button',{name:/确认发送并生成/}).click()
  await panel.getByRole('button',{name:'取消排队'}).click()
  const cancelled=panel.getByRole('article').filter({hasText:'已取消'})
  await cancelled.waitFor()
  await x.step()
  assert.equal((await x.top()).id,q.id)
  assert.equal((await x.read()).paid.remaining,21)
  assert.equal(x.records.length,0)
  assert.equal(x.checks??0,0)
  assert.match(await cancelled.innerText(),/未扣费.*重新报价.*确认/)
})

test('断网时后台继续，恢复后自动刷新同一任务，明确失败须重新确认',async t=>{
  const {x,page}=await paidBrowser(t)
  const q=await x.quote('text')
  await x.work('paidConfirm',x.approve(q))
  const p=await page()
  const panel=p.locator('.md-quote').filter({hasText:'AI 生成与费用'})
  await panel.getByRole('button',{name:'取消排队'}).waitFor()
  await p.context().setOffline(true)
  const offline=panel.getByText(/暂时无法核对进度/)
  await offline.waitFor()
  x.reject=true
  await x.step()
  await p.context().setOffline(false)
  const failed=panel.getByRole('article').filter({hasText:'未受理'})
  await failed.waitFor()
  assert.match(await failed.innerText(),/第 1 版.*未受理[\s\S]*额度或模型权限.*再次确认/)
  await offline.waitFor({state:'hidden'})
  assert.equal(await panel.getByRole('button',{name:'取消排队'}).count(),0)
  await x.step()
  assert.deepEqual((await x.read()).paid.history.map(t=>t.id),[q.id])
  assert.equal(x.records.length,1)
})

test('隔离浏览器点击真实设计台组件',async t=>{
  const {x,page,origin}=await paidBrowser(t)
  let p=await page()
  const click=t=>p.getByRole('button',{name:t,exact:true}).click()
  const records=[]
  for(const [mode,what,amt] of [['text','文案',1],['base','底图',10],['edit','改图',10]]){
    if(mode==='edit'){
      const form=new FormData()
      form.set('projectId',x.projectId);form.set('file',new Blob([Buffer.from(png,'base64')],{type:'image/png'}),'ref.png')
      const req=new Request('http://localhost',{method:'POST',body:form})
      const res=await x.app.inject({url:'/api/assets/upload',method:'POST',headers:{...x.A,'content-type':req.headers.get('content-type')},payload:Buffer.from(await req.arrayBuffer())})
      assert.equal(res.statusCode,201)
      const {id,version,ownerId}=(await x.read()).assets[0]
      await x.work('saveDraft',{itemId:x.item,version:1,design:{title:'海河',background:{id,version,ownerId}}})
      await p.close();p=await page()
    }
    let panel=p.locator('.md-quote').filter({hasText:'AI 生成与费用'}).first()
    await panel.locator('select').nth(0).selectOption(x.item)
    await panel.locator('select').nth(1).selectOption(mode)
    const model={text:'MiniMax-M3.1-Flash',base:'gpt-image-2.6-flare',edit:'gpt-image-2.6-sunburst'}[mode]
    const models=panel.getByRole('combobox',{name:'模型',exact:true})
    assert.equal(await models.count(),1)
    await models.selectOption(model)
    assert.equal(await models.inputValue(),model)
    if(mode==='edit')assert(await models.getByRole('option',{name:/flare.*未验证改图/}).isDisabled())
    await panel.locator('input').fill(mode==='edit'?'保留构图，将绿色改成青蓝色':'天津海河，帆船与桥梁，五年级城市观察')
    const start=Date.now()
    await click('查看报价 · 免费')
    const confirm='确认发送并生成 · 最多 '+amt+' 积分'
    await p.getByText(confirm,{exact:true}).waitFor()
    const quoteMs=Date.now()-start
    const details=await panel.innerText()
    assert(details.includes(model))
    assert.match(details,mode==='text'?/每百万输入词元 12 积分、每百万输出词元 48 积分/:/1024x1536 px.*1 张.*单价 10 积分/)
    assert(details.includes('总上限 '+amt+' 积分'))
    assert.match(details,/耗时未知/)
    assert.match(details,/报价有效期 10 分钟/)
    assert.equal(x.records.length,records.length)
    await p.screenshot({path:U+'/'+mode+'-报价.png'})
    assert(await p.getByText(confirm,{exact:true}).isDisabled())
    await panel.getByRole('checkbox').check()
    if(mode==='base'){
      // Older pilot responses only carried the cap, without unit rates.
      await p.route(origin+'/study'+x.url,async route=>{
        const response=await route.fetch()
        const json=await response.json()
        delete json.paid.history[0].unitRates
        await route.fulfill({response,json})
      },{times:1})
      await click('刷新任务')
      await panel.getByText('无法核实单价，请刷新任务后重新核对。').waitFor()
      assert(await p.getByText(confirm,{exact:true}).isDisabled())
      await p.close();p=await page()
      panel=p.locator('.md-quote').filter({hasText:'AI 生成与费用'}).first()
      await panel.getByRole('checkbox').check()
      await click('作废报价并修改要求')
      const topic=panel.getByLabel('设计要求')
      assert.equal(await topic.inputValue(),'天津海河，帆船与桥梁，五年级城市观察')
      assert.equal(await panel.getByRole('combobox',{name:'模型',exact:true}).inputValue(),model)
      await topic.fill('海河日出，暖色水彩')
      await click('查看报价 · 免费')
      await panel.getByText(/设计要求：海河日出/).waitFor()
      assert(await p.getByText(confirm,{exact:true}).isDisabled())
      assert(!await panel.getByRole('checkbox').isChecked())
      await x.step()
      assert.equal(x.records.length,records.length)
      await panel.getByRole('checkbox').check()
    }
    await click(confirm)
    await p.locator('.md-quote summary').filter({hasText:'已排队'}).waitFor()
    await p.close()
    await Promise.all([x.step(),x.step()])
    p=await page()
    await p.getByRole('link',{name:'下载'+what}).first().waitFor({timeout:10500})
    const [download]=await Promise.all([p.waitForEvent('download'),p.getByRole('link',{name:'下载'+what}).first().click()])
    const bytes=fs.readFileSync(await download.path())
    assert(bytes.length>8)
    if(mode==='text')assert.equal(bytes.toString(),'城市里的课堂')
    else {
      assert.equal(bytes.toString('ascii',1,4),'PNG')
      assert.deepEqual([bytes.readUInt32BE(16),bytes.readUInt32BE(20)],[1024,1536])
    }
    const row=await x.top()
    records.push({mode,quoteMs,ms:Date.now()-start,charge:row.actual,bytes:bytes.length,status:row.status,calls:x.records.length})
    console.log(records.at(-1))
    await p.screenshot({path:U+'/'+mode+'-完成.png'})
  }
  assert.equal(x.records.length,3)
  fs.writeFileSync(U+'/浏览器实测.json',JSON.stringify(records,null,2))
})

test('换底图只打开所选单件的询价表，聊天确认不能代替授权',async t=>{
  const {x,page}=await paidBrowser(t)
  const second=(await x.work('createItem',{materialId:'poster',purpose:'活动海报'})).state.items[1]
  await x.work('saveDraft',{itemId:second.id,version:0,design:{title:'水岸课堂',background:null}})
  const before=await x.read()
  const p=await page()
  const click=name=>p.getByRole('button',{name,exact:true}).click()
  const send=async request=>{
    await p.getByRole('textbox',{name:'设计要求'}).fill(request)
    await click('发送要求')
  }
  await p.getByRole('complementary').getByRole('button',{name:/#002/}).click()
  await click('设计助手')
  await send('换底图')
  const panel=p.locator('.md-quote').filter({hasText:'AI 生成与费用'})
  const material=panel.getByRole('combobox',{name:'物料',exact:true})
  assert(await material.isVisible())
  assert.equal(await material.inputValue(),second.id)
  assert.equal(await panel.getByLabel('用途').inputValue(),'base')
  assert.equal(await panel.getByLabel('设计要求').inputValue(),'')
  assert.deepEqual((await x.read()).paid.history,[])
  await panel.getByRole('combobox',{name:'模型',exact:true}).selectOption('gpt-image-2.6-flare')
  await panel.getByLabel('设计要求').fill('海河日出，水彩')
  await click('查看报价 · 免费')
  const confirm=panel.getByRole('button',{name:'确认发送并生成 · 最多 10 积分'})
  await confirm.waitFor()
  assert.match(await panel.innerText(),/#002 活动海报 · 第 1 版 · 底图[\s\S]*1 张 · 单价 10 积分[\s\S]*总上限 10 积分/)
  assert(await confirm.isDisabled())
  await p.screenshot({path:U+'/assistant-quote.png'})
  await click('AI 设计助手')
  await send('确认，直接生成吧')
  assert.match(await p.getByRole('log').innerText(),/对话不能.*确认/)
  await x.step()
  const after=await x.read()
  assert.deepEqual(after.state.items,before.state.items)
  assert.deepEqual(after.paid.history.map(h=>[h.item,h.mode,h.status]),[[second.id,'base','quoted']])
  assert.equal(after.paid.remaining,21)
  assert.equal(x.records.length,0)
  assert.equal(x.checks??0,0)
})

test('另有文案报价待确认时，换底图不沿用原报价',async t=>{
  const {x,page}=await paidBrowser(t)
  const previous=await x.quote('text')
  const p=await page()
  const click=name=>p.getByRole('button',{name,exact:true}).click()
  await click('AI 设计助手')
  await p.getByRole('textbox',{name:'设计要求'}).fill('帮我换一张底图')
  await click('发送要求')
  assert(await p.getByText(/须先处理原清单/).isVisible())
  await click('查看原报价与任务')
  await p.getByText(/第 1 版 · 文案/).waitFor()
  assert(await p.getByRole('button',{name:/确认发送并生成/}).isDisabled())
  await x.step()
  assert.deepEqual((await x.read()).paid.history,[previous])
  assert.equal(x.records.length,0)
  assert.equal(x.checks??0,0)
})
