import {createElement, type ReactNode} from 'react'
import {useDesk} from './context.tsx'
import type {DeskDoc} from './api.ts'
import {current, designAvailable, itemSize, type DeskItem, type Design} from './items.ts'
import {artwork, type Graphic} from './artwork.ts'

export function node(graphic:Graphic|string):ReactNode {
  return typeof graphic==='string' ? graphic : createElement(graphic.tag, graphic.attrs, ...graphic.children.map(node))
}

type Artwork = {glyphs?:DeskDoc['glyphs']; item:DeskItem; design:Design; assets:DeskDoc['assets']; children?:ReactNode}
export function DesignSvg({glyphs,item,design,assets,children}: Artwork) {
  const {doc}=useDesk()
  const {width,height,root} = artwork(item,design,ref=>{
    const asset = assets.find(a=>a.id===ref.id && a.ownerId===ref.ownerId && a.version===ref.version)
    if (!asset) throw Error('素材失效，无法绘制')
    return asset.url
  },glyphs ?? doc.glyphs)
  return <svg xmlns="http://www.w3.org/2000/svg" viewBox={'0 0 '+width+' '+height} width="100%" height="100%"
    aria-label={design.title || item.name} role="img" style={{display:'block'}}>
    {node(root)}
    {children}
  </svg>
}

export function DesignPreview({glyphs,item,design=current(item).design,children}: {glyphs?:DeskDoc['glyphs'];item:DeskItem;design?:Design; children?:ReactNode}) {
  const {doc} = useDesk()
  const size = itemSize(item)
  if (current(item).blocked || !designAvailable(doc,design)) return <span>素材失效，无法预览</span>
  return <span className="md-art" style={{aspectRatio: size.w+'/'+size.h}}>
    <DesignSvg glyphs={glyphs} item={item} design={design} assets={doc.assets}>{children}</DesignSvg>
  </span>
}
