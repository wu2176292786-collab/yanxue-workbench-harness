import {mkdir,readFile,writeFile} from 'node:fs/promises'
import {createHash} from 'node:crypto'
import {join} from 'node:path'
import {imageModel} from './desk-roles.ts'

// Only the signed browser prompt route may reach this adapter. Never use arbitrary
// text from a chat, a model tool call or a client-supplied URL for the image request.
export async function deskImage(project:string,row:string,q:any,proof:any,env=process.env,send:typeof fetch=fetch){
 const gate=env.YX_IMAGE_GATEWAY_BASE_URL?.replace(/\/$/,'')
 const key=env.DSH_IMAGE_GEN_OPENAI_COMPAT_KEY
 const item=proof?.item, banner=item?.materialId==='banner'
 if(!env.DSH_HOME||!gate||!key||q?.model!==imageModel||q?.consent!=='single-paid-flare'||
    !Number.isFinite(q.price)||q.price<=0||q.price>10||proof?.readOnly!==false||!item?.confirmed||item.state!=='requested'||
    item?.assetId||item?.rowId!==row||proof.rowId!==row||!Number.isInteger(q.expectedRevision)||item?.revision!==q.expectedRevision+1||
    item?.run||(!banner&&item.materialId!=='poster')||proof.bannerLayout===true||
    typeof proof.prompt!=='string'||!proof.prompt.trim()||proof.prompt.length>6000||
    !['2:3','3:2'].includes(proof.aspectRatio)||banner!==(proof.aspectRatio==='3:2'))
   throw Error('invalid')
 const id=createHash('sha256').update(JSON.stringify([project,row,item.revision,imageModel])).digest('hex')
 const dir=join(env.DSH_HOME,'desk-expert-art')
 await mkdir(dir,{recursive:true,mode:0o700})
 const file=join(dir,id)
 try{await writeFile(file+'.job',new Date().toISOString(),{flag:'wx',mode:0o600})}
 catch(e){
   if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e
   return {image:await readFile(file+'.ok','utf8'),cached:true,id}
 }
 const res=await send(gate+'/images/generations',{method:'POST',redirect:'error',signal:AbortSignal.timeout(240000),
   headers:{authorization:'Bearer '+key,'content-type':'application/json','idempotency-key':id},
   body:JSON.stringify({model:imageModel,size:banner?'1536x1024':'1024x1536',prompt:proof.prompt,n:1,response_format:'b64_json'})})
 if(!res.ok)throw Error('image '+res.status)
 const b64=((await res.json()) as any)?.data?.[0]?.b64_json
 if(typeof b64!=='string'||b64.length>26_000_000||!/^(iVBORw0KGgo|\/9j\/|UklGR)/.test(b64))throw Error('image')
 const mime=b64.startsWith('iVB')?'png':b64.startsWith('/9j/')?'jpeg':'webp'
 const image='data:image/'+mime+';base64,'+b64
 await writeFile(file+'.ok',image,{flag:'wx',mode:0o600})
 return {image,id,cached:false}
}

export async function readArt(project:string,row:string,revision:number,home=process.env.DSH_HOME){
 if(!home||!Number.isSafeInteger(revision))throw Error('invalid')
 const id=createHash('sha256').update(JSON.stringify([project,row,revision,imageModel])).digest('hex')
 return {image:await readFile(join(home,'desk-expert-art',id+'.ok'),'utf8'),revision}
}
