import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { join } from 'node:path'
import { getStageArtifact } from './stage-preview.ts'
import { createShowcaseBackend, createShowcaseOfficeRenderer, ShowcaseError, type ShowcasePorts } from './showcase-jobs.ts'
import { createShowcaseStyle } from './showcase-style.ts'
import { createLiveImageGateway } from './showcase-live-gateway.ts'
import { createLocalShowcaseOcr } from './showcase-ocr.ts'
import { LIVE_SHOWCASE_PAGE_LIMIT } from './showcase-policy.ts'
import { SHOWCASE_API } from './showcase-pilot.ts'

const digest=(input:string|Uint8Array)=>createHash('sha256').update(input).digest('hex')
const isSha=(v:unknown):v is string=>typeof v==='string'&&/^[a-f\d]{64}$/.test(v)
type Gateway=NonNullable<ReturnType<typeof createLiveImageGateway>>
type Params={
  gateway:Gateway; tenant:string; host:string; deckRoot:string; studyApiBase?:string; runtime:string
  ocrExecutable?:string; renderForTest?:ShowcasePorts['render']; artifactForTest?:typeof getStageArtifact
}

export function createLiveShowcase(params:Params) {
  const style=createShowcaseStyle({model:params.gateway.model})
  const ocr=params.ocrExecutable?createLocalShowcaseOcr(params.ocrExecutable):null
  const scopeOwner='tenant:'+params.tenant
  const db=createShowcaseBackend(join(params.deckRoot,'.showcase-live','jobs.sqlite'),{
    render:params.renderForTest??createShowcaseOfficeRenderer(params.runtime),
    submit:async()=>{throw Error('live workbench needs explicit generate route')},
    lookup:async()=>({kind:'pending'}),
    async review(png,expected) {
      return ocr ? ocr(png,expected) : {state:'needs-review',findings:['请对照原页，逐项核对项目、日期和金额。'] }
    },
  },{limit:LIVE_SHOWCASE_PAGE_LIMIT,approvalWorker:{
    dispatchApproved:({requestKey,page,input})=>params.gateway.submit({key:requestKey,input,
      style:style.prepare({kind:page===1?'cover':'plain',imageSha:digest(input),facts:[]}).prompt}),
  }})
  const active=new Map<string,Promise<unknown>>()
  let closing=false
  type Job=ReturnType<typeof db.status>
  const view=(q:{project:string;artifact:string;version:string},pages:number,job:Job|null)=>({...q,mode:'live',pageCount:pages,
    pages:(job?.pages??Array.from({length:pages},(_,i)=>({number:i+1,state:'queued',attempt:1} as Job['pages'][number]))).map(p=>({
      number:p.number,attempt:p.attempt,decisionVersion:p.decisionVersion??0,sourceSha:p.sourceImage,
      state:job&&active.has(job.id+':'+p.number)&&!['review','accepted','uncertain','retryable'].includes(p.state)?
        'submitted':p.state==='queued'||p.state==='preparing'||p.state==='awaiting-approval'?'ready':
        p.state==='retryable'?'blocked':p.state==='submitted'?'uncertain':p.state,
      candidate:p.candidate,decision:p.decision?{picked:p.decision.picked}:undefined,
    })),exported:!!job?.output})
  function send(r:ServerResponse,n:number,d:unknown){r.writeHead(n,{'content-type':'application/json; charset=utf-8'});r.end(JSON.stringify(d))}
  return {
    async close(){closing=true;await Promise.allSettled(active.values());db.close()},
    async handler(req:IncomingMessage,res:ServerResponse,url:URL) {
      res.setHeader('cache-control','private, no-store')
      res.setHeader('x-content-type-options','nosniff')
      const project=url.searchParams.get('project')??'', artifact=url.searchParams.get('artifact')??'', version=url.searchParams.get('version')??''
      const q={project,artifact,version}
      if (closing||!/^p_[a-z0-9]{1,40}$/i.test(project)||!isSha(version)) return send(res,404,{message:'没有可用的放映文稿。'})
      try {
        const {entry,deckPath}=await (params.artifactForTest??getStageArtifact)(project,artifact,{base:params.studyApiBase})
        if(entry.type!=='proposal'||entry.stale)return send(res,409,{code:'stale_artifact',message:'这份成果不适用或策划已过期，请先核对方案，再生成新稿。'})
        const file=await open(join(params.deckRoot,deckPath),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
        let source:Buffer
        try {
          const st=await file.stat()
          if(!st.isFile()||st.size>25*1024*1024)return send(res,400,{message:'这份文稿超过可处理大小。'})
          source=await file.readFile()
        } finally {await file.close()}
        if(digest(source)!==version)return send(res,409,{code:'source_changed',message:'文稿已经更新，请刷新展播。'})
        const scope={owner:scopeOwner,project}
        const request=digest(JSON.stringify([project,artifact,version,'native-live-v1']))
        let job=db.byRequest(scope,request)
        const readView=async()=>{
          const saved=job??await db.start(scope,request,source,'仅使用原始页图，保持文字和数字',artifact)
          return view(q,saved.pages.length,saved)
        }
        if(req.method==='GET'&&url.pathname===SHOWCASE_API) {
          // Existing results remain readable during a gateway rollback.
          if(!job&&!await params.gateway.available())return send(res,503,{message:'图片计费暂不可用。'})
          return send(res,200,await readView())
        }
        if(req.method==='GET'&&job&&url.searchParams.get('mode')==='live'){
          if(url.pathname===SHOWCASE_API+'/page'){
            const which=url.searchParams.get('which')
            if(which!=='source'&&which!=='candidate')return send(res,400,{message:'无效的预览类型。'})
            const bytes=db.image(scope,job.id,Number(url.searchParams.get('page')),which)
            if(digest(bytes)!==url.searchParams.get('sha'))return send(res,409,{message:'当前页面已经更新。'})
            res.writeHead(200,{'content-type':'image/png'});res.end(bytes);return
          }
          if(url.pathname===SHOWCASE_API+'/download'&&job.output){
            const out=await db.export(scope,job.id)
            res.writeHead(200,{'content-type':'application/vnd.openxmlformats-officedocument.presentationml.presentation',
              'content-disposition':'attachment; filename="showcase.pptx"'});res.end(out.pptx);return
          }
        }
        if(req.method!=='POST'||url.pathname!==SHOWCASE_API)return send(res,404,{message:'没有这个操作。'})
        if (!['https://'+params.host,'https://'+params.host+':9500'].includes(req.headers.origin??'')||req.headers['sec-fetch-site']!=='same-origin'||
            req.headers['x-yx-actor']==='agent'||req.headers['content-type']?.split(';')[0]!=='application/json')
          return send(res,403,{message:'请从当前策划工作台操作。'})
        let bytes=0;const chunks:Buffer[]=[]
        for await (const data of req) {
          const c=Buffer.from(data);bytes+=c.length
          if(bytes>4096)return send(res,400,{message:'操作请求太大。'})
          chunks.push(c)
        }
        const a=JSON.parse(Buffer.concat(chunks).toString('utf8'))
        if(a?.mode!=='live')return send(res,400,{message:'操作范围无效。'})
        if(!job)return send(res,409,{message:'请先打开这份文稿的放映版面板。'})
        if(a.action==='generate'){
          if(!Number.isSafeInteger(a.page)||!Number.isSafeInteger(a.expectedAttempt)||!Number.isSafeInteger(a.expectedDecisionVersion))
            return send(res,400,{message:'请刷新当前页。'})
          if(!await params.gateway.available())return send(res,503,{message:'图片计费暂不可用，没有提交生成。'})
          const p=job.pages[a.page-1]
          if(!p||p.attempt!==a.expectedAttempt||(p.decisionVersion??0)!==a.expectedDecisionVersion)
            return send(res,409,{message:'当前页已更新，请刷新。'})
          const taskId=job.id
          const lock=taskId+':'+a.page
          if(!active.has(lock)&&active.size)return send(res,409,{message:'正在生成另一页，请等它结束。'})
          if(!active.has(lock)&&['queued','preparing','awaiting-approval'].includes(p.state)){
            // Choose style and prompt before the durable dispatch claim. Never accept prompts from the browser.
            const work=(async()=>{
              const pin=await db.prepareForApproval(scope,taskId,a.page,a.expectedAttempt,a.expectedDecisionVersion)
              const after=await (params.artifactForTest??getStageArtifact)(project,artifact,{base:params.studyApiBase})
              if(after.entry.stale||after.entry.type!=='proposal'||after.deckPath!==deckPath)return
              const current=await open(join(params.deckRoot,deckPath),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
              try {
                const st=await current.stat()
                if(!st.isFile()||st.size>25*1024*1024||digest(await current.readFile())!==version)return
              } finally {await current.close()}
              await db.dispatchConfirmed(scope,pin)
            })().catch(()=>{}).finally(()=>{active.delete(lock)})
            active.set(lock,work)
          }
          // Browser may close without cancelling this worker.
          const current=db.status(scope,taskId)
          const currentView=view(q,current.pages.length,current)
          if(active.has(lock)&&currentView.pages[a.page-1]?.state==='ready')currentView.pages[a.page-1]!.state='submitted'
          return send(res,202,currentView)
        }
        if(a.action==='choose'){
          if(a.confirmReviewed!==true||!isSha(a.sha)||!['source','candidate'].includes(a.picked)||
            !Number.isSafeInteger(a.page)||!Number.isSafeInteger(a.expectedAttempt)||!Number.isSafeInteger(a.expectedDecisionVersion))
            return send(res,400,{message:'请核对当前页面。'})
          job=db.decide(scope,job.id,a.page,{picked:a.picked,sha:a.sha,actor:scopeOwner,note:'在策划工作台明确选用',
            expectedAttempt:a.expectedAttempt,expectedDecisionVersion:a.expectedDecisionVersion})
        } else if(a.action==='export'){
          if(!Array.isArray(a.expectedDecisions)||!a.expectedDecisions.every(Number.isSafeInteger))return send(res,400,{message:'请逐页核对后再合成。'})
          await db.export(scope,job.id,a.expectedDecisions);job=db.status(scope,job.id)
        } else return send(res,400,{message:'没有这个操作。'})
        return send(res,200,view(q,job.pages.length,job))
      }catch(err){
        if(err instanceof ShowcaseError)return send(res,409,{
          code:err.pageLimit?'showcase_page_limit':err.code,...err.pageLimit,message:err.message,
        })
        return send(res,503,{message:'放映版暂不可用，原稿未修改。'})
      }
    },
  }
}
