import {createServer} from 'node:http'
import {once} from 'node:events'
import {resolve} from 'node:path'
import {createRequire} from 'node:module'
import {setup} from '../../study-mock/server/test/desk-paid-fixture.mjs'
const require=createRequire(resolve(process.env.DESK_TEST_TOOLS??'.','package.json'))
const {build}=require('esbuild')
const I=resolve(import.meta.dirname,'../../plugins/study-material-design')
const bundled=await build({stdin:{contents:`import {createRoot} from 'react-dom/client';
import {DeskEntry} from './src/client/desk/DeskEntry.tsx';
createRoot(document.querySelector('#root')).render(<DeskEntry select={()=>{}}><div>原工作台</div></DeskEntry>)`,
  resolveDir:I,loader:'tsx'},platform:'browser',jsx:'automatic',define:{__COLLAB_DEMO__:'false'},bundle:true,write:false})
export async function paidHost(t) {
  const x=await setup(t)
  const errors=[],commands=[]
  const proxy=createServer(async(req,res)=>{
    const url=new URL(req.url,origin);
    if(url.pathname==='/'){res.setHeader('content-type','text/html;charset=utf-8');return res.end('<!doctype html><body style="margin:0;height:100vh;font:14px system-ui"><div style="padding:9px 14px;background:#fdf0d9;color:#744a12">物料设计台 0.4.16　·　隔离演练　·　以下为模拟模型和账单，未产生真实费用</div><div id="root" style="height:calc(100vh - 40px);"></div><script src="/desk.js"></script>')}
    if(url.pathname==='/desk.js'){
      res.setHeader('content-type','text/javascript;charset=utf-8')
      return res.end(bundled.outputFiles[0].text)
    }
    if(!url.pathname.startsWith('/study/api/')){res.statusCode=404;return res.end()}
    const path=url.pathname.slice(6)+url.search
    res.setHeader('content-type','application/json')
    if(path==='/api/workspace')return res.end(JSON.stringify({projectId:x.projectId}))
    if(path==='/api/workspace-focus')return res.end('{"ok":true}')
    const parts=[];for await(const part of req)parts.push(part)
    const file=path==='/api/assets/upload'
    const body=parts.length&&!file?JSON.parse(Buffer.concat(parts).toString()):undefined
    if(body?.command)commands.push(body.command)
    const q=file?await x.app.inject({url:path,method:req.method,headers:{...x.A,'content-type':req.headers['content-type']},payload:Buffer.concat(parts)})
      :path.startsWith(x.url)?await x.signed(path,body):await x.app.inject({url:path,headers:x.A})
    if(q.statusCode>399)errors.push([path,q.statusCode])
    res.writeHead(q.statusCode,{'content-type':q.headers['content-type'],'cache-control':'no-store'})
    res.end(q.rawPayload)
  })
  proxy.listen(0,'127.0.0.1');await once(proxy,'listening')
  const origin='http://127.0.0.1:'+proxy.address().port
  t.after(()=>{proxy.closeAllConnections();proxy.close()})
  return {x,origin,errors,commands}
}
