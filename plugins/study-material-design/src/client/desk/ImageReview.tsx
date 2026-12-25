import {useState} from 'react'
import {current, deliveryKey, findAsset, itemLabel, type AssetRef, type DeskItem} from './items.ts'
import {useDesk} from './context.tsx'

const layers=['background','logo'] as const
type Checked=Partial<Record<typeof layers[number],AssetRef>>

// 只在当前窗口内按交付内容保留勾选。
export function useImageReview() {
  const {doc}=useDesk()
  const [checked,setChecked]=useState(new Map<string,Checked>())
  const [text,setText]=useState(new Set<string>())
  const id=(item:DeskItem)=>deliveryKey(doc,item)
  const needsReview=(item:DeskItem)=>doc.proofs?.[item.id]?.issues.some(i=>i.code==='text-privacy')
  function pending(item:DeskItem) {
    const {design}=current(item)
    return (needsReview(item) && !text.has(id(item))) || layers.some(key=>design[key] && !checked.get(id(item))?.[key])
  }
  function payload(item:DeskItem) {
    const refs=checked.get(id(item))
    const target={itemId:item.id,version:current(item).version}
    return {reviewedImages:refs && {...target,...refs},reviewedText:text.has(id(item))?target:undefined}
  }
  function controls(item:DeskItem,disabled:boolean) {
    const {version,design}=current(item)
    if (!design.background && !design.logo && !needsReview(item)) return null
    return <div>
      {needsReview(item) && <label style={{display:'flex',gap:4,alignItems:'center'}}>
        <input type="checkbox" disabled={disabled} checked={text.has(id(item))} onChange={e=>{
          const next=new Set(text)
          if (e.target.checked) next.add(id(item))
          else next.delete(id(item))
          setText(next)
        }}/>
        已人工核对文字，确认无个人资料和内部信息（{itemLabel(item)} 第 {version} 版）
      </label>}
      {(design.background || design.logo) && <small>图片内容未经自动识别。请逐张核对第 {version} 版的图片文字、隐私和对外使用授权。</small>}
      {layers.map(key=>{
        const ref=design[key]
        if (!ref) return null
        const label=key==='logo'?'标识':'底图'
        const asset=findAsset(doc,ref)
        return <div key={key} className="md-tools">
          {asset && <a href={asset.url} target="_blank" rel="noreferrer">查看{label}原图</a>}
          <label style={{display:'flex',gap:4,alignItems:'center'}}>
            <input type="checkbox" disabled={disabled || !asset} checked={!!checked.get(id(item))?.[key]}
              onChange={event=>{
                const value=event.target.checked?ref:undefined
                setChecked(prev=>new Map(prev).set(id(item),{...prev.get(id(item)),[key]:value}))
              }}/>
            已人工核对{label}，确认无禁出信息且可对外使用（{itemLabel(item)}）
          </label>
        </div>
      })}
    </div>
  }
  return {pending,payload,controls,reset:()=>{setChecked(new Map());setText(new Set())}}
}
