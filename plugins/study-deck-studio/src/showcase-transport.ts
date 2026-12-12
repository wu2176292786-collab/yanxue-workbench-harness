/** Worker-only adapter. No routes, credentials, provider or network defaults. */
import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { ShowcasePorts, SubmitResult, Scope } from './showcase-jobs.ts'

type Input = Parameters<ShowcasePorts['submit']>[0]
type Caller = { tenantId: string; instanceId: string; actorId: string }
type Edit = {
  projectId:string; sourceSha:string; model:string; page:number; attempt:number
  requestKey:string; maxCostMinor:number; prompt:string; image:Uint8Array
}
type Receipt = { state:'reserved'|'unknown'|'completed'|'not-dispatched'; png?:Uint8Array; sha256?:string }
export interface TrustedShowcaseTransport {
  /** Resolve current attempt, frozen prompt and fresh approval from trusted records only.
   * This operation may never dispatch an edit. */
  prepare(input:Input, caller:Readonly<Caller>): Promise<Pick<Edit,'model'|'attempt'|'maxCostMinor'|'prompt'> & {token:string} | null>
  submit(caller:Caller, edit:Edit, token:string):Promise<{requestSha:string;receipt:Receipt}>
  /** Authenticated read of the exact (caller,key,sha); never create a reservation. */
  lookup(caller:Caller,key:string,sha:string):Promise<Receipt|null>|Receipt|null
}

const hash = (v:string|Uint8Array) => createHash('sha256').update(v).digest('hex')
const pending = ():SubmitResult => ({kind:'pending'})
function decode(r:Receipt|null):SubmitResult {
  if (r?.state==='not-dispatched' && !r.png && !r.sha256)
    return {kind:'not-started', reason:'已确认未发送，可重新尝试。'}
  if (r?.state==='completed' && r.png instanceof Uint8Array && r.png.length && r.png.length<=8*1024*1024) {
    const png = Buffer.from(r.png)
    if (hash(png)===r.sha256) return {kind:'complete',png}
  }
  return pending()
}

/** Bind once per authenticated project. Supply a private persistent SQLite connection
 * outside any surrounding transaction. Never cache proofs or image bytes here. */
export function createShowcaseTransport(db:DatabaseSync, scope:Scope, identity:Caller, remote:TrustedShowcaseTransport):Pick<ShowcasePorts,'submit'|'lookup'> {
  const {owner, project} = scope
  const caller = Object.freeze({...identity})
  const {tenantId, instanceId, actorId} = caller
  const partition = hash(JSON.stringify([tenantId,instanceId,actorId,owner,project]))
  db.exec('CREATE TABLE IF NOT EXISTS showcase_queries (k TEXT PRIMARY KEY, partition TEXT NOT NULL, digest TEXT NOT NULL)')
  const get = db.prepare('SELECT digest FROM showcase_queries WHERE k=? AND partition=?')
  const put = db.prepare('INSERT INTO showcase_queries VALUES(?,?,?) ON CONFLICT(k) DO NOTHING')
  async function lookup(key:string):Promise<SubmitResult> {
    const sha = get.get(key,partition)?.digest
    if (sha==='denied') return {kind:'not-started',reason:'本次渲染未获批准，未发送。'}
    if (typeof sha!=='string') return pending()
    try { return decode(await remote.lookup(caller,key,sha)) } catch { return pending() }
  }
  return {
    lookup,
    async submit(req) {
      if (req.scope.owner!==owner || req.scope.project!==project) return pending()
      const {sourceSha,page,key:requestKey} = req
      const image = Buffer.from(req.input)
      const grant = await remote.prepare({...req,scope:{owner,project},input:Buffer.from(image)},caller)
      if (!grant || !grant.token) {
        if (db.isTransaction || !put.run(requestKey,partition,'denied').changes) return pending()
        return {kind:'not-started',reason:'本次渲染未获批准，未发送。'}
      }
      const {model,attempt,maxCostMinor,prompt,token} = grant
      const edit = {projectId:project,sourceSha,page,requestKey,image,model,attempt,maxCostMinor,prompt}
      // Canonical ordering matches gateway-front/showcase-dispatch.scopeHash.
      const sha = hash(JSON.stringify([tenantId,instanceId,actorId,project,sourceSha,hash(image),hash(prompt),
        model,page,attempt,requestKey,maxCostMinor]))
      if (db.isTransaction) throw new Error('showcase query requires autocommit')
      if (!put.run(requestKey,partition,sha).changes)
        return get.get(requestKey,partition)?.digest===sha ? lookup(requestKey) : pending()
      try {
        const res = await remote.submit(caller,edit,token)
        return res.requestSha===sha ? decode(res.receipt) : pending()
      } catch { return pending() }
    },
  }
}
