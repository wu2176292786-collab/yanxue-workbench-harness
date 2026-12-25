import {useDesk} from './context.tsx'
import {current, dimensions, itemLabel, statuses, type DeskItem} from './items.ts'
import type {Draft} from './useDraft.ts'

export function DeliveryList({rows,active,changes,select,disabled}:{
  rows:DeskItem[];active:DeskItem;changes:Draft['changes'];select(id:string):void;disabled:boolean
}) {
  const {doc,intent}=useDesk()
  const review=intent==='review'
  const title=review?'审稿清单':'交付清单'
  return <section className="md-ledger" aria-label={title}>
    <h2>{title}</h2>
    <p>{review?'选中物料后，打开「版本与审稿」核对本版样张和意见。':'审稿包仅供核对，定稿清单仅列已确认且有效的终稿。'}</p>
    {rows.map(item=>{
      const version=current(item)
      const note=changes[item.id]?'有未保存修改':!version.version?'请先保存首版':version.blocked?'素材不可用':
        item.status==='locked' && !doc.effectiveFinalIds?.includes(item.id)?'终稿待复核':statuses[item.status]
      return <button type="button" key={item.id} aria-pressed={active===item}
        onClick={()=>select(item.id)} disabled={disabled}>
        <strong>{itemLabel(item)}</strong>
        <span>{dimensions(item)} · {item.quantity} 份</span>
        <span>第 {version.version} 版 · {note}</span>
      </button>
    })}
    {!rows.length && <p>当前筛选没有物料，请切换筛选范围</p>}
  </section>
}
