import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { join } from 'node:path'
import { getStageArtifact } from './stage-preview.ts'
import { createShowcaseBackend, createShowcaseOfficeRenderer, nativeSlideText, ShowcaseError, type ShowcasePorts } from './showcase-jobs.ts'
import { createShowcaseStyle } from './showcase-style.ts'
import { createLiveQueue } from './showcase-live-queue.ts'
import { createLiveImageGateway } from './showcase-live-gateway.ts'
import { createLocalShowcaseOcr } from './showcase-ocr.ts'
import { checkPage, manualReview } from './showcase-checks.ts'
import { reservation } from './showcase-protection.ts'
import { LIVE_SHOWCASE_PAGE_LIMIT } from './showcase-policy.ts'
import { SHOWCASE_API } from './showcase-pilot.ts'

const digest=(input:string|Uint8Array)=>createHash('sha256').update(input).digest('hex')
const isSha=(v:unknown):v is string=>typeof v==='string'&&/^[a-f\d]{64}$/.test(v)
type Gateway=NonNullable<ReturnType<typeof createLiveImageGateway>>
type Params={
  gateway:Pick<Gateway,'available'|'submit'|'model'> & Partial<Gateway>; batchEnabled?:boolean; tenant:string; host:string; deckRoot:string; studyApiBase?:string; runtime:string
  ocrExecutable?:string; renderForTest?:ShowcasePorts['render']; artifactForTest?:typeof getStageArtifact
}

