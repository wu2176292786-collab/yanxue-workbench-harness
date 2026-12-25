import {memo,useEffect,useState} from 'react'
import {DesignSvg} from '../DesignPreview.tsx'
import {useDesk} from '../context.tsx'
import {findAsset} from '../items.ts'
import {candidate} from './model.ts'
import {bounds,position} from './geometry.ts'
import {material,type Card,type Changes,type Source} from './model.ts'

function LocalPicture({file}:{file:File}) {
  const [src,set]=useState<string>()
  useEffect(()=>{
    const url=URL.createObjectURL(file)
    set(url)
    return ()=>URL.revokeObjectURL(url)
  },[file])
  return src?<image href={src} width="100%" height="100%"/>:null
}
function Picture({source,changes,w,h}:{source:Source;changes:Changes;w:number;h:number}){
  const {doc}=useDesk()
  switch(source.kind){
    case 'item':{
      const ref=material(doc,source,changes)
      if(ref)return <DesignSvg item={ref.item} design={ref.design} assets={doc.assets}/>
      break
    }
    case 'candidate':{
      const data=candidate(doc,source.task)
      if(data)return <image href={data.url} width="100%" height="100%"/>
      break
    }
    case 'asset':{
      const asset=findAsset(doc,source.ref)
      if(asset)return <image href={asset.url} width="100%" height="100%"/>
      break
    }
    case 'photo':return <LocalPicture file={source.file}/>
    case 'text':{
      const lines=source.value.split('\n')
      return <text fill={source.color} fontSize={h/(lines.length*1.36)} fontFamily="PingFang SC,Microsoft YaHei,sans-serif" fontWeight="650">
        {lines.map((line,i)=><tspan key={i} x={0} y={h*(i+.8)/lines.length}>{line}</tspan>)}
      </text>
    }
    case 'frame':{
      const view=position(bounds(source.layers),{w,h},source.fit,source.offset)
      return <>
        <rect width={w} height={h} fill={source.paper}/>
        <g transform={'translate('+view.x+' '+view.y+') scale('+view.scale+')'}>
          {source.layers.map(c=><svg key={c.id} x={c.x} y={c.y} width={c.w} height={c.h} overflow="hidden" viewBox={'0 0 '+c.w+' '+c.h}>
            <Picture {...c} changes={changes}/>
          </svg>)}
        </g>
      </>
    }
  }
  return <><rect fill="#e3e9ec" width={w} height={h}/>
    <text fontSize={Math.min(w/10,h/2)} x={w/2} y={h*.54} textAnchor="middle" fill="#4c6770">素材不可用</text></>
}

// 拖动只更新外层位置，避免逐帧重画海报插图。
export const SheetArt=memo(function SheetArt({card,changes}:{card:Card;changes:Changes}){
  return <svg xmlns="http://www.w3.org/2000/svg" aria-hidden="true" className="wb-art" viewBox={'0 0 '+card.w+' '+card.h}
    width="100%" height="100%" overflow="hidden">
    <Picture {...card} changes={changes}/>
  </svg>
})
