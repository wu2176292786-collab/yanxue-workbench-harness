import type { DeskDoc } from './api.ts'
import { current, findAsset, items, type AssetRef, type Design, type DeskItem } from './items.ts'

export interface Change {
  version:number
  design:Design
  stored:boolean
  due?:number
  failure?:string
}

const memory = new Map<string,Change>()
const key = (doc:DeskDoc,id:string) => 'desk.draft.v1.'+JSON.stringify([doc.access.actorId,doc.projectId,id])

// 只在拿到本次已授权的项目快照后读取，底图和标识只存引用。
export function readable(doc:DeskDoc,item:DeskItem,change:Change) {
  const base = item.versions.find(v=>v.version===change.version)
  const logo = (change.design as Design & {logo?:AssetRef|null}).logo
  return doc.access.canWrite && base && !base.blocked && !current(item).blocked &&
    (!change.design.background || findAsset(doc,change.design.background)) && (!logo || findAsset(doc,logo))
}

export function recover(doc:DeskDoc) {
  const result:Record<string,Change> = {}
  if (!doc.access.canWrite) return result
  for (const item of items(doc)) {
    const id = key(doc,item.id)
    try {
      const entry:Change = memory.get(id) ?? JSON.parse(localStorage.getItem(id) ?? 'null')
      if (typeof entry?.design?.title !== 'string' || !readable(doc,item,entry)) continue
      result[item.id] = {version:entry.version,design:entry.design,stored:!memory.has(id)}
    } catch { /* 禁止本机存储或数据损坏时，不影响打开已同步版本。 */ }
  }
  return result
}

export function cache(doc:DeskDoc,id:string,change:Change) {
  const name = key(doc,id)
  const {version,design} = change
  try {
    localStorage.setItem(name,JSON.stringify({version,design}))
    memory.delete(name)
    return {...change,stored:true}
  } catch {
    memory.set(name,change)
    return {...change,stored:false}
  }
}

export function forget(doc:DeskDoc,id:string,change:Change) {
  const name = key(doc,id)
  const {version,design} = change
  memory.delete(name)
  try {
    // 另一标签页已写入更新内容时，不清理它的备份。
    if (localStorage.getItem(name)===JSON.stringify({version,design})) localStorage.removeItem(name)
  } catch { /* 后续仍按原始版本核对 */ }
}
