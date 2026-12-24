import { useDesk } from './context.tsx'
import { current, dimensions, itemLabel, findAsset, statuses, type DeskItem } from './items.ts'
import type { Draft } from './useDraft.ts'
import { DesignPreview } from './DesignPreview.tsx'

export function DesignEditor({item, draft, remove}: {item: DeskItem; draft: Draft; remove(): void}) {
  const {doc} = useDesk()
  const {design, disabled, saving, error, dirty, save, update} = draft
  const version = current(item)
  const asset = design && findAsset(doc, design.background)
  if (!design) return <p role="alert">素材已变更或失去使用权限，暂时无法查看此稿。</p>
  return <>
    <div className="md-artboard"><DesignPreview item={item} design={design}/></div>
    <section className="md-inspector">
      <strong>{itemLabel(item)}</strong>
      <small>{dimensions(item)} · {statuses[item.status]}</small>
      <label>主标题<input disabled={disabled} maxLength={200} value={design.title}
        onChange={e=>update({...design, title:e.target.value})} placeholder="填写海报标题"/></label>
      <label>底图<select aria-label="底图" disabled={disabled} value={asset?.id ?? ''}
        onChange={e=>{
          const selected = doc.assets.find(a => a.id === e.target.value)
          const background = selected ? {id:selected.id, ownerId:selected.ownerId, version:selected.version} : null
          update({...design, background})
        }}>
        <option value="">纯色背景</option>
        {doc.assets.map(a=><option value={a.id} key={a.id}>{a.filename}</option>)}
      </select></label>
      {asset && <details><summary>素材来源 · {asset.filename}</summary>
        <small>所有者　{asset.ownerId}<br/>版本　{asset.version}</small>
      </details>}
      {!doc.assets.length && <small>本项目暂无可用图片，可先保存标题。</small>}
      <button type="button" className="md-primary" disabled={disabled || (!dirty && version.version>0)}
        onClick={()=>void save()}>保存草稿</button>
      {error ? <span role="alert">{error}</span> : <small role="status">
        {saving ? '正在保存…' : dirty ? '有未保存修改' : version.version ? '已保存 · 第 ' + version.version + ' 版' : '尚未保存草稿'}
      </small>}
      {!disabled && <button type="button" onClick={remove}>{version.version ? '移除此件' : '撤销新增'}</button>}
    </section>
  </>
}
