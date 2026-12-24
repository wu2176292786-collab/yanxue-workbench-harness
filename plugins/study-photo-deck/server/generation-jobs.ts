// One writer per workspace, as for workspace-state.json. Never replay an
// unfinished payment after a crash. Keep prompts, response bodies and keys out.
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export type Kind = 'content' | 'photos'
type Status = 'running' | 'succeeded' | 'failed' | 'interrupted' | 'stopped' | 'conflict'
type RecordData = {
  id:string; kind:Kind; status:Status; message:string; started:number; updated:number
  total:number; completed:number; page?:number; stopRequested?:boolean; revision?:string
  rule?:string; signature:string; input:string; requestId?:string
}
export type Update = Partial<Pick<RecordData,'status'|'message'|'completed'|'page'|'stopRequested'|'revision'|'rule'>>
export type Context = { report:(change:Update)=>void; stopping:()=>boolean }
const interrupted = '服务重启，结果待核实。请先检查稿件、图库与扣费，未自动重试。'

export function atomicSave(file:string, value:unknown) {
  const tmp = file + '.tmp'
  writeFileSync(tmp, JSON.stringify(value), { mode:0o600, flush:true })
  renameSync(tmp,file)
}
function signature(value:unknown) {
  const sorted = JSON.stringify(value, (_,v) => v && typeof v === 'object' && !Array.isArray(v)
    ? Object.fromEntries(Object.keys(v).sort().map(k => [k,v[k]])) : v)
  return createHash('sha256').update(sorted).digest('hex')
}
function view(row?:RecordData) {
  if (!row) return null
  const { signature, input, requestId, ...job } = row
  return job
}
export class GenerationJobs {
  private file:string
  private rows:RecordData[]
  constructor(dir:string) {
    this.file = join(dir,'.generation-jobs.json')
    this.rows = existsSync(this.file) ? JSON.parse(readFileSync(this.file,'utf8')) : []
    if (!Array.isArray(this.rows)) throw new Error('任务记录不可用')
    if (this.busy()) this.patch(this.rows[0]!,{ status:'interrupted', message:interrupted })
  }
  busy() { return this.rows[0]?.status === 'running' }
  get(id='latest') { return view(id==='latest' ? this.rows[0] : this.rows.find(j=>j.id===id)) }
  stop(id:string) {
    const row = this.rows[0]
    if (!this.busy() || row.id!==id || row.kind!=='photos') return false
    this.patch(row,{stopRequested:true,message:'已停止后续配图，正在等待当前图片。'})
    return true
  }
  private patch(row:RecordData,change:Update) {
    Object.assign(row,change,{updated:Date.now()})
    atomicSave(this.file,this.rows)
  }
  check(kind:Kind, body:Record<string,unknown>) {
    const {requestId, acknowledge, expectedRevision} = body
    // Compare billable work across the wizard, one-page editor, agent and
    // legacy HTTP callers. Random UI metadata is not a new purchase.
    const items = Array.isArray(body.items) ? body.items : [body]
    const params = kind==='content'
      ? [String(body.brief??'').trim(),body.pageCount,body.paper,body.projectFacts]
      : items.map(item=>[item?.targetPage,String(item?.scene??'').trim(),item?.orientation])
    const input = signature([kind,params])
    const hash = signature([input,expectedRevision])
    const key = typeof requestId==='string' && /^[a-zA-Z0-9_-]{12,80}$/.test(requestId) ? requestId : undefined
    const byId = key && this.rows.find(r=>r.requestId===key)
    if (byId && byId.signature !== hash) return {error:'同一次提交的内容已变化，请先核对原任务。'}
    if (byId) return {replay:view(byId)}
    const previous = this.rows[0]
    const match = this.rows.find(r=>r.signature===hash)
    if (this.busy()) return match===previous ? {replay:view(previous)} :
      {error:'这份稿件已有生成任务，请先查看进度。'}
    // A lost response may leave a new revision. Do not charge again for the
    // same payload on that revision or silently resubmit a failed operation.
    const uncertain = previous?.status==='interrupted'
    if (previous && (uncertain || previous.input===input && previous.status!=='succeeded')
        && acknowledge!==previous.id) return {error:'上次生成未完成，请先核对稿件、图库和扣费，再确认是否重新生成。'}
    if (match && acknowledge!==previous?.id) return {replay:view(match)}
    if (previous && previous.input===input && previous.revision===expectedRevision &&
        previous.status==='succeeded' && acknowledge!==previous.id) return {replay:view(previous)}
    return {start:(total:number)=>{
      const row:RecordData = {id:randomUUID(),kind,signature:hash,input,requestId:key,
        started:Date.now(),updated:Date.now(),status:'running',total,completed:0,
        message:kind==='content'?'正在撰写文案':'准备配图'}
      const rows = [row,...this.rows.slice(0,255)]
      atomicSave(this.file,rows)
      this.rows=rows
      return {id:row.id,report:(change:Update)=>this.patch(row,change),stopping:()=>!!row.stopRequested}
    }}
  }
}
