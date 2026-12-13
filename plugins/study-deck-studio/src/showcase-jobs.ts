/** Durable, per-workbench backend for whole-slide image-to-image.
 * No public route, paid provider or permission bypass is installed by importing this module.
 */
import { createHash, randomUUID } from 'node:crypto'
import { chmodSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import JSZip from 'jszip'
import PptxGenJSModule from 'pptxgenjs'
import { pageLimitMessage } from './showcase-policy.ts'
import { nativeCostFacts } from './showcase-review.ts'
import { manualReview, type PageCheck } from './showcase-checks.ts'
import { schoolRows, coverRows, restoreRows, reservation, type LockedRow } from './showcase-protection.ts'
import { getOrderedSlideParts } from './kernel/pptxSlideOrder.ts'

export type Scope = { owner: string; project: string }
export type Verdict = { state: 'needs-review' | 'blocked'; findings: string[]; checks?: PageCheck[] }
export type SubmitResult =
  | { kind: 'complete'; png: Uint8Array }
  | { kind: 'pending' }
  | { kind: 'not-started'; reason: string }

export interface ShowcasePorts {
  /** All paid implementations must validate a fresh, trusted approval at submit time.
   * Never ask an untrusted caller to supply a boolean such as approved:true.
   */
  submit(request: { scope: Scope; sourceSha: string; jobId: string; page: number; key: string; input: Uint8Array; style: string }): Promise<SubmitResult>
  /** Read only. Unknown status must never cause a second submission. */
  lookup(key: string, receiptKey?: string): Promise<SubmitResult>
  render(source: Uint8Array, page: number): Promise<Uint8Array>
  review(candidate: Uint8Array, expected: readonly string[], protectedText?: readonly string[]): Promise<Verdict>
}

type State = 'queued' | 'preparing' | 'awaiting-approval' | 'submitted' | 'uncertain' | 'review' | 'retryable' | 'accepted'
type Decision = { picked: 'candidate' | 'source'; sha: string; actor: string; note: string; at: number }
// Persist a user's request per page, not as a blanket authorization for this project.
// A receipt replaces the intent in the same transaction that claims dispatch.
type LiveIntent = { path: string; preset: string }
type Page = {
  intent?: LiveIntent; receiptKey?: string; redoPrompt?: string
  number: number; expected: string[]; state: State; attempt: number; key?: string; lease?: number; lookupAfter?: number; decisionVersion?: number
  rows?: LockedRow[]; maskedImage?: string; providerSha?: string
  history?: { attempt: number; receiptKey?:string; providerSha?:string; candidate?: { sha: string; verdict: Verdict }; problem?: string }[]
  sourceImage?: string; candidate?: { sha: string; verdict: Verdict }; decision?: Decision; problem?: string
}
type Job = {
  batch?: boolean; liveWork?: boolean; protectionVersion?: 1
  id: string; scope: Scope; requestId: string; sourceSha: string; sourceArtifact?: string; style: string; pages: Page[]; madeAt: number
  output?: { sha: string; pageShas: string[]; choices?: Decision['picked'][]; at: number }
}
/** Server-only immutable page pin. This is NOT an approval token. */
export type ShowcasePreparedPage = Readonly<{
  jobId: string; page: number; attempt: number; decisionVersion: number; requestKey: string
  sourceSha: string; imageSha: string; sourceArtifact?: string
}>
export interface ShowcaseApprovalWorker {
  /** Must verify a fresh signed human approval pinned to identity, source & attempt,
   * gate price/budget and dedupe before forwarding. No browser/Agent implementation. */
  dispatchApproved(request: ShowcasePreparedPage & { reservation?:string; redoPrompt?:string; receiptKey?:string; scope: Scope; input: Uint8Array; style: string }): Promise<SubmitResult>
}
export class ShowcaseError extends Error {
  readonly code: string
  readonly pageLimit?: { pageCount: number; limit: number }
  constructor(code: string, message: string, pageLimit?: { pageCount: number; limit: number }) {
    super(message); this.code = code; this.pageLimit = pageLimit
  }
}
const fail = (code: string, message: string): never => { throw new ShowcaseError(code, message) }
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
const maximumInput = 25 * 1024 * 1024
const maximumSlideImage = 8 * 1024 * 1024

function pngSize(bytes: Uint8Array) {
  const b = Buffer.from(bytes)
  if (bytes.length < 45 || bytes.length > maximumSlideImage || b.toString('hex', 0, 8) !== '89504e470d0a1a0a' ||
      b.toString('ascii', 12, 16) !== 'IHDR' || b.readUInt32BE(8) !== 13 ||
      b.toString('hex', b.length - 12) !== '0000000049454e44ae426082') fail('bad_image', '页图不是受支持的 PNG。')
  const w = b.readUInt32BE(16), h = b.readUInt32BE(20)
  if (w < 640 || h < 360 || w * h > 16_000_000 || Math.abs(w / h - 16 / 9) > 0.008) {
    fail('bad_image_size', '放映版需要横版 16:9 高清页图，不拉伸，不裁剪。')
  }
  return { w, h }
}
const xmlText = (s: string) => s.replace(/&(?:amp|lt|gt|quot|apos|#\d+|#x[a-f\d]+);/gi, entity => {
  const raw = entity.slice(1, -1)
  if (raw.startsWith('#')) {
    const n = raw[1] === 'x' ? parseInt(raw.slice(2), 16) : Number(raw.slice(1))
    return n >= 0 && n <= 0x10ffff ? String.fromCodePoint(n) : entity
  }
  return ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" } as Record<string, string>)[raw] ?? entity
})
/** Extract only this displayed slide's native text. Never use notes, other slides,
 * OCR from a candidate, or expected[] (it also contains derived amount labels).
 * Existing jobs predate this feature, so read the SHA-checked original on demand. */
export async function nativeSlideText(source:Uint8Array,number:number) {
  const zip=await JSZip.loadAsync(source)
  const slide=(await getOrderedSlideParts(zip))[number-1]
  if(!slide?.rId || slide.displayIndex!==number)throw Error('missing slide')
  const xml=await zip.file(slide.slidePath)?.async('string')
  if(!xml || xml.length>2_000_000 || /<!\[CDATA\[|<p:cNvPr\b[^>]*\bhidden="(?:1|true)"/.test(xml))
    throw Error('unsupported slide text')
  const facts:string[]=[]
  let chars=0, runs=0
  for(const para of xml.matchAll(/<a:p(?:\s[^>]*)?>([\s\S]*?)<\/a:p>/g)){
    let text=''
    for(const run of para[1].matchAll(/<a:t(?:\s[^>]*)?>([^<]*)<\/a:t>|<a:(br|tab)\b[^>]*>/g)){
      if(run[2])text+=run[2]==='br'?'\n':'\t'
      else {text+=xmlText(run[1]);runs++}
      if(text.length>4000)throw Error('paragraph too long')
    }
    if(text.trim()) {
      chars+=text.length
      if(chars>4000 || facts.length>=1000)throw Error('slide too long')
      facts.push(text)
    }
  }
  // Never silently send an incomplete transcript.
  if(!facts.length || runs!==(xml.match(/<\/a:t>/g)??[]).length)throw Error('incomplete slide text')
  return facts
}
async function sourcePages(source: Uint8Array, limit: number, protectCards=false) {
  if (!source.byteLength || source.byteLength > maximumInput) fail('bad_source_size', '源稿超过试点大小限制。')
  let zip: JSZip
  try { zip = await JSZip.loadAsync(source) } catch { return fail('bad_source', '源稿不是可读的 PPTX。') }
  const presentation = await zip.file('ppt/presentation.xml')?.async('string') ?? ''
  const geom = /<p:sldSz\b[^>]*\bcx="(\d+)"[^>]*\bcy="(\d+)"/.exec(presentation)
  if (!geom || Math.abs(Number(geom[1]) / Number(geom[2]) - 16 / 9) > 0.008) fail('bad_source_aspect', '试点只支持 16:9 可编辑源稿。')
  const ordered = await getOrderedSlideParts(zip)
  if (!ordered.length || ordered.some(p => !p.rId)) {
    fail('bad_source_pages', '文稿缺少明确的放映页序，无法确定每页的位置，请重新导出。')
  }
  if (ordered.length > limit) {
    throw new ShowcaseError('bad_source_pages', pageLimitMessage(ordered.length, limit), { pageCount: ordered.length, limit })
  }
  const pages: Page[] = []
  for (const p of ordered) {
    const xml = await zip.file(p.slidePath)?.async('string') ?? ''
    if (/<p:sld\b[^>]*\bshow="(?:0|false)"/.test(xml)) fail('hidden_slide', '试点不混合隐藏页和放映页，请先明确页范围。')
    const runs = Array.from(xml.matchAll(/<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>/g), m => xmlText(m[1])).filter(t => t.trim())
    const paragraphs = Array.from(xml.matchAll(/<a:p(?:\s[^>]*)?>([\s\S]*?)<\/a:p>/g), m =>
      Array.from(m[1].matchAll(/<a:t(?:\s[^>]*)?>([^<]*)<\/a:t>/g), run=>xmlText(run[1])).join('')).filter(t=>t.trim())
    const expected = paragraphs.join('')===runs.join('')?paragraphs:runs
    const rows=protectCards&&geom?.[1]==='12192000'&&geom[2]==='6858000'?schoolRows(xml,xmlText):undefined
    expected.push(...nativeCostFacts(xml,xmlText))
    pages.push({ number: p.displayIndex, expected, state: 'queued', attempt: 1, rows })
  }
  return pages
}

/** Atomic SQLite transactions fence worker claims and approval. Deploy only on local instance storage. */
export function createShowcaseBackend(filename: string, ports: ShowcasePorts, options: { limit?: number; clock?: () => number; approvalWorker?: ShowcaseApprovalWorker; protectCards?:boolean } = {}) {
  mkdirSync(dirname(filename), { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(filename)
  if (filename !== ':memory:') chmodSync(filename, 0o600)
  db.exec(`PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY, owner TEXT NOT NULL, project TEXT NOT NULL, request TEXT NOT NULL,
      doc TEXT NOT NULL, UNIQUE(owner,project,request));
    CREATE TABLE IF NOT EXISTS blobs(owner TEXT NOT NULL, project TEXT NOT NULL, sha TEXT NOT NULL, bytes BLOB NOT NULL,
      PRIMARY KEY(owner,project,sha));`)
  const time = options.clock ?? Date.now
  const maxPages = options.limit ?? 3
  const tx = <T>(fn: () => T): T => {
    db.exec('BEGIN IMMEDIATE')
    try { const result = fn(); db.exec('COMMIT'); return result } catch (err) { db.exec('ROLLBACK'); throw err }
  }
  const find = (scope: Scope, id: string): Job => {
    const row = db.prepare('SELECT doc FROM jobs WHERE id=? AND owner=? AND project=?').get(id, scope.owner, scope.project)
    if (!row) return fail('not_found', '没有找到本项目的放映任务。')
    return JSON.parse(String(row.doc)) as Job
  }
  const liveJobs = (owner:string) => db.prepare(
    "SELECT doc FROM jobs WHERE owner=? AND json_extract(doc,'$.liveWork')=1 ORDER BY rowid"
  ).all(owner).map(row=>JSON.parse(String(row.doc)) as Job)
  const write = (job: Job) => {
    if (job.pages.some(p=>p.intent || (p.receiptKey && ['submitted','uncertain'].includes(p.state)))) job.liveWork=true
    else delete job.liveWork
    db.prepare('UPDATE jobs SET doc=? WHERE id=?').run(JSON.stringify(job), job.id)
  }
  const pageOf = (job: Job, number: number): Page =>
    (Number.isSafeInteger(number) && number >= 1 && job.pages[number - 1]) || fail('bad_page', '没有这页。')
  const put = (scope: Scope, bytes: Uint8Array) => {
    const digest = sha(bytes)
    db.prepare('INSERT OR IGNORE INTO blobs VALUES(?,?,?,?)').run(scope.owner, scope.project, digest, bytes)
    return digest
  }
  const blob = (scope: Scope, digest: string): Uint8Array => {
    const row = db.prepare('SELECT bytes FROM blobs WHERE owner=? AND project=? AND sha=?').get(scope.owner, scope.project, digest)
    if (!(row?.bytes instanceof Uint8Array) || sha(row.bytes) !== digest) return fail('missing_blob', '没有通过文件完整性检查。')
    return row.bytes
  }
  const mutate = (scope: Scope, id: string, cb: (job: Job) => void) => tx(() => {
    const job = find(scope, id)
    cb(job); write(job)
    return job
  })
  const finish = async (scope: Scope, id: string, number: number, key: string, result: SubmitResult) => {
    let verdict: Verdict | undefined, composite: Uint8Array | undefined
    if (result.kind === 'complete') {
      const job = find(scope,id)
      const page = pageOf(job,number)
      if (page.key !== key || !['submitted','uncertain'].includes(page.state)) return job
      try {
        pngSize(result.png)
        if(page.maskedImage) {
          // Reconcile uses exactly the same immutable source and mask after a restart.
          // A paid, but unusable, result is never resent or quietly substituted.
          try {
            if(!page.rows?.length||!page.sourceImage)throw Error('missing source')
            composite=restoreRows(blob(scope,page.sourceImage),result.png,page.rows)
          } catch {
            verdict={...manualReview(page.expected),state:'blocked',
              findings:['无法还原预留区的原文，不能采用此图。请保留原页或单独重做。']}
          }
        }
        const protectedText=composite?page.rows!.map(row=>row.text):[]
        verdict ??= await ports.review(composite??result.png, page.expected,protectedText)
        if (!verdict || !['blocked','needs-review'].includes(verdict.state) || !Array.isArray(verdict.findings)) {
          fail('bad_review', '内容检查没有返回可用结果。')
        }
        const checks=verdict.checks?.slice(0,40).map(c=>{
          if(!['date','people','safety','amount','text'].includes(c.kind)||
            !['changed','uncertain','matched','protected'].includes(c.status)||
            (c.status==='protected'&&!protectedText.includes(c.expected)))throw Error('invalid check')
          return {kind:c.kind,status:c.status,expected:c.expected.slice(0,300),observed:c.observed?.slice(0,300)}
        })
        verdict = { state: verdict.state, findings: verdict.findings.map(String).slice(0, 40).map(x=>x.slice(0,300)),...(checks?{checks}:{}) }
      } catch {
        return mutate(scope,id,j=>{
          const p = pageOf(j,number)
          if (p.key === key && ['submitted','uncertain'].includes(p.state)) {
            p.state = 'uncertain'; p.problem = '候选图或检查结果不可用。禁止自动再次提交。'
          }
        })
      }
    }
    return mutate(scope,id,j=>{
      const p = pageOf(j,number)
      if (p.key !== key || !['submitted','uncertain'].includes(p.state)) return
      if (result.kind === 'complete' && verdict) {
        p.providerSha=sha(result.png)
        p.candidate = { sha: put(scope,composite??result.png), verdict }
        p.state = 'review'; delete p.problem
      } else if (result.kind === 'not-started') {
        p.state = 'retryable'; p.problem = result.reason.slice(0,300)
      } else { p.state = 'uncertain'; p.problem = '等待供应方确认，不重复提交。' }
    })
  }
  function reset(p: Page) {
    ;(p.history ??= []).push({ attempt: p.attempt, receiptKey:p.receiptKey, providerSha:p.providerSha, candidate:p.candidate, problem:p.problem })
    p.state='queued'; p.attempt++
    delete p.candidate; delete p.providerSha; delete p.key; delete p.problem; delete p.receiptKey; delete p.lookupAfter
  }
  const service = {
    liveJobs,
    /** Before first explicit request only: an older GET may already have frozen a
     * deck, without any page being rendered. Never reinterpret in-flight attempts. */
    async prepareIdleProtection(scope:Scope,id:string) {
      const untouched=(j:Job)=>!j.protectionVersion&&!j.batch&&!j.liveWork&&!j.output&&j.pages.every(p=>
        p.state==='queued'&&p.attempt===1&&!p.key&&!p.history&&!p.intent&&!p.receiptKey&&
        !p.sourceImage&&!p.candidate&&!p.decision&&!p.decisionVersion)
      const job=find(scope,id)
      if(!options.protectCards||!untouched(job))return
      const pages=await sourcePages(blob(scope,job.sourceSha),maxPages,true)
      tx(()=>{
        const latest=find(scope,id)
        if(!untouched(latest)||latest.sourceSha!==job.sourceSha||latest.pages.length!==pages.length)return
        latest.pages=pages;latest.protectionVersion=1
        write(latest)
      })
    },
    /** Arm only untouched attempts. A refresh/GET, stored preview, failed or unknown page never grants intent. */
    requestLive(scope:Scope,id:string,intent:LiveIntent,
                single?:{page:number; attempt:number; decisionVersion:number; retry:boolean; redo?:{sha:string;prompt:string}}) {
      return mutate(scope,id,j=>{
        if(!options.approvalWorker || j.output || !j.sourceArtifact) fail('not_available','文稿已合成或不可用。')
        const arm=(p:Page)=>{
          if(!['queued','preparing','awaiting-approval'].includes(p.state)) return
          if(p.intent && (p.intent.path!==intent.path || p.intent.preset!==intent.preset))
            fail('stale_decision','文稿或美化设置已变化。')
          p.intent=intent
        }
        if(!single) {
          j.batch=true
          j.pages.forEach(arm)
          return
        }
        const p=pageOf(j,single.page)
        if (p.attempt!==single.attempt || (p.decisionVersion??0)!==single.decisionVersion)
          fail('stale_decision','当前页已更新，请刷新。')
        if (j.pages.some(other=>other.intent && other!==p))fail('busy','正在美化其他页面，请稍后再试。')
        if(single.redo) {
          // Repeat these checks in the write transaction: another tab could have
          // accepted, re-rendered or exported during asynchronous PPTX extraction.
          if(single.retry || p.attempt>=3 || p.state!=='review' || p.decision || !p.sourceImage ||
             !p.candidate || p.candidate.sha!==single.redo.sha ||
             j.pages.some(other=>other.intent || ['submitted','uncertain'].includes(other.state)) ||
             !single.redo.prompt || single.redo.prompt.length>4000)
            fail('cannot_redo','只能重做尚未采用、已收到结果的当前页，每页最多生成三次。')
          reset(p)
          p.redoPrompt=single.redo.prompt
        } else if(single.retry) {
          if(p.state!=='retryable' || p.attempt>=3)fail('cannot_retry','仅确认未扣积分的失败页可以重试，最多三次。')
          reset(p)
        }
        arm(p)
      })
    },
    pauseLive(scope:Scope,id:string) {
      return mutate(scope,id,j=>{for(const p of j.pages)delete p.intent})
    },
    close: () => db.close(),
    status: find,
    byRequest(scope: Scope, requestId: string) {
      const row = db.prepare('SELECT id FROM jobs WHERE owner=? AND project=? AND request=?').get(scope.owner,scope.project,requestId)
      return row ? find(scope,String(row.id)) : null
    },
    async start(scope: Scope, requestId: string, source: Uint8Array, style: string, sourceArtifact?: string) {
      if (!scope.owner.trim() || !/^p_[A-Za-z0-9]{1,40}$/.test(scope.project) || !/^[\w-]{8,100}$/.test(requestId) || !style.trim() || style.length > 2000) {
        fail('bad_request', '项目范围、请求编号和视觉规范必须明确。')
      }
      const frozen = Buffer.from(source)
      const pages = await sourcePages(frozen, maxPages,options.protectCards)
      return tx(() => {
        const existing = db.prepare('SELECT id FROM jobs WHERE owner=? AND project=? AND request=?').get(scope.owner,scope.project,requestId)
        if (existing) {
          const job = find(scope,String(existing.id))
          if (job.sourceSha !== sha(frozen) || job.style !== style || job.sourceArtifact !== sourceArtifact) return fail('request_conflict', '同一请求不能混入另一份源稿或视觉规范。')
          return job
        }
        const job: Job = { id: randomUUID(), scope, requestId, sourceSha: put(scope,frozen), sourceArtifact, pages, style, madeAt: time(), protectionVersion:options.protectCards?1:undefined }
        db.prepare('INSERT INTO jobs VALUES(?,?,?,?,?)').run(job.id,scope.owner,scope.project,requestId,JSON.stringify(job))
        return job
      })
    },
    /** Snapshot/render a page without any model access. Reopen-safe and idempotent. */
    async prepareForApproval(scope: Scope, id: string, number: number, expectedAttempt: number, expectedDecisionVersion: number) {
      if (!options.approvalWorker) return fail('approval_unavailable','这里尚未开启正式放映版。')
      let key: string | undefined
      let job = mutate(scope,id,j=>{
        const page = pageOf(j,number)
        if (page.attempt!==expectedAttempt || (page.decisionVersion??0)!==expectedDecisionVersion) {
          fail('stale_decision','这一页刚更新，请刷新后重新确认。')
        }
        if (!j.output && (page.state==='queued' || (page.state==='preparing' && (page.lease??0)<time()))) {
          key=randomUUID(); page.key=key; page.state='preparing'; page.lease=time()+90_000
        }
      })
      if(key) {
        try {
          const frozen = pageOf(job,number).sourceImage
          const input = frozen ? blob(scope,frozen) : await ports.render(blob(scope,job.sourceSha),number)
          pngSize(input)
          const page=pageOf(job,number)
          let masked:Uint8Array|undefined
          if(page.intent && page.rows?.length) {
            if(page.maskedImage)masked=blob(scope,page.maskedImage)
            else try { masked=coverRows(input,page.rows) } catch { /* unsupported raster: review original manually */ }
          }
          job=mutate(scope,id,j=>{
            const p=pageOf(j,number)
            if(p.key===key && p.state==='preparing' && (p.lease??0)>=time()) {
              if(masked)p.maskedImage=put(scope,masked)
              p.sourceImage=put(scope,input); p.state='awaiting-approval'; delete p.lease
            }
          })
        } catch {
          mutate(scope,id,j=>{
            const p=pageOf(j,number)
            if(p.intent && p.key===key && p.state==='preparing') {
              p.state='retryable'; p.problem='原页排版失败，没有请求生图。'
              delete p.lease; delete p.intent
            }
          })
          return fail('source_render_failed','源稿导出未完成，没有请求生图。')
        }
      }
      const p=pageOf(job,number)
      if(p.state!=='awaiting-approval' || !p.key || !p.sourceImage) return fail('approval_unavailable','当前页暂不可确认，请刷新。')
      return {jobId:id,page:number,attempt:p.attempt,decisionVersion:p.decisionVersion??0,requestKey:p.key,
        sourceSha:job.sourceSha,imageSha:p.maskedImage??p.sourceImage,sourceArtifact:job.sourceArtifact} satisfies ShowcasePreparedPage
    },
    /** Only a trusted worker may dispatch; the generic tick cannot do it. */
    async dispatchConfirmed(scope: Scope, pin: ShowcasePreparedPage, receipt?: LiveIntent & {key:string}) {
      const worker=options.approvalWorker
      if(!worker)return fail('approval_unavailable','这里尚未开启正式放映版。')
      const armed=mutate(scope,pin.jobId,job=>{
        const page=pageOf(job,pin.page)
        if(job.output || page.state!=='awaiting-approval' || page.key!==pin.requestKey || page.attempt!==pin.attempt ||
           (page.decisionVersion??0)!==pin.decisionVersion || (page.maskedImage??page.sourceImage)!==pin.imageSha || job.sourceSha!==pin.sourceSha ||
           job.sourceArtifact!==pin.sourceArtifact) fail('stale_decision','已确认的页面或原稿已变化，请刷新。')
        if(receipt || page.intent || page.redoPrompt) {
          if(!receipt || !page.intent || page.intent.path!==receipt.path || page.intent.preset!==receipt.preset ||
              !/^[a-f0-9]{64}$/.test(receipt.key))return fail('stale_decision','美化任务已暂停或变更。')
          // SQLite's write lock fences concurrent processes, including after an instance restart.
          const unresolved=liveJobs(scope.owner).flatMap(j=>j.pages)
            .filter(p=>p.receiptKey && ['submitted','uncertain'].includes(p.state))
          if(unresolved.length>=2)fail('live_busy','正在等待已提交的页面返回。')
          page.receiptKey=receipt.key
          delete page.intent
        }
        page.state='submitted';page.lookupAfter=time()+90_000
      })
      let result: SubmitResult
      const page=pageOf(armed,pin.page)
      try { result=await worker.dispatchApproved({...pin,redoPrompt:page.redoPrompt,
        reservation:page.maskedImage?reservation(page.rows!):undefined,
        receiptKey:receipt?.key,scope,input:blob(scope,pin.imageSha),style:armed.style}) }
      catch { result={kind:'pending'} }
      return finish(scope,pin.jobId,pin.page,pin.requestKey,result)
    },
    async process(scope: Scope, id: string, number: number) {
      // Trusted mode does not permit Agent or background status/maintenance requests to initiate dispatch.
      if(options.approvalWorker) return find(scope,id)

      let claim: string | undefined
      const job = mutate(scope,id,j=>{
        const p = pageOf(j,number)
        if (j.output || !(p.state === 'queued' || (p.state === 'preparing' && (p.lease ?? 0) < time()))) return
        claim = randomUUID()
        p.key = claim; p.state = 'preparing'; p.lease = time()+90_000
      })
      if (!claim) return job
      let input: Uint8Array
      try {
        const frozenPage = pageOf(job,number).sourceImage
        input = frozenPage ? blob(scope,frozenPage) : await ports.render(blob(scope,job.sourceSha),number)
        pngSize(input)
      } catch {
        return mutate(scope,id,j=>{
          const p = pageOf(j,number)
          if (p.key === claim && p.state === 'preparing') { p.state = 'retryable'; p.problem = '源稿导出失败，未请求生图。' }
        })
      }
      let dispatch = false
      const prepared = mutate(scope,id,j=>{
        const p = pageOf(j,number)
        if (p.key !== claim || p.state !== 'preparing' || (p.lease ?? 0) < time()) return
        p.sourceImage = put(scope,input)
        p.state = 'submitted' // Must become durable BEFORE the provider may see the request.
        p.lookupAfter = time()+90_000
        dispatch = true
      })
      if (!dispatch) return prepared
      let result: SubmitResult
      try { result = await ports.submit({scope,sourceSha:job.sourceSha,jobId:id,page:number,key:claim,input,style:job.style}) }
      catch { result = { kind: 'pending' } }
      return finish(scope,id,number,claim,result)
    },
    async reconcile(scope: Scope, id: string, number: number) {
      const job = find(scope,id), p = pageOf(job,number)
      if (!p.key || !['submitted','uncertain'].includes(p.state) ||
          (p.state==='submitted' && !p.receiptKey && (p.lookupAfter??0)>time())) return job
      let result: SubmitResult
      try { result = await ports.lookup(p.key,p.receiptKey) } catch { result = { kind: 'pending' } }
      return finish(scope,id,number,p.key,result)
    },
    retry(scope: Scope, id: string, number: number, expectedAttempt?:number, expectedDecisionVersion?:number) {
      return mutate(scope,id,j=>{
        const p = pageOf(j,number)
        if ((expectedAttempt!==undefined && expectedAttempt!==p.attempt) || (expectedDecisionVersion!==undefined && expectedDecisionVersion!==(p.decisionVersion??0))) fail('stale_decision','这一页刚更新，请刷新对照。')
        if (j.output || p.attempt >= 3 || (options.approvalWorker ? p.state!=='retryable' : !['review','retryable'].includes(p.state))) fail('cannot_retry', '仅已结清的尝试可重做，最多三次。')
        reset(p)
      })
    },
    decide(scope: Scope, id: string, number: number, review: { picked: 'candidate'|'source'; actor: string; sha: string; note: string; expectedAttempt?:number; expectedDecisionVersion?:number }) {
      return mutate(scope,id,j=>{
        const p = pageOf(j,number)
        if (j.output || !['review','retryable','accepted'].includes(p.state) || !review.actor.trim() || !review.note.trim()) {
          fail('bad_decision', '请核对当前版本并记录采用原因。')
        }
        if ((review.expectedAttempt!==undefined && review.expectedAttempt!==p.attempt) ||
            (review.expectedDecisionVersion!==undefined && review.expectedDecisionVersion!==(p.decisionVersion??0))) {
          fail('stale_decision', '这一页刚更新，请刷新对照再确认。')
        }
        if (review.picked === 'candidate') {
          if (!p.candidate || p.candidate.sha !== review.sha || p.candidate.verdict.state !== 'needs-review') {
            fail('blocked_candidate', '候选未通过事实检查或版本已变，不能采用。')
          }
        } else if (review.picked !== 'source' || p.sourceImage !== review.sha) fail('wrong_source', '找不到该页已渲染的原图。')
        p.decision = {picked:review.picked,sha:review.sha,actor:review.actor,note:review.note,at:time()}
        p.decisionVersion=(p.decisionVersion??0)+1; p.state = 'accepted'
      })
    },
    /** One bounded scheduling tick. Existing uncertain submissions only get status queries. */
    async tick(scope: Scope, id: string): Promise<Job> {
      const work = find(scope,id).pages.filter(p=>p.state === 'queued' ||
        (p.state === 'preparing' && (p.lease ?? 0) < time()) || (p.state === 'submitted' && (p.lookupAfter??0)<=time()) || p.state === 'uncertain')
      // Prefer remaining pages; unknown receipts must not starve untouched pages.
      work.sort((a,b)=>Number(['submitted','uncertain'].includes(a.state))-Number(['submitted','uncertain'].includes(b.state)))
      for (const page of work.slice(0,2)) {
        if (['submitted','uncertain'].includes(page.state)) await service.reconcile(scope,id,page.number)
        else await service.process(scope,id,page.number)
      }
      return find(scope,id)
    },
    image(scope: Scope, id: string, number: number, which: 'source'|'candidate') {
      const p = pageOf(find(scope,id),number)
      const ref = which === 'source' ? p.sourceImage : p.candidate?.sha
      if (!ref) return fail('missing_image', '该页还没有对应的预览。')
      return blob(scope,ref)
    },
    async export(scope: Scope, id: string, expectedDecisions?:number[]) {
      const job = find(scope,id)
      if (expectedDecisions && (expectedDecisions.length!==job.pages.length ||
          job.pages.some((page,i)=>(page.decisionVersion??0)!==expectedDecisions[i]))){
        return fail('stale_decision','部分页面的审核结果已经更新，请刷新后合成。')
      }
      if (job.output) return { manifest:job.output, pptx:blob(scope,job.output.sha) }
      if (!job.pages.every(p=>p.state === 'accepted' && p.decision)) return fail('missing_decisions','仍有页面没有确认，不能合成放映版。')
      const picks = job.pages.map(p=>p.decision!.sha)
      const decisions = job.pages.map(p=>p.decisionVersion??0)
      const choices = job.pages.map(p=>p.decision!.picked)
      const images = picks.map(x => blob(scope,x))
      const Pptx = PptxGenJSModule as unknown as new() => {
        layout: string; title: string; addSlide(): {addImage(input: Record<string,unknown>): void}
        write(input: {outputType:string}): Promise<Buffer>
      }
      const file = new Pptx(); file.layout = 'LAYOUT_WIDE'; file.title = '研学方案 · 放映版'
      for (const png of images) {
        pngSize(png)
        file.addSlide().addImage({data:'image/png;base64,'+Buffer.from(png).toString('base64'),x:0,y:0,w:40/3,h:7.5})
      }
      const pptx = await file.write({outputType:'nodebuffer'})
      const zip = await JSZip.loadAsync(pptx)
      const order = await getOrderedSlideParts(zip)
      if (order.length !== picks.length) fail('bad_export','输出页数与确认的页序不一致。')
      for (let i=0; i<order.length; i++) {
        const rels = await zip.file(order[i].relsPath)?.async('string') ?? ''
        const path = /Target="\.\.\/media\/([^"/]+\.png)"/.exec(rels)?.[1]
        const media = path ? await zip.file('ppt/media/'+path)?.async('uint8array') : undefined
        if (!media || sha(media) !== picks[i]) fail('bad_export','放映版图片与确认页序不一致。')
      }
      const output = mutate(scope,id,latest=>{
        if (latest.output) return
        if (latest.pages.some((p,i)=>p.state !== 'accepted' || p.decision?.sha !== picks[i] || (p.decisionVersion??0)!==decisions[i])) {
          fail('conflict','合成期间有页面发生变化。请重新核对。')
        }
        latest.output = { sha:put(scope,pptx),pageShas:picks,choices,at:time() }
      }).output!
      return { manifest:output, pptx:blob(scope,output.sha) }
    },
  }
  return service
}

export { createShowcaseOfficeRenderer } from './showcase-office.ts'
export { compareShowcaseAmounts } from './showcase-review.ts'
export { createLocalShowcaseOcr } from './showcase-ocr.ts'
export { createShowcaseTransport } from './showcase-transport.ts'
