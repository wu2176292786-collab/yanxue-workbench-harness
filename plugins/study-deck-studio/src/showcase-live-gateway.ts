import { createHash } from 'node:crypto'
import type { SubmitResult } from './showcase-jobs.ts'

const model='gpt-image-2.6-sunburst'
const maxEncoded=Math.ceil(8*1024*1024/3)*4
const maxEnvelope=maxEncoded+64*1024
const hash=(value:string)=>createHash('sha256').update(value).digest('hex')

/** This uses exactly the same attributed key and per-image credit stream as the
 * image workbench. No direct vendor, extra charge, background retries, or URL fetch. */
export function createLiveImageGateway(env: NodeJS.ProcessEnv, fetcher:typeof fetch=fetch) {
  const base=env.YX_IMAGE_GATEWAY_BASE_URL?.trim().replace(/\/$/,'')
  const key=env.YX_GATEWAY_VIRTUAL_KEY?.trim()
  const tenant=env.YX_TENANT_ID?.trim(), instance=env.YX_INSTANCE_ID?.trim()
  if (!tenant || !instance || !/^[a-z0-9_-]{3,128}$/i.test(tenant) || !/^[a-z0-9_-]{3,128}$/i.test(instance) ||
      tenant==='__prewarm__' || !key || !/^sk-[A-Za-z0-9_-]{16,512}$/.test(key) || key==='sk-yx-prewarm-unassigned' ||
      key!==env.DSH_IMAGE_GEN_OPENAI_COMPAT_KEY?.trim() ||
      !['http://172.32.40.10:4000/v1','http://gateway-front:4000/v1'].includes(base??'')) return null
  const idemFor=(attempt:string)=>hash(JSON.stringify(['yx-ppt-page-v1',tenant,instance,attempt]))
  const pending={kind:'pending'} as const
  async function parse(response:Response,receipt?:string):Promise<SubmitResult> {
    // A generic conflict, timeout, missing record or malformed PNG never proves zero spend.
    if (receipt && response.status===409 && !response.redirected &&
        response.headers.get('x-yx-ppt-uncharged')==='1' && response.headers.get('x-yx-ppt-key')===receipt) {
      await response.body?.cancel()
      return {kind:'not-started',reason:'本次没有扣积分，可以重试。'}
    }
    if (response.status!==200 || response.headers.get('x-yx-ppt-metered')!=='1' || response.redirected || !response.body ||
        Number(response.headers.get('content-length'))>maxEnvelope ||
        !/^application\/json(?:;|$)/i.test(response.headers.get('content-type')??'')) {
      await response.body?.cancel(); return pending
    }
    const chunks:Uint8Array[]=[];let size=0
    const reader=response.body.getReader()
    for (;;) {
      const {done,value}=await reader.read()
      if(done) break
      size+=value.length
      if(size>maxEnvelope||chunks.length>=16384){await reader.cancel();return pending}
      chunks.push(value)
    }
    const body=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks,size)))
    if(body?.error!=null||!Array.isArray(body?.data)||body.data.length!==1)return pending
    const b64=body.data[0]?.b64_json
    if(typeof b64!=='string'||!b64||b64.length>maxEncoded||b64.length%4!==0)return pending
    const png=Buffer.from(b64,'base64')
    if(png.length<57||png.length>8*1024*1024||png.toString('base64')!==b64||
       png.toString('hex',0,16)!=='89504e470d0a1a0a0000000d49484452'||
       png.toString('hex',png.length-12)!=='0000000049454e44ae426082')return pending
    return {kind:'complete',png}
  }
  async function status(receipts=false) {
    try {
      const response=await fetcher(base+'/showcase/paid-status',{headers:{authorization:'Bearer '+key,
        ...(receipts?{'x-yx-ppt-receipt':'v1'}:{})},
        redirect:'error',signal:AbortSignal.timeout(2500)})
      const info=response.status===200 && !response.redirected ? await response.json() : null
      return info?.mode==='ppt-existing-credits-v1'?info:null
    } catch {return null}
  }
  return {
    model,
    receiptKey:idemFor,
    async available() {return !!await status()},
    async paidResult() {return (await status(true))?.paidResult===true},
    async lookup({key:attempt,receiptKey}:{key:string;receiptKey?:string}):Promise<SubmitResult> {
      // A replacement instance has a new instance id. Never derive a new key for a saved receipt.
      const idem=receiptKey??idemFor(attempt)
      if(!/^[a-f0-9]{64}$/.test(idem))return pending
      try {
        const response=await fetcher(base+'/showcase/paid-result?key='+idem,{
          method:'GET',redirect:'error',signal:AbortSignal.timeout(15_000),
          headers:{authorization:'Bearer '+key,'x-yx-ppt-receipt':'v1'},
        })
        return await parse(response,idem)
      } catch {return pending}
    },
    async submit({key:attempt,input,style,receiptKey}:{key:string;input:Uint8Array;style:string;receiptKey?:string}):Promise<SubmitResult> {
      const idem=idemFor(attempt)
      if(receiptKey!==undefined && receiptKey!==idem)return pending
      const form=new FormData()
      form.set('model',model)
      form.set('image',new Blob([new Uint8Array(input)],{type:'image/png'}),'slide.png')
      form.set('prompt',style)
      form.set('size','1536x864')
      form.set('quality','high')
      form.set('response_format','b64_json')
      try {
        const response=await fetcher(base+'/images/edits',{method:'POST',redirect:'error',body:form,
          headers:{authorization:'Bearer '+key,'x-yx-ppt-page':'v1',...(receiptKey?{'x-yx-ppt-receipt':'v1'}:{}),
            'idempotency-key':idem,'x-request-id':'req_'+idem.slice(0,26)},
          signal:AbortSignal.timeout(300_000)})
        return await parse(response,receiptKey)
      } catch {return pending}
    },
  }
}
