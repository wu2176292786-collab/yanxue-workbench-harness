import {useState} from 'react'
import {useDesk} from './context.tsx'
import {dimensions, itemSize, type DeskItem, type Design} from './items.ts'
import {layout, layerNames, templates} from './layout.ts'
import {sizeOptions} from './formats.ts'
import {DesignPreview} from './DesignPreview.tsx'

function PageProof({item,design}:{item:DeskItem;design:Design}) {
  const {width,height,margin,boxes} = layout(item,design)
  const outside = boxes.filter(box=>box.overflow).map(box=>layerNames[box.layer])
  return <div>
    <DesignPreview item={item} design={design}>
      <rect x={margin} y={margin} width={width-2*margin} height={height-2*margin}
        stroke="#ff5278" strokeWidth={5} strokeDasharray="16 9" fill="none"/>
    </DesignPreview>
    <small>{dimensions(item)}</small>
    {!!outside.length && <small role="alert">{outside.join('、')}超出安全线</small>}
  </div>
}

type Props = {item:DeskItem;design:Design;disabled:boolean;copy(sizeIndex:number):void}

export function PageProperties({item,design,disabled,copy}:Props) {
  const {doc}=useDesk()
  const [sizeIndex,select] = useState(item.sizeIndex)
  const {w,h,unit}=itemSize(item)
  const template = templates.find(t=>t.id===(design.template ?? 'ridge'))
  const bleed = item.materialId==='banner' && unit==='cm' &&
    ((w===800 && h===70) || (doc.longBanner && w===1200 && h===100)) ? '四边各 3 mm' : '待核实'
  const options = sizeOptions(item.materialId,doc.longBanner)
  return <details>
    <summary>页面属性</summary>
    <small>成品 {dimensions(item)} · {w>h?'横向':'竖向'} · {item.quantity} 份</small>
    <small>模板 {template?.name ?? '待核实'} · 出血 {bleed}</small>
    {doc.access.canWrite && options.length>1 && <>
      <label>更改规格
        <select value={sizeIndex} onChange={e=>select(Number(e.target.value))}>
          {options.map(({index,label})=><option key={index} value={index}>{label}</option>)}
        </select>
      </label>
      {sizeIndex!==item.sizeIndex && <fieldset className="md-properties">
        <legend>裁切与排版预览</legend>
        <div className="md-thumbs">
          <PageProof item={item} design={design}/>
          <PageProof item={{...item,sizeIndex}} design={design}/>
        </div>
        <small>请核对四边裁切和虚线内的排版。原件不变，副本需独立审稿。</small>
        <button type="button" disabled={disabled} onClick={()=>copy(sizeIndex)}>按新规格创建副本</button>
      </fieldset>}
    </>}
  </details>
}
