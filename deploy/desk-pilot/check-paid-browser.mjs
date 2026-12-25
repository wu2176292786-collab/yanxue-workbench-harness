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
test('隔离浏览器点击真实设计台组件',async t=>{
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
    const panel=p.locator('.md-quote').filter({hasText:'AI 生成与费用'}).first()
    await panel.locator('select').nth(0).selectOption(x.item)
    await panel.locator('select').nth(1).selectOption(mode)
    await panel.locator('input').fill(mode==='edit'?'保留构图，将绿色改成青蓝色':'天津海河，帆船与桥梁，五年级城市观察')
    const start=Date.now()
    await click('查看报价 · 免费')
    const confirm='确认发送并生成 · 最多 '+amt+' 积分'
    await p.getByText(confirm,{exact:true}).waitFor()
    const quoteMs=Date.now()-start
    assert.equal(x.records.length,records.length)
    await p.screenshot({path:U+'/'+mode+'-报价.png'})
    assert(await p.getByText(confirm,{exact:true}).isDisabled())
    await panel.getByRole('checkbox').check()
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
  assert.deepEqual(errors,[])
  fs.writeFileSync(U+'/浏览器实测.json',JSON.stringify(records,null,2))
})
