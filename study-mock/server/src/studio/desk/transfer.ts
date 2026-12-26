import {printed} from './pictureText.ts'
import { paletteOf } from './palette.ts'
import { current, type Design, type DeskItem } from './items.ts'
import { changeStyle, styleOf } from './layout.ts'

export const textLayers = ['title','subtitle','body','activity','date'] as const
export const fields = ['palette','font','logo','title'] as const
export type Field = typeof fields[number]

// 预览和写入均从目标版式起算，保留其自定义位置、字号及原底图。
export function transfer(item:DeskItem, source:Design, chosen:Field[]) {
  const before = current(item).design
  let next = before
  const palette = chosen.includes('palette')
  if (palette && source.coast!==undefined && before.coast!==source.coast && !before.background)
    next={...next,template:'ridge',coast:source.coast}
  if (palette && source.illustration && !before.background && before.illustration!==source.illustration) {
    const {coast,sceneless,...rest}=next
    next={...rest,illustration:source.illustration}
  }
  const colors=paletteOf(source)
  const previous=paletteOf(before)
  if (palette && colors.some((color,i)=>color!==previous[i])) next = {...next,palette:colors}
  // 活动名可能包含学校和项目绑定，只允许显式同步主标题。
  if (chosen.includes('title') && !printed(before,'title') && source.title && before.title !== source.title) next = {...next,title:source.title}
  const logo = source.logo
  if (logo && chosen.includes('logo') && (before.logo?.id !== logo.id ||
      before.logo.ownerId !== logo.ownerId || before.logo.version !== logo.version)) next = {...next,logo}
  for (const layer of textLayers) {
    if (!next[layer]||printed(next,layer)) continue
    const from = styleOf(source,layer)
    const old = styleOf(before,layer,item)
    const base = styleOf(next,layer,item)
    const color = palette ? from.color : old.color
    const font = chosen.includes('font') ? from.font : old.font
    if (base.color !== color || base.font !== font) next = changeStyle(next,layer,{color,font},item)
  }
  return next
}
