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
  return {
    model,
    async available() {
      try {
        const response=await fetcher(base+'/showcase/paid-status',{headers:{authorization:'Bearer '+key},
          redirect:'error',signal:AbortSignal.timeout(2500)})
        const status=response.ok ? await response.json() : null
        return status?.mode==='ppt-existing-credits-v1'
      } catch {return false}
    },
    async submit({key:attempt,input,style}:{key:string;input:Uint8Array;style:string}):Promise<SubmitResult> {
      const pending={kind:'pending'} as const
      const idem=hash(JSON.stringify(['yx-ppt-page-v1',tenant,instance,attempt]))
      const form=new FormData()
      form.set('model',model)
      form.set('image',new Blob([new Uint8Array(input)],{type:'image/png'}),'slide.png')
      form.set('prompt',style)
      form.set('size','1536x864')
      form.set('quality','high')
      form.set('response_format','b64_json')
      try {
        const response=await fetcher(base+'/images/edits',{method:'POST',redirect:'error',body:form,
          headers:{authorization:'Bearer '+key,'x-yx-ppt-page':'v1','idempotency-key':idem,'x-request-id':'req_'+idem.slice(0,26)},
          signal:AbortSignal.timeout(300_000)})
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
      } catch {return pending}
    },
  }
}
