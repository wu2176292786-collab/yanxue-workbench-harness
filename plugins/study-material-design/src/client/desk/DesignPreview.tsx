import type {ReactNode} from 'react'
import {useDesk} from './context.tsx'
import type {DeskDoc} from './api.ts'
import {current, designAvailable, itemSize, type DeskItem, type Design} from './items.ts'
import {layout, lineHeight} from './layout.ts'
import {Scenery} from './Scenery.tsx'

type Artwork = {item:DeskItem; design:Design; assets:DeskDoc['assets']; children?:ReactNode}
export function DesignSvg({item,design,assets,children}: Artwork) {
  const {width,height,boxes} = layout(item,design)
  const url = (ref:Design['background']) => ref && assets.find(a=>a.id===ref.id && a.ownerId===ref.ownerId && a.version===ref.version)?.url
  const background = url(design.background)
  const logo = url(design.logo ?? null)
  if ((design.background && !background) || (design.logo && !logo)) throw Error('素材失效，无法绘制')
  return <svg xmlns="http://www.w3.org/2000/svg" viewBox={'0 0 '+width+' '+height} width="100%" height="100%"
    aria-label={design.title || item.name} role="img" style={{display:'block'}}>
    <Scenery format={item.materialId} template={design.template ?? 'ridge'} width={width} height={height} url={background || undefined}/>
    {boxes.map(({layer,lines,style,x,left,top})=>layer==='logo' ?
      <image key={layer} href={logo!} x={left} y={top} width={style.size} height={style.size} preserveAspectRatio="xMidYMid meet"/> :
      <g key={layer} fill={style.color} textAnchor={({left:'start',center:'middle',right:'end'} as const)[style.align]}
        fontFamily={style.font==='serif' ? 'Songti SC, STSong, SimSun, serif' : 'PingFang SC, Microsoft YaHei, sans-serif'}
        fontWeight={layer==='title'?800:600} fontSize={style.size}>
        {lines.map((line,i)=><text key={i} x={x} y={top+style.size*(.94+i*lineHeight)}
          textLength={line.width} lengthAdjust="spacingAndGlyphs" xmlSpace="preserve">{line.text}</text>)}
      </g>)}
    {children}
  </svg>
}

export function DesignPreview({item,design=current(item).design,children}: {item:DeskItem;design?:Design; children?:ReactNode}) {
  const {doc} = useDesk()
  const size = itemSize(item)
  if (current(item).blocked || !designAvailable(doc,design)) return <span>素材失效，无法预览</span>
  return <span className="md-art" style={{aspectRatio: size.w+'/'+size.h}}>
    <DesignSvg item={item} design={design} assets={doc.assets}>{children}</DesignSvg>
  </span>
}
