// Run after npm run build in study-material-design. Reuse study-planning's
// browser test dependencies. Set PLAYWRIGHT_EXECUTABLE_PATH for system Chrome.
import {createRequire} from 'node:module'
import {readFileSync, mkdtempSync, rmSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {after} from 'node:test'

const home = mkdtempSync(join(tmpdir(),'desk-browser-'))
after(()=>rmSync(home,{recursive:true,force:true}))
Object.assign(process.env,{DSH_HOME:home, DATABASE_URL:'', YX_TELEMETRY:'off', YX_STUDIO_ARTWORK:'off'})
const require = createRequire(new URL('../../study-planning/package.json',import.meta.url))
const {chromium} = require('playwright')
const {buildSync} = require('esbuild')
const {pilot} = await import('../../../study-mock/server/test/desk-pilot-fixture.mjs')
const bundle = buildSync({
  stdin:{resolveDir:fileURLToPath(new URL('../',import.meta.url)),contents:`
    import {createRoot} from 'react-dom/client'
    import React from 'react'
    const modules={react:React,'react-dom':require('react-dom'),'react/jsx-runtime':require('react/jsx-runtime')}
    window.__ModuleLoader__={load({factory}){
      const m=factory(s=>modules[s])
      const sheet=window.studioSheet
      const studio=sheet ? React.createElement(m.BrowserSheet,{
        snap:{sheet,projectId:sheet.projectId},icons:{},onOpen:()=>{},
      }) : '原工作台'
      createRoot(document.getElementById('root')).render(React.createElement(m.BrowserDesk,{select:()=>{}},studio))
    }}
  `},bundle:true,write:false,define:{'process.env.NODE_ENV':'"production"'}
}).outputFiles[0].text

// Requests never leave the browser. Fastify inject verifies the same signed
// requests the real project desk accepts; only the surrounding host is synthetic.
export async function deskBrowser(t, {
  viewport={width:1440,height:960}, client=new URL('../lib/client.js',import.meta.url),
  fixture, intercept, allTenants=true, studioSheet,
}={}) {
  t.mock.method(globalThis,'fetch',async()=>{throw Error('External HTTP disabled in isolated desk test')})
  const f = fixture ?? await pilot(t,{allTenants})
  const plugin = readFileSync(client,'utf8').replace('exports.apply = apply;', 'exports.BrowserSheet = SheetBlock; exports.BrowserDesk = DeskEntry; exports.apply = apply;')
  const browser = await chromium.launch({executablePath:process.env.PLAYWRIGHT_EXECUTABLE_PATH})
  t.after(()=>browser.close())
  const page = await browser.newPage({viewport,locale:'zh-CN'})
  if (studioSheet) await page.addInitScript(sheet=>{window.studioSheet=sheet},{...studioSheet,projectId:f.projectId})
  page.setDefaultTimeout(5000)
  page.on('pageerror',e=>t.diagnostic(e.message))
  const origin = 'http://localhost:51918'
  await page.route('**/*',async route=>{
    const request=route.request(), url=new URL(request.url()), path=url.pathname
    if (url.origin!==origin) return route.abort()
    if (path==='/') return route.fulfill({contentType:'text/html',body:`<!doctype html><meta charset="utf-8">
      <style>body,html,#root{height:100%;margin:0}body{font:14px/1.5 -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif;color:#1F2733}
      *{box-sizing:border-box}button,input,select,textarea{font:inherit}</style>
      <div id="root"></div><script src="/host.js"></script><script src="/client.js"></script>`})
    if (['/host.js','/client.js'].includes(path))
      return route.fulfill({contentType:'text/javascript',body:path==='/host.js'?bundle:plugin})
    if (path==='/study/api/workspace') return route.fulfill({json:{projectId:f.projectId}})
    if (!path.startsWith('/study/api/')) return route.abort()
    const api=path.slice(6)+url.search
    const data=request.postDataJSON() ?? undefined
    const send=()=>f.signed(api,data)
    if (await intercept?.({route,api,data,send,f})) return
    const res=await send()
    return route.fulfill({status:res.statusCode,headers:res.headers['content-disposition']
      ? {'content-disposition':res.headers['content-disposition']} : {},
      contentType:res.headers['content-type'],body:res.rawPayload})
  })
  return {page,f,go:()=>page.goto(origin),read:async()=> (await f.get()).json(),
    button:name=>page.getByRole('button',{name})}
}
