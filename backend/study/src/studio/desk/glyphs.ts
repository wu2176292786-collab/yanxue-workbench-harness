import {join} from 'node:path'
import {Resvg} from '@resvg/resvg-js'
import {HttpError} from '../../errors.ts'
import {FONT_REGISTRY,fontFilesDir} from '../compositor/fonts.ts'
import {layout} from './layout.ts'
import type {DeskItem,Design} from './items.ts'
import type {Glyphs} from './artwork.ts'

const cache={sans:new Map<string,string>(),serif:new Map<string,string>()}
const fonts={sans:'sans-bold',serif:'kai'}
type Font=keyof Glyphs

// 只缓存字库里的单字轮廓，不缓存项目或整行内容。每种字体一次排出所有未缓存的字。
function load(font:Font,chars:Set<string>) {
  const known=cache[font]
  const needed=[...chars].filter(c=>!known.has(c))
  if (!needed.length) return
  const def=FONT_REGISTRY.find(f=>f.key===fonts[font])!
  // 未分配码位用来辨识字体的缺字框。以 100 为字号、原点为基线，避免客户端字体回退和字重合成。
  const text=['\u{10ffff}',...needed].map((c,i)=>'<text id="g'+i+'" font-size="100">&#'+c.codePointAt(0)+';</text>')
  const svg=new Resvg('<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100">'+text.join('')+'</svg>',
    {font:{loadSystemFonts:false,fontFiles:[join(fontFilesDir(),def.file)],defaultFontFamily:def.family}})
  const outlines=new Map<number,string>()
  for(const [,index,path] of svg.toString().matchAll(/<g id="g(\d+)">\s*<path [^>]* d="([^"]+)"/g))
    outlines.set(Number(index),path!.replace(/\.([0-9]{2})[0-9]+/g,'.$1'))
  if (known.size+needed.length>4096) known.clear()
  needed.forEach((char,i)=>{
    const d=outlines.get(i+1)
    known.set(char,d && d!==outlines.get(0) ? d : '')
  })
}

type Source={item:DeskItem;design:Design}
export function glyphsFor(sources:Source[],strict=true):Glyphs|undefined {
  const chars={sans:new Set<string>(),serif:new Set<string>()}
  const add=(font:Font,value:string)=>{
    for(const char of value) if(!/\s/u.test(char)) chars[font].add(char)
  }
  for(const {item,design} of sources) {
    if (!item.fixedFonts) continue
    for(const {lines,style} of layout(item,design).boxes) for(const line of lines) {
      add(style.font,line.text)
      // 比较批量换风格时也能预览同一段文字的另一种字体。
      if (!strict) add(style.font==='sans'?'serif':'sans',line.text)
    }
    if (item.materialId==='badge') add('sans','胸牌母版〔姓名〕编号分组_')
    if (item.materialId==='handbook') add('sans','研学手册')
    if (item.materialId==='certificate') add('sans','研学证书〔姓名〕同学参加以下实践活动，完成全部课程特发此证。')
  }
  if (!chars.sans.size && !chars.serif.size) return
  const result:Glyphs={sans:{},serif:{}}
  for(const font of ['sans','serif'] as const) {
    try {load(font,chars[font])} catch {
      if (strict) throw new HttpError(409,'font_unavailable','字库暂不可用，请恢复后重新预览。')
    }
    for(const c of chars[font]) {
      const path=cache[font].get(c)
      if (!path && strict) throw new HttpError(409,'missing_glyph',
        (font==='sans'?'思源黑体':'霞鹜文楷')+'缺少「'+c+'」字形，请调整文字或更换风格后重新预览。')
      if (path) result[font][c]=path
    }
  }
  return result
}
