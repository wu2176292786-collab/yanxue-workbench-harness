import {mkdirSync,readFileSync,writeFileSync,existsSync,chmodSync,rmSync} from 'node:fs'
import {createServer} from 'node:http'
import {createRequire} from 'node:module'
import {resolve,join,isAbsolute} from 'node:path'
import {spawn} from 'node:child_process'
import {bridge,secret,readBody,listen} from './bridge.mjs'
import {signTenantToken} from '../../../services/spawner/src/tenant-token.ts'
import {signBrowser,proofPath} from '../../../services/spawner/src/proxy/browser-proof.ts'

const env=process.env
const root=env.DESK_TRIAL_HOME
if(!root||!isAbsolute(root)||!env.DESK_PLUGIN_LIB||!env.DESK_REMOTE_ADAPTER||!env.PRESS_PYTHON)
  throw Error('请从本地试用启动器打开')
process.umask(0o077)
mkdirSync(root,{recursive:true,mode:0o700})
const tenant='t_aaaaaaaaaaaaaaaa',instance='inst_1111111111111111',key=secret(),tokenSecret=secret()
const data=join(root,'data')
mkdirSync(data,{recursive:true})
Object.assign(env,{
  NODE_ENV:'development',YX_DESK_LOCAL_SIGNED:'on', YX_LOCAL_TRUST_BROWSER:'0', YX_DATA_DIR:data,
  TENANT_AUTH_MODE:'required',TENANT_TOKEN_SECRET:tokenSecret,YX_BROWSER_PROOF_KEY:key,
  YX_DESK_PILOT_TENANT:tenant,YX_DESK_PILOT_INSTANCE:instance,YX_DESK_DB:join(data,'design.sqlite'),
  YX_PRESS_DIR:join(root,'private-press'),YX_DESK_PRESS:'on',YX_STUDIO_ARTWORK:'on',YX_DESK_PRESS_LONG:'on'
})
const port=Number(env.DESK_TRIAL_PORT||47583)
if(!Number.isInteger(port)||port<1024||port>65535)throw Error('试用地址不可用')
const browserKey=secret(),entry=secret(),cookie='desk_trial_'+port+'='+browserKey
const origin='http://127.0.0.1:'+port
const marker=join(root,'open.url')
const require=createRequire(resolve(env.DESK_TEST_TOOLS,'package.json'))
const build=()=>require('esbuild').build({stdin:{contents:readFileSync(join(import.meta.dirname,'shell.tsx'),'utf8'),
  resolveDir:resolve(import.meta.dirname,'../../../plugins/study-material-design'),loader:'tsx'},platform:'browser',jsx:'automatic',
  define:{__COLLAB_DEMO__:'false','process.env.NODE_ENV':'"production"'},minify:true,bundle:true,write:false})
let bundle=await build()
let ready=false
const index='<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>物料设计台 · 本地试用</title><style>html,body,#root{height:100%;margin:0;overflow:hidden}body{font:14px/1.5 -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif}</style></head><body><div id="root"></div><script src="/desk.js"></script></body></html>'
const front=createServer(async(req,res)=>{
  res.setHeader('cache-control','no-store')
  res.setHeader('x-content-type-options','nosniff')
  res.setHeader('referrer-policy','no-referrer')
  res.setHeader('content-security-policy',"default-src 'self'; frame-ancestors 'none'; img-src 'self' data: blob:; script-src 'self'; style-src 'self' 'unsafe-inline'; base-uri 'none'; form-action 'none'; object-src 'none'")
  const deny=(status=403)=>res.writeHead(status).end()
  try{
    if(!ready||req.headers.host!==origin.slice(7)||!['GET','POST'].includes(req.method))return deny()
    if(req.url==='/launch/'+entry&&req.method==='GET'){
      res.writeHead(303,{'set-cookie':cookie+'; Path=/; HttpOnly; SameSite=Strict',location:'/'})
      return res.end()
    }
    if(!req.headers.cookie?.split('; ').includes(cookie)||
      (req.method==='POST'&&req.headers.origin!==origin)||
      (req.headers['sec-fetch-site']&&!['same-origin','none'].includes(req.headers['sec-fetch-site'])))return deny()
    const url=new URL(req.url,origin)
    if(url.origin!==origin)return deny()
    if(url.pathname==='/')return res.writeHead(200,{'content-type':'text/html;charset=utf-8'}).end(index)
    if(url.pathname==='/desk.js')return res.writeHead(200,{'content-type':'text/javascript;charset=utf-8'}).end(bundle.outputFiles[0].contents)
    if(url.pathname==='/favicon.ico')return deny(204)
    if(!url.pathname.startsWith('/study/api/'))return deny(404)
    const path=url.pathname.slice(6)+url.search
    const input=req.method==='POST'?await readBody(req,34*1024*1024):undefined
    const json=v=>res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify(v))
    if(path==='/api/workspace'&&!input)return json({projectId:active})
    if(path==='/api/workspace-focus'&&input){
      const id=JSON.parse(input).projectId
      if(!known.has(id))return deny()
      active=id;writeFileSync(join(data,'active'),id)
      return json({ok:true})
    }
    const file=path==='/api/assets/upload'&&input
    const project=[...known].find(id=>url.pathname.slice(6).split('/')[3]===id)
    const route=project&&'/api/projects/'+project+'/studio/desk'
    if(!file&&!(route&&(path===route||path.startsWith(route+'/')))&&
      !(!input&&['/api/studio/desk','/api/studio/desk/projects'].includes(path)))return deny(404)
    const r=await inject(path,input,req.headers['content-type']||'')
    const headers={}
    for(const k of ['content-type','content-disposition','content-length','content-encoding'])
      if(r.headers[k]!==undefined)headers[k]=r.headers[k]
    if(r.statusCode>=400)console.warn('本地请求未完成',req.method,url.pathname.split('/').at(-1),r.statusCode,r.headers['content-type']?.startsWith('application/json')?r.json().error:'')
    res.writeHead(r.statusCode,headers).end(r.rawPayload)
  }catch{if(!res.headersSent)deny(400);else res.end()}
})
await listen(front,port)
const model=await bridge({plugin:env.DESK_PLUGIN_LIB,adapter:env.DESK_REMOTE_ADAPTER,cap:500})
const {buildApp}=await import('../../../study-mock/server/src/app.ts')
const {JsonlProjectStore}=await import('../../../study-mock/server/src/projects/store.ts')
const {JsonlWorkspaceStore}=await import('../../../study-mock/server/src/workspaces/store.ts')
const {JsonlAssetStore}=await import('../../../study-mock/server/src/assets/store.ts')
const {JsonlPlanningStore}=await import('../../../study-mock/server/src/planning/store.ts')
const {MemoryAuthStore}=await import('../../../study-mock/server/src/auth/store.ts')
const {LocalStorageDriver}=await import('../../../study-mock/server/src/storage/index.ts')
const {LogSmsSender}=await import('../../../study-mock/server/src/auth/sms.ts')
const config={tenantTokenSecret:tokenSecret,tenantTokenTtlSeconds:3600,tenantTokenIssuer:'yanxue-spawner',tenantTokenAudience:'yanxue-study-backend'}
const identity=()=>signTenantToken({tenantId:tenant,instanceId:instance,config}).token
const app=buildApp({projectStore:new JsonlProjectStore(join(data,'projects.jsonl')),workspaceStore:new JsonlWorkspaceStore(join(data,'workspaces.jsonl')),
  assetStore:new JsonlAssetStore(join(data,'assets.jsonl')),planningStore:new JsonlPlanningStore(join(data,'plans.jsonl')),learningLlm:null,learningWorker:false,
  storage:new LocalStorageDriver(),authStore:new MemoryAuthStore(),smsSender:new LogSmsSender(),drivers:{storage:'local',authStore:'memory'}})
