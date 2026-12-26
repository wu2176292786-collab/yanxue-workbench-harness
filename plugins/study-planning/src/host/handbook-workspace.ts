import type { IncomingMessage, ServerResponse } from 'node:http'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile, rename, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { homedir } from 'node:os'

const allowed = ['gpt-image-2.6-flare','gpt-image-2.6-sunburst']
const hash = (v:string)=>createHash('sha256').update(v).digest('hex')
const limit = 34_000_000
const image = /^data:image\/(?:png|jpeg|webp);base64,[a-zA-Z0-9+/]+=*$/
type Options = { base:string; token:()=>string|null; root?:string; fetcher?:typeof fetch }
async function payload(req:IncomingMessage,max:number){
  const chunks:Buffer[]=[]
  let length=0
  for await(const piece of req){
    length+=piece.length
    if(length>max)throw Error('limit')
    chunks.push(piece)
  }
  return JSON.parse(Buffer.concat(chunks).toString())
}
async function read(file:string){
  try{return await readFile(file,'utf8')}catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return '';throw e}
}
async function replace(file:string,body:string){
  const tmp=file+'.'+randomUUID()
  await writeFile(tmp,body,{flag:'wx',mode:0o600})
  await rename(tmp,file)
}
export function bookRoute(opts:Options){
  const root=opts.root??join(homedir(),'.planning-books')
  const writing=new Set<string>()
  let drawing=false
  return async function handle(req:IncomingMessage,res:ServerResponse){
    res.setHeader('Cache-Control','private, no-store')
    res.setHeader('X-Content-Type-Options','nosniff')
    function send(status:number,data:unknown){
      res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'})
      res.end(JSON.stringify(data))
    }
    try{
      const path=new URL(req.url??'/','http://localhost').pathname
      if(req.headers['x-book-workspace']!=='1'||(req.headers['sec-fetch-site']&&req.headers['sec-fetch-site']!=='same-origin'))return send(403,{})
      if(req.method==='GET'&&path==='/book-studio/editor'){
        const bytes=await readFile(new URL('./book.html.gz',import.meta.url))
        res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Encoding':'gzip'})
        res.end(bytes);return
      }
      const m=/^\/book-studio\/([\w.-]{1,160})\/(draft|asset|models|image|result)$/.exec(path)
      if(!m||m[1]==='.'||m[1]==='..')return send(404,{})
      const [,project,op]=m
      const token=opts.token()
      if(!token)return send(403,{error:'项目凭据尚未就绪'})
      const fetcher=opts.fetcher??fetch
      const check=await fetcher(opts.base.replace(/\/$/,'')+'/api/projects/'+encodeURIComponent(project)+'/planning/handbooks/student',
        {headers:{authorization:'Bearer '+token},redirect:'error',signal:AbortSignal.timeout(12000)})
      if(!check.ok)return send(403,{error:'请核对项目权限'})
      const book=await check.json() as {projectId:string;revision:number}
      if(book.projectId!==project)return send(403,{})
      const dir=join(root,hash(project))
      const u=new URL(req.url!,'http://localhost')
      const rev=u.searchParams.get('rev')
      if(!rev||!/^\d{1,12}$/.test(rev))return send(400,{})
      const get=req.method==='GET'
      if(!get&&(req.method!=='POST'||req.headers['content-type']!=='application/json'))return send(405,{})
      if(!get&&book.revision!==Number(rev))return send(409,{error:'策划已更新，请先下载草稿，再打开新版'})
      const file=join(dir,rev+'.json')
      if(op==='draft'&&get){
        const raw=await read(file)
        return send(200,{etag:hash(raw),value:raw?JSON.parse(raw):null})
      }
      if(op==='result'&&get){
        const id=u.searchParams.get('id')||''
        if(!/^[0-9a-f-]{36}$/.test(id))return send(400,{})
        const value=await read(join(dir,id+'.result'))
        return value?send(200,{image:value}):send(404,{error:'暂无可取回的结果，请核对账单'})
      }
      if(op==='asset'&&get){
        const id=u.searchParams.get('id')||''
        if(!/^[0-9a-f]{64}$/.test(id))return send(400,{})
        const value=await read(join(dir,id+'.img'))
        return value?send(200,{image:value}):send(404,{error:'缺少配图，请勿覆盖草稿'})
      }
      if(!get)await mkdir(dir,{recursive:true,mode:0o700})
      if(op==='asset'&&!get){
        const data=await payload(req,limit)
        if(typeof data.image!=='string'||!image.test(data.image))return send(400,{})
        const id=hash(data.image)
        await replace(join(dir,id+'.img'),data.image)
        return send(200,{id})
      }
      if(op==='draft'&&!get){
        const {etag,value}=await payload(req,6_000_000)
        if(!value||!Array.isArray(value.all)||value.all.length!==2||!value.assets||!value.settings)return send(400,{})
        if(writing.has(file))return send(409,{error:'另一端正在保存，请重新打开'})
        writing.add(file)
        try{
          if(hash(await read(file))!==etag)return send(409,{error:'另一端已保存新版。请下载当前草稿后重新打开'})
          for(const [key,id] of Object.entries(value.assets)){
            if(!/^pic\d+$/.test(key)||typeof id!=='string'||!/^[a-f0-9]{64}$/.test(id))return send(400,{})
            await stat(join(dir,id+'.img'))
          }
          const raw=JSON.stringify(value)
          await replace(file,raw)
          return send(200,{etag:hash(raw)})
        }finally{writing.delete(file)}
      }
      const gw=process.env.YX_IMAGE_GATEWAY_BASE_URL?.replace(/\/$/,'')
      const key=process.env.DSH_IMAGE_GEN_OPENAI_COMPAT_KEY
      if(!gw||!key)return send(503,{error:'未接通生图网关'})
      const authorization='Bearer '+key
      if(op==='models'&&get){
        const r=await fetcher(gw+'/models',{headers:{authorization},redirect:'error',signal:AbortSignal.timeout(10000)})
        const v=r.ok?await r.json() as {data:{id:string}[]}:null
        return send(200,{models:allowed.filter(id=>v?.data.some(t=>t.id===id))})
      }
      if(op!=='image'||get)return send(405,{})
      const q=await payload(req,10000)
      if(q.consent!=='user-confirmed-paid-image'||!allowed.includes(q.model)||!['1024x1536','1536x1024'].includes(q.size)
        ||typeof q.prompt!=='string'||!q.prompt.trim()||q.prompt.length>1600||typeof q.id!=='string'||!/^[0-9a-f-]{36}$/.test(q.id))return send(400,{error:'请核对生成参数和授权'})
      if(drawing)return send(409,{error:'还有生图任务正在执行'})
      drawing=true
      try{
        const record=JSON.parse(await read(file)||'{}')
        if(!record.all?.some((pages:{pending?:{id:string}}[])=>pages.some(p=>p.pending?.id===q.id)))return send(409,{error:'请先保存本次任务'})
        await writeFile(join(dir,q.id+'.task'),new Date().toISOString(),{flag:'wx',mode:0o600})
        const r=await fetcher(gw+'/images/generations',{method:'POST',redirect:'error',signal:AbortSignal.timeout(240000),
          headers:{authorization,'content-type':'application/json','idempotency-key':q.id},
          body:JSON.stringify({model:q.model,size:q.size,prompt:q.prompt,n:1,response_format:'b64_json'})})
        if(!r.ok)return send(502,{error:'生图网关返回 '+r.status+'，请核对计费记录'})
        const raw=(await r.json() as {data:{b64_json:string}[]}).data?.[0]?.b64_json
        const mime=raw?.startsWith('iVBOR')?'png':raw?.startsWith('/9j/')?'jpeg':raw?.startsWith('UklGR')?'webp':''
        const data='data:image/'+mime+';base64,'+raw
        if(!mime||data.length>=limit-200||!image.test(data))return send(502,{error:'未收到有效图片'})
        await replace(join(dir,q.id+'.result'),data)
        send(200,{image:data})
      }finally{drawing=false}
    }catch(e){
      if(!res.headersSent)send(503,{error:(e as Error).message==='limit'?'文件过大，请缩小后再试':'请求未完成，请核对网络和任务记录'})
    }
  }
}
