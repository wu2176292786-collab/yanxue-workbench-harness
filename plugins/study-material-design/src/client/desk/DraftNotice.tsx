import type { Draft } from './useDraft.ts'
import { current, itemLabel, type DeskItem } from './items.ts'

export function DraftNotice({item,draft,choose}:{item:DeskItem;draft:Draft;choose(item:DeskItem):void}) {
  const {local,conflict,saving} = draft
  if (!local) return null
  const head = current(item)
  return <div className="md-tools" style={{overflowWrap:'anywhere'}}>
    <span role="status">{itemLabel(item)} · {local.stored?'本机暂存，尚未同步':'本机存储不可用，修改仅在本页，请勿关闭'}</span>
    {conflict && <>
      <span>项目稿（第 {head.version} 版）「{head.design.title || '无标题'}」</span>
      <span>本机稿（基于第 {local.version} 版）「{local.design.title || '无标题'}」</span>
      <button type="button" disabled={saving} className="md-primary" onClick={async()=>{
        const copy = await draft.copy()
        if (copy) choose(copy)
      }}>另存为副本</button>
      <button type="button" disabled={saving} onClick={()=>{
        if (window.confirm('放弃本机修改，使用项目稿？')) draft.discard()
      }}>使用项目稿</button>
    </>}
  </div>
}
