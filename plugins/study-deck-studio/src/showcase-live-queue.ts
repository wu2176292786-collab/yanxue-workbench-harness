import { ShowcaseError, type createShowcaseBackend } from './showcase-jobs.ts'

type Store=ReturnType<typeof createShowcaseBackend>
type Job=ReturnType<Store['status']>
type Page=Job['pages'][number]

/** Work is driven only by persisted intents. A GET does not create an intent, and the
 * browser does not own retries or the lifetime of a job. Unresolved charges occupy slots. */
export function createLiveQueue(db:Store, owner:string, options:{
  permitted:()=>Promise<boolean>
  current:(job:Job,page:Page)=>Promise<boolean>
  receiptKey:(key:string)=>string
}) {
  const active=new Map<string,Promise<void>>()
  const lookups=new Map<string,Promise<void>>()
  const backoff=new Map<string,{due:number;delay:number}>()
  let timer:NodeJS.Timeout|undefined, closed=false

  async function run(job:Job,p:Page) {
    try {
      const pin=await db.prepareForApproval(job.scope,job.id,p.number,p.attempt,p.decisionVersion??0)
      // Re-fetch project, artifact and exact file *after* potentially slow Office conversion.
      if(closed)return
      if(!await options.permitted() || !await options.current(job,p)) {
        db.pauseLive(job.scope,job.id)
        return
      }
      if(!closed)await db.dispatchConfirmed(job.scope,pin,{...p.intent!,key:options.receiptKey(pin.requestKey)})
    } catch(err) {
      // A stale or competing worker is already fenced in SQLite; local render failures
      // have their own retryable state. Never turn a failed server check into a new submit.
      if(err instanceof ShowcaseError &&
         ['source_render_failed','stale_decision','live_busy','approval_unavailable'].includes(err.code))return
      db.pauseLive(job.scope,job.id)
    }
  }

  function later(ms:number) {
    if(closed)return
    clearTimeout(timer)
    timer=setTimeout(pump,ms)
    timer.unref()
  }
  function pump() {
    if(closed)return
    clearTimeout(timer)
    try {
      const slots=new Set(active.keys())
      const jobs=db.liveJobs(owner)
      let wake=Infinity
      const pending=new Set<string>()
      for(const j of jobs)for(const p of j.pages) {
        if(!p.receiptKey || !['submitted','uncertain'].includes(p.state))continue
        const key=j.id+':'+p.number
        slots.add(key)
        pending.add(p.receiptKey)
        if(active.has(key)||lookups.has(key))continue
        const previous=backoff.get(p.receiptKey)
        const wait=(previous?.due??0)-Date.now()
        if(wait>0){wake=Math.min(wake,wait);continue}
        // Read-only recovery. The original receipt key survives instance/key rotation.
        const delay=Math.min(60_000,(previous?.delay??2_500)*2)
        const receipt=p.receiptKey
        const work=db.reconcile(j.scope,j.id,p.number).then(()=>{},()=>{}).finally(()=>{
          backoff.set(receipt,{due:Date.now()+delay,delay})
          lookups.delete(key)
          later(0)
        })
        lookups.set(key,work)
      }
      for(const key of backoff.keys())if(!pending.has(key))backoff.delete(key)
      for(const j of jobs)for(const p of j.pages) {
        if(!p.intent || slots.size>=2)continue
        const key=j.id+':'+p.number
        if(slots.has(key))continue
        const wait=p.state==='preparing'?(p.lease??0)+1-Date.now():0
        if(wait>0){wake=Math.min(wake,wait);continue}
        slots.add(key)
        const work=run(j,p).catch(()=>{}).finally(()=>{active.delete(key);later(0)})
        active.set(key,work)
      }
      if(wake!==Infinity)later(wake)
    } catch {
      // Retry local database reads only, never a provider request.
      later(5_000)
    }
  }
  later(0)
  return {
    pump,
    isActive:(key:string)=>active.has(key),
    async close(){
      closed=true
      clearTimeout(timer)
      await Promise.allSettled([...active.values(),...lookups.values()])
    },
  }
}
