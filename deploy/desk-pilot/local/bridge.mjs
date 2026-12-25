// 用真实的图像插件注册工具。上游凭据只归现有工作台保管，浏览器不接触调用地址、密钥或原始账单。
import {randomBytes,randomUUID} from 'node:crypto'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {pathToFileURL} from 'node:url'
import {resolve} from 'node:path'
import {paidStep} from '../../../plugins/study-material-design/src/desk-worker.ts'

export const secret=()=>randomBytes(32).toString('hex')
export const listen=async (app,port=0)=>{
  app.listen(port,'127.0.0.1')
  await once(app,'listening')
  return 'http://127.0.0.1:'+app.address().port
}
export async function readBody(req,max){
  const parts=[]
  let size=0
  for await(const chunk of req){
    size+=chunk.length
    if(size>max)throw Error('请求过大')
    parts.push(chunk)
  }
  return Buffer.concat(parts)
}
const generationPaths={
  '/v1/images/generations':'gpt-image-2.6-flare',
  '/v1/images/edits':'gpt-image-2.6-sunburst',
  '/v1/chat/completions':'MiniMax-M3.1-Flash'
}
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/
export async function bridge({plugin,adapter,cap}){
  const {apply}=await import(pathToFileURL(resolve(plugin)))
  const {call}=await import(pathToFileURL(resolve(adapter)))
  const worker=secret(),billing=secret(),key=secret(),sent=new Set()
  const proxy=createServer(async(req,res)=>{
    const deny=()=>res.writeHead(403).end()
    try{
      const path=req.url,bill=path==='/internal/desk-paid'
      const ident=req.headers['idempotency-key']
      if(req.method!=='POST'||(!bill&&!Object.hasOwn(generationPaths,path))||
        req.headers.authorization!=='Bearer '+(bill?billing:key)||req.headers.origin)return deny()
      const contentType=req.headers['content-type']??''
      if(!/^(?:application\/json(?:;\s*charset=utf-8)?|multipart\/form-data; boundary=[a-zA-Z0-9_-]{6,100})$/i.test(contentType))return deny()
      const bytes=await readBody(req,bill?2048:18*1024*1024)
      if(bill){
        const obj=JSON.parse(bytes)
        if(ident||Object.keys(obj).some(k=>!['id','model','sent','prepare'].includes(k))||
          ('id' in obj&&!uuid.test(obj.id))||('prepare'in obj&&!uuid.test(obj.prepare)))return deny()
      }else{
        if(!uuid.test(ident)||sent.has(ident))return deny()
        const multipart=path==='/v1/images/edits'
        const args=multipart?Object.fromEntries(await new Response(bytes,{headers:{'content-type':contentType}}).formData()):JSON.parse(bytes)
        if(args.model!==generationPaths[path]||Number(args.n??1)!==1||(multipart&&!args.image?.size))return deny()
        sent.add(ident)
      }
      const [code,data]=await call({path,ident,contentType,bytes})
      res.writeHead(code,{'content-type':'application/json'}).end(JSON.stringify(data))
    }catch{res.writeHead(502).end()}
  })
  const gateway=await listen(proxy)
  Object.assign(process.env,{YX_DESK_BILLING_TOKEN:billing,YX_DESK_BILLING_URL:gateway,YX_DESK_WORKER_TOKEN:worker,
    YX_DESK_PAID:'on',YX_DESK_ROTATING:'on',YX_DESK_SPEND_LIMIT:String(cap)})
  const tools=new Map(),saved=new Map(),imageGateway=gateway+'/v1'
  const attachments={
    imageLimits:{maxImageBytes:16*1024*1024,mediaTypes:['image/png','image/jpeg']},
    saveImage:async i=>{
      const id=randomUUID()
      saved.set(id,i)
      return {attachmentId:id,name:'art.png',mediaType:i.mediaType}
    },
    readImageRequest:async ref=>saved.get(ref.attachmentId),
    readImage:async ref=>saved.get(ref.attachmentId)
  }
  apply({effect(){},inject(){},on(){},tools:{register(d){tools.set(d.name,d)}},
    credentials:{resolve:async()=>({value:key})},logger:{warn(){},info(){}},attachments},
    {provider:'openai-compat',openaiCompatBaseURL:imageGateway,openaiCompatModel:'gpt-image-2.6-flare',
      openaiCompatEditModel:'gpt-image-2.6-sunburst',openaiCompatModels:['gpt-image-2.6-flare','gpt-image-2.6-sunburst'],saveToWorkspace:true})
  if(!tools.get('generate_image')?.execute||!tools.get('edit_image')?.execute)throw Error('未连接到真实图像插件')
  const host={tools,attachment:async ref=>saved.get(ref.attachmentId).data}
  let timer,busy
  return {
    start:async(api,tenant)=>{
      const env={api,tenant,host,gateway,key,imageGateway,token:worker}
      async function tick(){
        if(busy)return
        busy=paidStep(env,new AbortController().signal)
        try{await busy}
        catch{console.warn('暂时无法检查任务，未再次调用模型')}
        finally{busy=undefined;saved.clear()}
      }
      await tick()
      timer=setInterval(tick,1800)
    },
    close:async()=>{clearInterval(timer);await busy?.catch(()=>{});proxy.closeAllConnections();proxy.close()}
  }
}
