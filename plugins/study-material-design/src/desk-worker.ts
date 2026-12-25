import type {Context} from '@deepseek-ai/cordis'
import {resolveTenantToken} from './tenant-headers.ts'

interface Ticket {id:string;mode:'base'|'edit'|'text';model:string;prompt:string;size:string;reference?:string}
interface Env {api:string;token:string;gateway:string;imageGateway:string;key:string;tenant:()=>string|null}
const models={base:'gpt-image-2.6-flare',edit:'gpt-image-2.6-sunburst',text:'MiniMax-M3.1-Flash'}

async function post(env:Env,path:string,payload:object,signal:AbortSignal) {
  const tenant=env.tenant()
  if (!tenant) throw Error('实例身份不可用')
  const res=await fetch(new URL('/api/studio/desk-worker/'+path,env.api),{
    method:'POST',redirect:'error',signal:AbortSignal.any([signal,AbortSignal.timeout(30000)]),
    headers:{authorization:'Bearer '+tenant,'x-desk-worker':env.token,'content-type':'application/json'},
    body:JSON.stringify(payload)
  })
  if (!res.ok) throw Error('任务状态待核对')
  return res.json()
}

// 每次只消费后端原子认领的一项。网关账号只在原实例使用，回写不含账号凭据或客户端自报费用。
export async function paidStep(env:Env,signal:AbortSignal) {
  const job=await post(env,'claim',{},signal) as Ticket
  if (!job.id) return
  const {id,mode,model,prompt,size,reference}=job
  let result:{data?:string;rejection?:string}={}
  try {
    if(!/^[\da-f-]{36}$/.test(id)||!Object.hasOwn(models,mode)||model!==models[mode]||
       typeof prompt!=='string'||!prompt||prompt.length>600||!!reference!==(mode==='edit')||
       (mode!=='text'&&!['1536x1024','1024x1536'].includes(size)))throw Error('任务不匹配')
    const headers:Record<string,string>={authorization:'Bearer '+env.key,'idempotency-key':id}
    if(mode==='text')headers['x-yx-desk']='v1'
    let body:FormData|string
    if(mode==='edit'){
      body=new FormData()
      const data=Buffer.from(reference!,'base64')
      if(data.length>15*1024*1024||!data.length)throw Error('原图不可用')
      body.set('image',new Blob([new Uint8Array(data)],{type:'image/png'}),'background.png')
      for(const [k,v] of Object.entries({model,prompt,size,response_format:'b64_json'}))body.set(k,v)
    }else{
      headers['content-type']='application/json'
      body=JSON.stringify(mode==='text'?{model,messages:[{role:'user',content:prompt}],max_tokens:768,temperature:0.2,stream:false}:
        {model,prompt,size,n:1,response_format:'b64_json'})
    }
    const endpoint=mode==='text'?'chat/completions':mode==='edit'?'images/edits':'images/generations'
    const url=mode==='text'?new URL('/v1/'+endpoint,env.gateway):
      new URL(endpoint,env.imageGateway.replace(/\/?$/,'/'))
    const res=await fetch(url,{method:'POST',headers,body,
      signal:AbortSignal.any([signal,AbortSignal.timeout(300000)]),redirect:'error'})
    if(!res.ok){
      // Only explicit, pre-dispatch quota/permission denials can settle without a receipt.
      if([402,403,422,429].includes(res.status)){
        const body=await res.json() as {error?:{code?:string;message?:string}}
        const code=body.error?.code||body.error?.message?.match(/^\[YX:([a-z_]+)\]/)?.[1]
        if(code&&['budget_exhausted','credits_insufficient','global_budget_exhausted',
          'image_quota_exhausted','model_not_allowed'].includes(code))result={rejection:code}
      }
      throw Error('未收到有效结果')
    }
    const data=await res.json() as {id?:string;choices?:{message?:{content?:string}}[];data?:{b64_json?:string}[]}
    if(mode==='text'){
      const text=data.choices?.[0]?.message?.content
      if(typeof text==='string'&&text.trim()&&text.length<=4096)result={data:text}
    }else if(data.data?.length===1){
      const png=data.data[0]?.b64_json
      if(typeof png==='string'&&png.length<=23*1024*1024)result={data:png}
    }
  }catch{/* 无回执不能视为免扣。只回传未知，不再请求模型。 */}
  await post(env,'result',{id,...result},signal)
}

export function installPaidDesk(ctx:Context,api:string) {
  const {YX_DESK_WORKER_TOKEN:token,YX_GATEWAY_BASE_URL:gateway,YX_IMAGE_GATEWAY_BASE_URL:imageGateway,YX_GATEWAY_VIRTUAL_KEY:key}=process.env
  if (!token||!/^[a-f0-9]{64}$/.test(token)||!gateway||!imageGateway||!key||process.env.NODE_ENV!=='production')return
  ctx.effect(()=>{
    const stop=new AbortController()
    let busy=false
    async function tick(){
      if(busy||stop.signal.aborted)return
      busy=true
      try{await paidStep({api,token:token!,gateway:gateway!,imageGateway:imageGateway!,key:key!,tenant:resolveTenantToken},stop.signal)}
      catch {if(!stop.signal.aborted)ctx.logger.warn('设计台暂时无法核实任务状态，未重新派单')}
      finally{busy=false}
    }
    const timer=setInterval(tick,5000)
    void tick()
    return ()=>{clearInterval(timer);stop.abort()}
  })
}
