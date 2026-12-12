import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { join } from 'node:path'
import { createLocalShowcaseOcr } from './showcase-ocr.ts'
import { getStageArtifact } from './stage-preview.ts'
import { createShowcaseBackend, createShowcaseOfficeRenderer, ShowcaseError, type ShowcasePorts } from './showcase-jobs.ts'

export const SHOWCASE_API = '/study-deck/api/showcase'
const digest = (bytes: Uint8Array|string) => createHash('sha256').update(bytes).digest('hex')

/** No live-provider path exists in this pilot. The only provider returns the original bytes. */
export function createOfflineShowcasePilot(params: {
  project: string; artifact: string; deckRoot: string; studyApiBase?: string; runtime: string
  ocrExecutable?: string
  renderForTest?: ShowcasePorts['render']
}) {
  if (!/^p_[A-Za-z0-9]{1,40}$/.test(params.project) || !/^[\w-]{1,100}$/.test(params.artifact)) throw Error('精确指定试点合成项目与成果。')
  const scope = { owner: 'isolated-offline-pilot', project: params.project }
  const ocr = params.ocrExecutable ? createLocalShowcaseOcr(params.ocrExecutable) : null
  const db = createShowcaseBackend(join(params.deckRoot,'.showcase-pilot.sqlite'),{
    render: params.renderForTest ?? createShowcaseOfficeRenderer(params.runtime),
    async submit({input}) { return {kind:'complete',png:input} },
    async lookup() { return {kind:'pending'} },
    async review(png,expected) {
      const result = ocr ? await ocr(png,expected) : {state:'needs-review' as const,findings:['未启用本地文字识别，需人工核对。']}
      return { ...result, findings:['离线演示：候选是原页图，不是模型润色。', ...result.findings] }
    },
  })
  const active = new Map<string,Promise<void>>()
  let closing = false
  const kick = (id: string) => {
    if (closing || active.has(id)) return
    const work = Promise.resolve().then(async ()=>{
      for(let i=0;i<3 && !closing;i++){
        if(!db.status(scope,id).pages.some(p=>p.state==='queued' || p.state==='preparing' || p.state==='submitted' || p.state==='uncertain')) break
        const before = db.status(scope,id).pages.map(p=>[p.state,p.key])
        const after = await db.tick(scope,id)
        if(JSON.stringify(before)===JSON.stringify(after.pages.map(p=>[p.state,p.key]))) break
      }
    }).catch(()=>{ /* state remains available for an explicit resume */ }).finally(()=>{active.delete(id)})
    active.set(id,work)
  }
  const view = (job: ReturnType<typeof db.status> | null) => job ? {
    pages: job.pages.map(p=>({number:p.number,state:p.state,attempt:p.attempt,problem:p.problem,
      sourceSha:p.sourceImage, candidate:p.candidate, decisionVersion:p.decisionVersion??0, decision:p.decision ? {picked:p.decision.picked} : undefined})),
    exported: !!job.output, running: active.has(job.id),
  } : null
  const send = (res: ServerResponse,status: number,body: unknown) => {
    res.writeHead(status,{'content-type':'application/json; charset=utf-8'})
    res.end(JSON.stringify(body))
  }
  const bodyOf = async (req: IncomingMessage) => {
    if (req.headers['sec-fetch-site']!=='same-origin' || req.headers['content-type']?.split(';')[0]!=='application/json') {
      throw new ShowcaseError('cross_origin','只能从隔离工作台发起操作。')
    }
    let bytes=0
    const chunks:Buffer[]=[]
    for await(const chunk of req) {
      const b=Buffer.from(chunk)
      bytes+=b.byteLength
      if(bytes>4096) throw new ShowcaseError('bad_request','请求太大。')
      chunks.push(b)
    }
    const parsed:unknown=JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if(!parsed || typeof parsed!=='object'||Array.isArray(parsed)) throw new ShowcaseError('bad_request','操作不正确。')
    return parsed as Record<string,unknown>
  }
  return {
    async close(){closing=true;await Promise.allSettled(active.values());db.close()},
    async handler(req: IncomingMessage,res:ServerResponse,url:URL) {
      res.setHeader('cache-control','private, no-store')
      res.setHeader('x-content-type-options','nosniff')
      const q=url.searchParams
      if(q.get('project')!==params.project || q.get('artifact')!==params.artifact || !/^[a-f\d]{64}$/.test(q.get('version')??'')) {
        return send(res,404,{message:'这份文稿没有开启离线放映试点。'})
      }
      try {
        const {entry,deckPath}=await getStageArtifact(params.project,params.artifact,{base:params.studyApiBase})
        if(entry.stale) return send(res,409,{message:'源稿依据的策划已过期，请刷新并更新源稿。'})
        if(entry.type!=='proposal') return send(res,404,{message:'仅合成方案进入试点。'})
        const f=await open(join(params.deckRoot,deckPath),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
        let source:Buffer
        try{
          const stat=await f.stat()
          if(!stat.isFile()||stat.size>25*1024*1024)throw new ShowcaseError('bad_request','试点源稿超出限制。')
          source=await f.readFile()
        }finally{await f.close()}
        const version=digest(source)
        if(version!==q.get('version')) return send(res,409,{message:'稿件已经更新，请返回展播刷新。'})
        const request=digest(JSON.stringify([scope.project,params.artifact,version]))
        let job=db.byRequest(scope,request)
        if(req.method==='GET' && url.pathname===SHOWCASE_API) return send(res,200,{mode:'offline',job:view(job)})
        if(req.method==='GET' && job && url.pathname===SHOWCASE_API+'/page') {
          const which=q.get('which')
          if(which!=='source'&&which!=='candidate')return send(res,400,{message:'请选择预览类型。'})
          const bytes=db.image(scope,job.id,Number(q.get('page')),which)
          if (digest(bytes)!==q.get('sha')) return send(res,409,{message:'该页已经更新，请刷新对照。'})
          res.writeHead(200,{'content-type':'image/png'});res.end(bytes);return
        }
        if(req.method==='GET' && job?.output && url.pathname===SHOWCASE_API+'/download') {
          const {pptx}=await db.export(scope,job.id)
          res.writeHead(200,{'content-type':'application/vnd.openxmlformats-officedocument.presentationml.presentation',
            'content-disposition':'attachment; filename="showcase-offline.pptx"'})
          res.end(pptx);return
        }
        if(req.method!=='POST'||url.pathname!==SHOWCASE_API)return send(res,404,{message:'没有对应的试点结果。'})
        const action=await bodyOf(req)
        if(action.action==='start'){
          if(entry.stale)throw new ShowcaseError('stale_source','源稿依据的策划已过期。')
          if (action.confirmOffline!==true) throw new ShowcaseError('review_required','请先确认本次仅运行离线演示。')
          job=await db.start(scope,request,source,'离线放映试点，不调用模型',params.artifact)
          kick(job.id)
        }else if(job&&action.action==='resume'){kick(job.id)}
        else if(job&&action.action==='retry'){
          if(!Number.isSafeInteger(action.expectedAttempt)||!Number.isSafeInteger(action.expectedDecisionVersion))
            throw new ShowcaseError('review_required','请刷新页面再重做。')
          job=db.retry(scope,job.id,Number(action.page),Number(action.expectedAttempt),Number(action.expectedDecisionVersion));kick(job.id)
        }else if(job&&action.action==='choose'){
          if(action.confirmReviewed!==true || (action.picked!=='source'&&action.picked!=='candidate') ||
              typeof action.sha!=='string'||!Number.isSafeInteger(action.expectedAttempt)||!Number.isSafeInteger(action.expectedDecisionVersion))throw new ShowcaseError('review_required','请确认已核对这一页。')
          job=db.decide(scope,job.id,Number(action.page),{picked:action.picked,sha:action.sha,actor:'offline-fixture-operator',
            expectedAttempt:Number(action.expectedAttempt),expectedDecisionVersion:Number(action.expectedDecisionVersion),
            note:action.picked==='source'?'明确保留原页':'明确采用当前候选'})
        }else if(job&&action.action==='export'){
          if(!Array.isArray(action.expectedDecisions)||!action.expectedDecisions.every(Number.isSafeInteger))
            throw new ShowcaseError('review_required','请先核对当前逐页选择。')
          await db.export(scope,job.id,action.expectedDecisions as number[]);job=db.status(scope,job.id)
        }else return send(res,400,{message:'没有此操作，请刷新试点状态。'})
        return send(res,200,{mode:'offline',job:view(job)})
      }catch(error){
        if(error instanceof ShowcaseError) return send(res,error.code==='cross_origin'?403:400,{message:error.message})
        return send(res,503,{message:'离线试点暂不可用，原稿未改动。'})
      }
    },
  }
}