const api=await app.listen({host:'127.0.0.1',port:0})
function inject(path,input,type=''){
  const method=input?'POST':'GET'
  const headers={authorization:'Bearer '+identity()}
  const scope=proofPath('/study'+path)
  if(input)headers['content-type']=type
  if(scope)headers['x-yx-browser-proof']=signBrowser(key,tenant,instance,method,scope,type,input??Buffer.alloc(0))
  return app.inject({method,url:path,headers,payload:input})
}
async function send(path,body){
  const r=await inject(path,body?Buffer.from(JSON.stringify(body)):undefined,body?'application/json':'')
  if(r.statusCode>=400)throw Error('试用项目初始化未完成 '+r.statusCode+' '+r.json().error)
  return r.json()
}
const projects=await send('/api/studio/desk/projects')
const known=new Set(projects.projects.map(p=>p.projectId))
let active=existsSync(join(data,'active'))?readFileSync(join(data,'active'),'utf8'):''
if(!known.size){
  for(const [name,school,activityDate,location] of [
    ['沿着海河读天津','海河实验学校','2027-04-16','天津'],
    ['潮间带自然观察营','蓝屿小学','2027-05-18','北戴河'],
    ['我的自由创作','示例学校','2027-06-01','天津']
  ]){
    const {project:{projectId}}=await send('/api/projects',{name,school,activityDate,location,headcount:80})
    known.add(projectId)
    if(active)continue
    active=projectId;writeFileSync(join(data,'active'),active)
    const path='/api/projects/'+projectId+'/studio/desk'
    const first=await send(path)
    const created=await send(path,{revision:first.revision,command:'createItem',payload:{materialId:'poster',sizeIndex:0}})
    const design={title:name,subtitle:'城市人文研学',body:'在桥梁与街巷中，读懂一座城',activity:school,date:activityDate,background:null}
    await send(path,{revision:created.revision,command:'saveDraft',payload:{itemId:created.state.items[0].id,version:0,design}})
  }
}
if(!known.has(active))active=[...known][0]
await model.start(api,identity)
const worker=spawn(env.PRESS_PYTHON,[resolve(import.meta.dirname,'../../../study-mock/server/artwork/press/worker.py')],
  {env:{PATH:env.PATH,YX_PRESS_DIR:env.YX_PRESS_DIR,PYTHONDONTWRITEBYTECODE:'1'},stdio:['ignore','ignore','inherit']})
worker.on('error',()=>console.warn('本地印刷服务不可用'))
ready=true
writeFileSync(marker,origin+'/launch/'+entry,{mode:0o600})
chmodSync(marker,0o600)
console.log('物料设计台已就绪。请保留这个窗口，按 Ctrl+C 停止。')
let closing=false
async function stop(){
  if(closing)return
  closing=true;ready=false
  rmSync(marker,{force:true})
  front.closeAllConnections();front.close()
  await model.close()
  worker.kill('SIGTERM')
  await app.close()
}
process.on('SIGINT',stop);process.on('SIGTERM',stop)
process.on('SIGHUP',()=>build().then(next=>{bundle=next;console.log('界面已更新')}).catch(()=>console.error('界面更新失败')))
