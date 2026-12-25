import type {Context} from '@deepseek-ai/cordis'
import {validateJsonSchemaValue} from '@deepseek-ai/dsh-tools'
import {AsyncLocalStorage} from 'node:async_hooks'
import {channel} from 'node:diagnostics_channel'
import {mkdtemp,realpath,rm,writeFile} from 'node:fs/promises'
import {resolve,join,sep} from 'node:path'
import {tmpdir} from 'node:os'
import {readGeneratedFile,resolveExistingFile} from './asset-file.ts'

export type ImageHost={tools:Pick<Context['tools'],'get'>;attachment?(ref:unknown,signal:AbortSignal):Promise<Uint8Array>}
export type ImageTask={id:string;mode:'base'|'edit';model:string;prompt:string;size:string;reference?:string}
type RequestInfo={method:string;origin:string|URL;path:string;headers:string|string[];addHeader(name:string,value:string):void}
const active=new AsyncLocalStorage<symbol>()

// dsh-image-gen 0.12.5 does not expose custom headers. Scope the receipt identifier
// to its one approved POST, never the user's other image tools or attachment GETs.
// The gateway rejects an already consumed identifier. Stop before a compatibility
// retry if the upstream declines the requested response format.
async function singleDispatch<T>(id:string,url:URL,signal:AbortSignal,send:(signal:AbortSignal)=>Promise<T>){
  const marker=Symbol()
  const stop=new AbortController()
  const start=channel('undici:request:create'),finish=channel('undici:request:headers')
  let sent:RequestInfo|undefined
  const create=(value:unknown)=>{
    if(active.getStore()!==marker)return
    try{
      const {request:r}=value as {request:RequestInfo}
      if(r.method!=='POST')return
      if(sent||String(r.origin)!==url.origin||r.path!==url.pathname||
        typeof r.addHeader!=='function'||/(?:^|\r\n)idempotency-key:/i.test(String(r.headers))){
        stop.abort();return
      }
      r.addHeader('idempotency-key',id)
      sent=r
    }catch{stop.abort()}
  }
  const headers=(value:unknown)=>{
    const event=value as {request?:RequestInfo;response?:{statusCode?:number}}
    if(sent&&event?.request===sent&&[400,422].includes(event.response?.statusCode??0))stop.abort()
  }
  start.subscribe(create)
  finish.subscribe(headers)
  try{
    const result=await active.run(marker,()=>send(AbortSignal.any([signal,stop.signal])))
    if(!sent||stop.signal.aborted)throw Error('生图回执待核对')
    return result
  }finally{start.unsubscribe(create);finish.unsubscribe(headers)}
}

export async function imageByStudio(host:ImageHost,task:ImageTask,base:string,signal:AbortSignal){
  const {id,model,prompt,size,mode,reference}=task
  const tool=host.tools.get(mode==='edit'?'edit_image':'generate_image')
  if(!tool?.execute)throw Error('尚未连接图像工作台')
  const url=new URL(mode==='edit'?'images/edits':'images/generations',base.replace(/\/?$/,'/'))
  const folder=await realpath(await mkdtemp(join(tmpdir(),'yx-desk-')))
  try{
    const args:Record<string,string>={model,prompt,size}
    if(mode==='edit'){
      const data=Buffer.from(reference??'','base64')
      if(data.length>15*1024*1024||!data.length)throw Error('原图不可用')
      args.source_path=join(folder,'background.png')
      await writeFile(args.source_path,data,{flag:'wx',mode:0o600})
    }
    if(tool.parameters&&validateJsonSchemaValue(tool.parameters as never,args,'').length)
      throw Error('图像工具与本次报价不匹配')
    signal.throwIfAborted()
    const image=await singleDispatch(id,url,signal,async requestSignal=>{
      const exec={signal:requestSignal,agent:{session:{header:{cwd:folder}}}}
      return await tool.execute!(args,exec as never) as {model?:string;savedTo?:string;attachment?:unknown}
    })
    if(!image||image.model!==model)throw Error('返回模型不匹配')
    let data:Uint8Array
    if(image.savedTo){
      const path=resolve(folder,image.savedTo)
      if(!path.startsWith(folder+sep))throw Error('文件不在当前任务内')
      const file=await realpath(resolveExistingFile(path)??path)
      if(!file.startsWith(folder+sep)||file===args.source_path)throw Error('结果路径无效')
      const raw=readGeneratedFile(file)
      if(!['image/png','image/jpeg'].includes(raw.contentType))throw Error('结果格式不匹配')
      data=raw.data
    }else if(image.attachment&&host.attachment)data=await host.attachment(image.attachment,signal)
    else throw Error('没有取得生图结果')
    if(!data.length||data.length>17*1024*1024)throw Error('文件大小超出范围')
    return Buffer.from(data).toString('base64')
  }finally{await rm(folder,{recursive:true,force:true})}
}
