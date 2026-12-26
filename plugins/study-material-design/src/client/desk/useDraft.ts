import { useEffect, useRef, useState } from 'react'
import { ApiError } from '../pages/api.ts'
import { useDesk } from './context.tsx'
import { cache, canonical, forget, readable, recover, type Change } from './draftRecovery.ts'
import { current, editable, items, type Design, type DeskItem } from './items.ts'

export function useDraft(item?: DeskItem) {
  const {doc, run, reload} = useDesk()
  const [pending,setPending] = useState(()=>recover(doc))
  const latest = useRef(pending)
  const [saving,setSaving] = useState(false)
  const inflight = useRef(false)
  const [error,setError] = useState('')
  const change = (id:string, value?:Change) => {
    const next = {...latest.current}
    if (value) next[id] = value
    else delete next[id]
    latest.current = next
    setPending(next)
  }
  const all = items(doc)
  const changes:Record<string,Change> = {}
  for (const i of all) {
    const entry = pending[i.id]
    if (entry && readable(doc,i,entry)) changes[i.id] = entry
  }
  const local = item && changes[item.id]
  const version = item && current(item)
  const blocked = !!(item && pending[item.id] && !local && doc.access.canWrite)
  const design = blocked || version?.blocked ? undefined : local?.design ?? version?.design
  const conflict = !!(local && item && (local.version!==version?.version || !editable(item)))
  const disabled = !item || !editable(item) || !doc.access.canWrite || !design
  const update = (next: Design) => {
    if (disabled) return
    setError('')
    const held = latest.current[item.id]
    const base = held?.version ?? current(item).version
    // 改回与已保存版本相同的内容时撤下暂存，不再生成一个内容相同的版本。
    if (base===current(item).version && base>0 && !inflight.current && canonical(next)===canonical(current(item).design)) {
      if (held) { forget(doc,item.id,held); change(item.id) }
      return
    }
    change(item.id,cache(doc,item.id,{version:base,design:next,stored:false,due:Date.now()+1300}))
  }

  const submit = async (target:DeskItem,copy=false) => {
    const id = target.id
    const sent = latest.current[id]
    const head = current(target)
    if (inflight.current || !doc.access.canWrite || head.blocked || (sent && !readable(doc,target,sent))) return
    if (!copy && (!editable(target) || (sent && sent.version!==head.version))) return
    inflight.current = true
    setSaving(true)
    setError('')
    try {
      const next = await run(copy?'copyDraft':'saveDraft', {
        expectedActorId:doc.access.actorId,itemId:id,version:sent?.version ?? head.version,design:sent?.design ?? head.design,
      })
      const saved = copy ? items(next).at(-1)! : items(next).find(i=>i.id===id)!
      const newer = latest.current[id]
      if (newer && newer!==sent) {
        // 请求在途时允许继续输入，后续修改衔接本次回执的确切版本。
        const rebased = cache(next,saved.id,{...newer,version:current(saved).version})
        change(saved.id,rebased)
        if (copy) { forget(doc,id,newer); change(id) }
      } else if (sent) {
        forget(doc,id,sent)
        change(id)
      }
      return saved
    } catch (err) {
      const message = '保存失败，'+(err instanceof Error ? err.message : '请重试')
      const remaining = latest.current[id]
      if (remaining) change(id,{...remaining,due:undefined,failure:message})
      else setError(message)
      if (err instanceof ApiError && err.status===409) await reload().catch(()=>{})
    } finally {
      inflight.current = false
      setSaving(false)
    }
  }
  // 同项目多件按停笔顺序串行写入，避免彼此争用项目版本号。
  useEffect(()=>{
    if (saving) return
    const queued = all.filter(i=>editable(i) && changes[i.id]?.due && changes[i.id].version===current(i).version)
      .sort((a,b)=>changes[a.id].due!-changes[b.id].due!)[0]
    if (!queued) return
    const timer = window.setTimeout(()=>void submit(queued),Math.max(0,changes[queued.id].due!-Date.now()))
    return ()=>window.clearTimeout(timer)
  })
  useEffect(()=>{
    const reconnect = () => { void reload().catch(()=>{}) }
    const leave = (event:BeforeUnloadEvent) => {
      if (Object.values(latest.current).some(c=>!c.stored)) { event.preventDefault(); event.returnValue = true }
    }
    window.addEventListener('online',reconnect)
    window.addEventListener('beforeunload',leave)
    return ()=>{
      window.removeEventListener('online',reconnect)
      window.removeEventListener('beforeunload',leave)
    }
  },[reload])
  const discard = () => {
    if (!item || saving) return
    const entry = latest.current[item.id]
    if (entry) { forget(doc,item.id,entry); change(item.id) }
  }
  return {design, disabled, update, save:()=>item && submit(item), saving,
    error:local?.failure || error, dirty:!!local, changes, clearError:()=>setError(''),
    local,conflict,discard,copy:()=>item && local && submit(item,true)}
}
export type Draft = ReturnType<typeof useDraft>
