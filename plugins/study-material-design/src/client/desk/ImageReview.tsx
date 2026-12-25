import {useState} from 'react'
import {current, findAsset, itemLabel, type AssetRef, type DeskItem} from './items.ts'
import {useDesk} from './context.tsx'

const layers=['background','logo'] as const
type Checked=Partial<Record<typeof layers[number],AssetRef>>

// 仅在当前下载窗口内保留用户勾选。重新读取的稿件使用新对象，不继承旧确认。
export function useImageReview() {
  const {doc}=useDesk()
  const [checked,setChecked]=useState(new Map<DeskItem,Checked>())
  function pending(item:DeskItem) {
    const {design}=current(item)
    return layers.some(key=>design[key] && checked.get(item)?.[key]!==design[key])
  }
  function payload(item:DeskItem) {
    const refs=checked.get(item)
    return refs && {itemId:item.id,version:current(item).version,...refs}
  }
  function controls(item:DeskItem,disabled:boolean) {
    const {version,design}=current(item)
    if (!design.background && !design.logo) return null
    return <div>
      <small>图片内容未经自动识别。请逐张核对第 {version} 版的图片文字、隐私和对外使用授权。</small>
      {layers.map(key=>{
        const ref=design[key]
        if (!ref) return null
        const label=key==='logo'?'标识':'底图'
        const asset=findAsset(doc,ref)
        return <div key={key} className="md-tools">
          {asset && <a href={asset.url} target="_blank" rel="noreferrer">查看{label}原图</a>}
          <label style={{display:'flex',gap:4,alignItems:'center'}}>
            <input type="checkbox" disabled={disabled || !asset} checked={checked.get(item)?.[key]===ref}
              onChange={event=>{
                const value=event.target.checked?ref:undefined
                setChecked(prev=>new Map(prev).set(item,{...prev.get(item),[key]:value}))
              }}/>
            已人工核对{label}，确认无禁出信息且可对外使用（{itemLabel(item)}）
          </label>
        </div>
      })}
    </div>
  }
  return {pending,payload,controls,reset:()=>setChecked(new Map())}
}
