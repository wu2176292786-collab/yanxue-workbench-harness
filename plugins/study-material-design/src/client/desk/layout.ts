import { itemSize, type DeskItem, type Design, type ElementLayer, type LayerStyle } from './items.ts'

export type Layer = ElementLayer | 'background'
export type TemplateId = NonNullable<Design['template']>
export const layerNames: Record<Layer,string> = {
  title:'主标题', activity:'活动名', date:'日期', logo:'标识', background:'底图'
}
export const templates = [
  {id:'ridge', name:'听山观水', theme:'自然', materials:['poster']},
  {id:'orbit', name:'星夜漫游', theme:'科学', materials:['poster']},
  {id:'folio', name:'古城拾影', theme:'人文', materials:['poster']},
] satisfies {id:TemplateId; name:string; theme:string; materials:string[]}[]

function style(x:number, y:number, size:number, color:string, align:LayerStyle['align']='left', font:LayerStyle['font']='sans'): LayerStyle {
  return {x,y,size,color,align,font}
}
const defaults: Record<TemplateId,Record<ElementLayer, LayerStyle>> = {
  ridge: {
    title:style(8,15,130,'#0b4561','left','serif'), activity:style(8,7,38,'#137879'),
    date:style(8,39,42,'#0b4561'), logo:style(92,6,110,'#0b4561','right')
  },
  orbit: {
    title:style(50,62,104,'#fff2d0','center'), activity:style(50,55,35,'#fcb650','center'),
    date:style(50,86,37,'#fff2d0','center'), logo:style(8,6,110,'#fff2d0')
  },
  folio: {
    title:style(50,10,107,'#fff0cd','center','serif'), activity:style(50,80,47,'#fff0cd','center'),
    date:style(50,87,35,'#fff0cd','center'), logo:style(90,68,116,'#fff0cd','right')
  }
}

export function styleOf(design: Design, layer: ElementLayer) {
  return design.styles?.[layer] ?? defaults[design.template ?? 'ridge'][layer]
}
export function changeStyle(design: Design, layer: ElementLayer, patch: Partial<LayerStyle>): Design {
  return {...design, styles:{...design.styles,[layer]:{...styleOf(design,layer), ...patch}}}
}
export function alignLayer(design:Design, layer:ElementLayer, align:LayerStyle['align']) {
  return changeStyle(design,layer,{align,x:{left:8,center:50,right:92}[align]})
}
export function switchTemplate(design:Design, template:TemplateId): Design {
  return {...design,template,styles:{}}
}

// 使用相同的行宽排版、测边和绘制 SVG，避免预览、导出随运行环境字体度量改变断行。
const segmenter = new Intl.Segmenter('zh',{granularity:'grapheme'})
function wrap(text:string, size:number, maxWidth:number) {
  const lines: {text:string; width:number}[] = []
  let line = {text:'',width:0}
  for (const {segment} of segmenter.segment(text)) {
    const width = size * (/^[ -~]$/.test(segment) ? 0.58 : 1)
    if (segment==='\n' || (line.text && line.width + width > maxWidth)) {
      lines.push(line)
      line = {text:'',width:0}
      if (segment==='\n') continue
    }
    line.text += segment
    line.width += width
  }
  lines.push(line)
  return lines
}

export const lineHeight = 1.17
export function layout(item:DeskItem, design:Design) {
  const {w,h} = itemSize(item)
  const unit = 1000 / Math.min(w,h)
  const width = w * unit, height = h * unit
  const margin = 50
  const boxes = (['title','activity','date','logo'] as const).flatMap(layer => {
    if (!design[layer]) return []
    const style = styleOf(design,layer)
    const {size,align} = style
    const lines = layer==='logo' ? [] : wrap(design[layer]!, size, width * .84)
    const boxWidth = lines.length ? Math.max(...lines.map(l=>l.width)) : size
    const boxHeight = lines.length ? size * lineHeight * lines.length : size
    const x = width * style.x / 100
    const top = height * style.y / 100
    const left = x - boxWidth * {left:0,center:.5,right:1}[align]
    const overflow = left < margin || top < margin || left + boxWidth > width-margin || top + boxHeight > height-margin
    return [{layer,style,x,left,top,width:boxWidth,height:boxHeight,lines,overflow}]
  })
  return {width,height,margin,boxes}
}
