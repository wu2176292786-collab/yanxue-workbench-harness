import { createHash, createHmac } from 'node:crypto';
import type { IllustrationPlan } from './illustration-plan.ts';

const GENERATE = '/v1/handbook-a5/paid-generate';
const RESULT = '/v1/handbook-a5/paid-result';
const STATUS = '/v1/handbook-a5/paid-status';
export const studentA5ImageModel = 'gpt-image-2.6-flare';
const allowed = new Set(['http://gateway-front:4000','http://172.32.40.10:4000']);
const digest = (v: string | Uint8Array) => createHash('sha256').update(v).digest('hex');
const valid = /^[0-9a-f]{64}$/;
const maxPng = 8*1024*1024;
const maxEnvelope = Math.ceil(maxPng/3)*4+64*1024;
const pending = {state:'pending'} as const;
const reasons=['envelope','format','dimensions','staging'] as const;
export type A5Rejection=typeof reasons[number];
export const isA5Rejection=(v:unknown):v is A5Rejection=>reasons.some(r=>r===v);
export type A5Receipt = typeof pending | {state:'ready';png:Buffer;sha256:string} |
  {state:'rejected';reason:A5Rejection};
interface Config { base: string; virtualKey: string; dispatchKey: string }

async function read(response: Response, limit: number) {
  if (!response.body || Number(response.headers.get('content-length')) > limit ||
      response.redirected || !/^application\/json(?:;|$)/i.test(response.headers.get('content-type') ?? '')) {
    await response.body?.cancel();return null;
  }
  const reader=response.body.getReader();
  const chunks:Uint8Array[]=[];
  let size=0;
  for (;;) {
    const {done,value}=await reader.read();
    if(done)break;
    size+=value.length;
    if(size>limit || chunks.length>=16384){
      await reader.cancel();return null;
    }
    chunks.push(value);
  }
  return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks,size)));
}

function signature(secret:string, key:string, attempt:string, stamp:string, body:Buffer) {
  return createHmac('sha256',secret).update(JSON.stringify(['student-a5-dispatch-v1',GENERATE,
    digest(key),attempt,stamp,digest(body)])).digest('hex');
}

/** Internal backend client. It is not a browser endpoint or an Agent tool.
 * After any ambiguous result, the caller must use lookup of the same stable key.
 * No automatic retry or alternate provider is allowed here. */
export function createStudentA5PaidGateway(config: Config, io:typeof fetch=fetch, now=Date.now) {
  const base=config.base.replace(/\/v1\/?$/,'').replace(/\/$/,'');
  if (!allowed.has(base) || !/^sk-[A-Za-z0-9_-]{16,512}$/.test(config.virtualKey) ||
      config.virtualKey==='sk-yx-prewarm-unassigned' || !/^[a-f0-9]{64,128}$/.test(config.dispatchKey)) return null;
  const headers={authorization:'Bearer '+config.virtualKey};
  const fetchIt=(path:string, args:RequestInit={})=>io(base+path,{
    ...args, redirect:'error',cache:'no-store',signal:AbortSignal.timeout(args.method==='POST'?300_000:15_000),
    headers:{...headers,...args.headers},
  });
  async function result(response:Response):Promise<A5Receipt> {
    if(response.status!==200 || response.headers.get('x-yx-a5-metered')!=='1'){
      // A bare 502 or 202 means the original outcome is still unknown. Only
      // an explicit pre-settlement refusal from the internal gateway counts.
      const reason=response.headers.get('x-yx-a5-rejected');
      await response.body?.cancel();
      if (!response.redirected && response.status===502 && response.headers.get('x-yx-a5-metered')==='0'
          && isA5Rejection(reason)) return {state:'rejected',reason};
      return pending;
    }
    const data=await read(response,maxEnvelope);
    if(data?.error!=null || !Array.isArray(data?.data) || data.data.length!==1)return pending;
    const b64=data.data[0]?.b64_json;
    if(typeof b64!=='string' || b64.length>Math.ceil(maxPng/3)*4 || b64.length%4!==0)return pending;
    const png=Buffer.from(b64,'base64');
    if(png.length<57 || png.length>maxPng || png.toString('base64')!==b64 ||
       png.toString('hex',0,16)!=='89504e470d0a1a0a0000000d49484452' ||
       png.toString('hex',png.length-12)!=='0000000049454e44ae426082')return pending;
    return {state:'ready',png,sha256:digest(png)};
  }
  return {
    async available():Promise<boolean> {
      try {
        const r=await fetchIt(STATUS);
        if(r.status!==200){await r.body?.cancel();return false;}
        const v=await read(r,8192);
        return v?.mode==='student-a5-existing-credits-v1' && v.model===studentA5ImageModel;
      } catch{return false;}
    },
    async submit(attempt:string, plan:Pick<IllustrationPlan,'aspect'|'prompt'>):Promise<A5Receipt> {
      if(!valid.test(attempt) || !['2:3','3:2'].includes(plan.aspect) || !plan.prompt.trim() || plan.prompt.length>1600)
        throw new Error('invalid A5 image intent');
      const size=plan.aspect==='2:3'?'1024x1536':'1536x1024';
      const body=Buffer.from(JSON.stringify({model:studentA5ImageModel,n:1,
        size,prompt:plan.prompt,response_format:'b64_json'}));
      const stamp=String(Math.floor(now()/1000));
      try {
        return await result(await fetchIt(GENERATE,{method:'POST',body:new Uint8Array(body),headers:{
          'content-type':'application/json','idempotency-key':attempt,'x-yx-a5-time':stamp,
          'x-yx-a5-dispatch':signature(config.dispatchKey,config.virtualKey,attempt,stamp,body),
        }}));
      } catch{return pending;}
    },
    async lookup(attempt:string):Promise<A5Receipt> {
      if(!valid.test(attempt))throw new Error('invalid A5 image intent');
      try {return await result(await fetchIt(RESULT+'?key='+attempt));}catch{return pending;}
    },
  };
}