export function createLiveShowcase(params:Params) {
  const style=createShowcaseStyle({model:params.gateway.model})
  const ocr=params.ocrExecutable?createLocalShowcaseOcr(params.ocrExecutable):null
  const scopeOwner='tenant:'+params.tenant
  const db=createShowcaseBackend(join(params.deckRoot,'.showcase-live','jobs.sqlite'),{
    render:params.renderForTest??createShowcaseOfficeRenderer(params.runtime),
    submit:async()=>{throw Error('live workbench needs explicit generate route')},
    lookup:async(key,receiptKey)=>receiptKey && params.gateway.lookup ?
      params.gateway.lookup({key,receiptKey}):{kind:'pending'},
    async review(png,expected,protectedText) {
      // An unavailable recognizer does not make a settled image an unknown
      // receipt. Keep the real result, highlight its source facts, require review.
      if(ocr)try{return await ocr(png,expected,protectedText)}catch { /* explicit manual fallback */ }
      return manualReview(expected,protectedText)
    },
  },{limit:LIVE_SHOWCASE_PAGE_LIMIT,protectCards:params.batchEnabled,approvalWorker:{
    dispatchApproved:({requestKey,page,input,receiptKey,redoPrompt,reservation})=>params.gateway.submit({key:requestKey,input,receiptKey,
      style:(reservation??'')+(redoPrompt??style.prepare({kind:page===1?'cover':'plain',imageSha:digest(input),facts:[]}).prompt)}),
  }})
  const active=new Map<string,Promise<unknown>>()
  let closing=false
  type Job=ReturnType<typeof db.status>
  const artifactFor=params.artifactForTest??getStageArtifact
  const requestId=(project:string,artifact:string,version:string)=>digest(JSON.stringify([project,artifact,version,'native-live-v1']))
  async function readSource(deckPath:string) {
    const file=await open(join(params.deckRoot,deckPath),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
    try {
      const st=await file.stat()
      if(!st.isFile()||st.size>25*1024*1024)throw new ShowcaseError('bad_source_size','这份文稿超过可处理大小。')
      return await file.readFile()
    } finally {await file.close()}
  }
  async function current(job:Job,path:string) {
    const {scope,sourceArtifact:artifact,sourceSha:version}=job
    if(scope.owner!==scopeOwner || !artifact || job.requestId!==requestId(scope.project,artifact,version))return false
    const after=await artifactFor(scope.project,artifact,{base:params.studyApiBase})
    return !after.entry.stale && after.entry.type==='proposal' && after.deckPath===path &&
      digest(await readSource(path))===version
  }
  const {gateway}=params
  const permitted=async()=>!!(params.batchEnabled && gateway.receiptKey && gateway.lookup && await gateway.paidResult?.())
  const queue=params.batchEnabled && gateway.receiptKey && gateway.lookup && gateway.paidResult ?
    createLiveQueue(db,scopeOwner,{permitted,receiptKey:gateway.receiptKey,
      current:async(job,p)=>p.intent?.preset===style.presetSha && await current(job,p.intent.path),
    }):null

  function view(q:{project:string;artifact:string;version:string},job:Job,enabled:boolean) {
    const pages=job.pages.map(p=>{
      const lock=job.id+':'+p.number
      const state=(active.has(lock)||queue?.isActive(lock))&&!['review','accepted','uncertain','retryable'].includes(p.state)?
        'submitted':p.state==='queued'||p.state==='preparing'||p.state==='awaiting-approval'?'ready':
        p.state==='retryable'?'blocked':p.state==='submitted'?'uncertain':p.state
      return {
        number:p.number,attempt:p.attempt,decisionVersion:p.decisionVersion??0,sourceSha:p.sourceImage,state,
        // Historical jobs do not gain a false OCR result, a new SHA or a new decision.
        candidate:p.candidate&&!p.candidate.verdict.checks?
          {...p.candidate,verdict:{...p.candidate.verdict,checks:checkPage(p.expected)}}:p.candidate,
        decision:p.decision?{picked:p.decision.picked}:undefined,
        canRetry:false,canRedo:false,
      }
    })
    const result={...q,mode:'live',pageCount:pages.length,pages,exported:!!job.output}
    if(!enabled)return result
    const count=(state:string)=>pages.filter(p=>p.state===state).length
    const queued=count('ready'), running=count('submitted'), completed=count('review')+count('accepted')
    const uncertain=count('uncertain'), failed=count('blocked')
    const state=job.output?'done':running?'running':uncertain>=2?'waiting':
      job.pages.some(p=>p.intent)?'running':uncertain?'waiting':
      queued?(job.batch?'blocked':'idle'):failed?'blocked':'review'
    if(state!=='running' && state!=='waiting')for(const p of pages) {
      p.canRetry=p.state==='blocked'&&p.attempt<3
      p.canRedo=p.state==='review'&&!!p.candidate&&!!p.sourceSha&&p.attempt<3&&!job.output
    }
    return {...result,batch:{enabled:true,state,total:pages.length,queued,active:running,completed,uncertain,failed}}
  }
  function send(r:ServerResponse,n:number,d:unknown){r.writeHead(n,{'content-type':'application/json; charset=utf-8'});r.end(JSON.stringify(d))}
  return {
    async close(){closing=true;await queue?.close();await Promise.allSettled(active.values());db.close()},
    async handler(req:IncomingMessage,res:ServerResponse,url:URL) {
      res.setHeader('cache-control','private, no-store')
      res.setHeader('x-content-type-options','nosniff')
      const project=url.searchParams.get('project')??'', artifact=url.searchParams.get('artifact')??'', version=url.searchParams.get('version')??''
      const q={project,artifact,version}
      if (closing||!/^p_[a-z0-9]{1,40}$/i.test(project)||!isSha(version)) return send(res,404,{message:'没有可用的放映文稿。'})
      try {
        const {entry,deckPath}=await artifactFor(project,artifact,{base:params.studyApiBase})
        if(entry.type!=='proposal'||entry.stale)return send(res,409,{code:'stale_artifact',message:'这份成果不适用或策划已过期，请先核对方案，再生成新稿。'})
        const source=await readSource(deckPath)
        if(digest(source)!==version)return send(res,409,{code:'source_changed',message:'文稿已经更新，请刷新展播。'})
        const scope={owner:scopeOwner,project}
        const request=requestId(project,artifact,version)
        let job=db.byRequest(scope,request)
        if(req.method==='GET'&&url.pathname===SHOWCASE_API) {
          // Existing results remain readable during a gateway rollback.
          const enabled=await permitted()
          if(!job&&!enabled&&!await gateway.available())return send(res,503,{message:'图片计费暂不可用。'})
          const saved=job?db.status(scope,job.id):await db.start(scope,request,source,'仅使用原始页图，保持文字和数字',artifact)
          return send(res,200,view(q,saved,enabled))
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
        if(a.action==='batch'||a.action==='generate'||a.action==='retry'||a.action==='redo'){
          const single=a.action!=='batch'
          if(single && (!Number.isSafeInteger(a.page)||!Number.isSafeInteger(a.expectedAttempt)||!Number.isSafeInteger(a.expectedDecisionVersion)))
            return send(res,400,{message:'请刷新当前页。'})
          if(a.action!=='generate'||params.batchEnabled) {
            if(!queue||!await permitted())return send(res,503,{code:'showcase_not_dispatched',message:'整套美化暂不可用，没有提交生成。'})
            let redo:{sha:string;prompt:string}|undefined
            if(a.action==='redo') {
              const page=job.pages[a.page-1]
              if(!isSha(a.sha) || !page?.sourceImage || page.state!=='review' || page.candidate?.sha!==a.sha ||
                 page.attempt!==a.expectedAttempt || (page.decisionVersion??0)!==a.expectedDecisionVersion || page.attempt>=3)
                return send(res,409,{code:'cannot_redo',message:'这页已变化或已达生成次数上限，请刷新后核对。'})
              try {
                const locked=page.maskedImage?page.rows:undefined
                // Protected text must not reach the model in either the image or redo JSON.
                const facts=(await nativeSlideText(source,a.page)).filter(t=>!locked?.some(row=>row.text===t))
                const {prompt}=style.prepare({kind:a.page===1?'cover':'plain',imageSha:page.maskedImage??page.sourceImage,facts,exactText:true})
                if(locked && prompt.length+reservation(locked).length>4000)throw Error('masked prompt too long')
                redo={sha:a.sha,prompt}
              } catch {
                return send(res,409,{code:'showcase_not_dispatched',message:'原页文字过多或无法完整读取，未提交重做。请保留原页，或调整原稿后再美化。'})
              }
            }
            if(!job.protectionVersion&&(a.action==='batch'||a.action==='generate'))await db.prepareIdleProtection(scope,job.id)
            if(closing)return send(res,503,{code:'showcase_not_dispatched',message:'工作台正在重启，请稍后再试。'})
            const selected=single?{page:a.page,attempt:a.expectedAttempt,decisionVersion:a.expectedDecisionVersion,retry:a.action==='retry',redo}:undefined
            db.requestLive(scope,job.id,{path:deckPath,preset:style.presetSha},selected)
            queue.pump()
            return send(res,202,view(q,db.status(scope,job.id),true))
          }
          // Non-pilot instances keep the original explicit single-page path.
          if(!await params.gateway.available())return send(res,503,{code:'showcase_not_dispatched',message:'图片计费暂不可用，没有提交生成。'})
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
              if(closing||!await current(job!,deckPath))return
              await db.dispatchConfirmed(scope,pin)
            })().catch(()=>{}).finally(()=>{active.delete(lock)})
            active.set(lock,work)
          }
          // Browser may close without cancelling this worker.
          return send(res,202,view(q,db.status(scope,taskId),false))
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
        const enabled=await permitted()
        return send(res,200,view(q,db.status(scope,job.id),enabled))
      }catch(err){
        if(err instanceof ShowcaseError)return send(res,409,{
          code:err.pageLimit?'showcase_page_limit':err.code,...err.pageLimit,message:err.message,
        })
        return send(res,503,{message:'放映版暂不可用，原稿未修改。'})
      }
    },
  }
}
