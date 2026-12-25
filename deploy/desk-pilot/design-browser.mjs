// DESK_TEST_TOOLS 指向装有 playwright、esbuild 的测试工具目录。
// 仅模拟宿主的挂载、跳转和当前项目指针，设计台的读写由临时研学服务处理。
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {createRequire} from 'node:module'
import {resolve} from 'node:path'
import {freshDesk} from '../../study-mock/server/test/desk-fixture.mjs'

const require = createRequire(resolve(process.env.DESK_TEST_TOOLS ?? '.', 'package.json'))
const {chromium} = require('playwright')
const {build} = require('esbuild')
const defaultShell = `import {createRoot} from 'react-dom/client'
import {useState} from 'react'
import {DeskEntry} from './src/client/desk/DeskEntry.tsx'
function Shell() {
  const [panel, select] = useState('study-material-studio')
  if (panel !== 'study-material-studio') return <>
    <p>{panel ?? '研学对话'}</p>
    <button onClick={()=>select('study-material-studio')}>物料设计台</button>
  </>
  return <DeskEntry select={select}><p>图像工作台原入口</p></DeskEntry>
}
createRoot(document.getElementById('root')).render(<Shell/>)`

const buildShell = contents => build({
  stdin: {
    contents, resolveDir: resolve(import.meta.dirname, '../../plugins/study-material-design'), loader: 'tsx'
  },
  platform: 'browser', jsx: 'automatic', define: {__COLLAB_DEMO__: 'false'}, bundle: true, write: false
})

const bundle = await buildShell(defaultShell)

export async function designBrowser(t, {actor = 'A', focused = true, prepare, shell, resultDownloads = false, ...options} = {}) {
  const x = await freshDesk(t, options)
  await prepare?.(x)
  let origin = 'http://127.0.0.1:4081'
  if (resultDownloads) {
    // Chrome 的原生下载不走 page.route，仅向本机开放当前隔离项目的模拟结果。
    const prefix='/study'+x.url+'/results/'
    const server=createServer(async(req,res)=>{
      if(req.method!=='GET' || !req.url.startsWith(prefix) || !/^[a-f0-9-]{36}$/.test(req.url.slice(prefix.length))) {
        return res.writeHead(404).end()
      }
      const file=await x.app.inject({url:req.url.slice('/study'.length),headers:x[actor]})
      res.writeHead(file.statusCode,file.headers).end(file.rawPayload)
    })
    server.listen(0,'127.0.0.1')
    await once(server,'listening')
    t.after(()=>{server.closeAllConnections();server.close()})
    origin='http://127.0.0.1:'+server.address().port
  }
  const client = shell ? await buildShell(await shell(x)) : bundle
  const browser = await chromium.launch({channel: 'chrome', headless: true})
  const errors = []
  t.after(async () => {
    await browser.close()
    assert.deepEqual(errors, [])
  })
  let projectId = focused ? x.projectId : null
  const page = await browser.newPage({viewport: {width: 1440, height: 900}})
  page.setDefaultTimeout(4500)
  page.on('pageerror', e => errors.push(e.message))
  await page.route('**/*', async route => {
    const req = route.request()
    const url = new URL(req.url())
    if (url.origin !== origin) {
      errors.push(url.origin)
      return route.abort()
    }
    if (url.pathname === '/') return route.fulfill({
      contentType: 'text/html;charset=utf-8',
      body: '<!doctype html><html lang="zh-CN"><body style="margin:0"><div id="root" style="height:100vh"></div><script src="/desk.js"></script></body></html>'
    })
    if (url.pathname === '/desk.js') return route.fulfill({contentType: 'text/javascript', body: client.outputFiles[0].text})
    if (!url.pathname.startsWith('/study/api/')) return route.fulfill({status:404})
    const path = url.pathname.slice('/study'.length) + url.search
    if (path === '/api/workspace') return route.fulfill({json:{projectId}})
    if (path === '/api/workspace-focus') {
      projectId = req.postDataJSON().projectId
      return route.fulfill({json:{ok:true}})
    }
    const headers = {...x[actor]}
    if (req.headers()['content-type']) headers['content-type'] = req.headers()['content-type']
    const response = await x.app.inject({method: req.method(), url: path, headers, payload: req.postDataBuffer() ?? undefined})
    return route.fulfill({status:response.statusCode, headers:response.headers, body:response.rawPayload})
  })
  await page.goto(origin)
  return {page, x}
}
