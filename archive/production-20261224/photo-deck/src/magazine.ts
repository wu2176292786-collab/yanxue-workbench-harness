/** Design settings are persisted separately. Only resolved render copies carry an Edition. */
import type { Canvas } from './canvas.ts'
import type { SlideSpec } from './deck-builder.ts'
import { imageSize, photo, scrim, PAGE } from './layouts.ts'
import type { Palette } from './palette.ts'
import { existsSync } from 'node:fs'

type Kind = SlideSpec['kind']
export const layoutsByKind = {
  cover: { horizon: '全景封面', portrait: '竖幅扉页', masthead: '横版刊首', cinema: '光影封面' },
  section: { chapter: '全幅章节', folio: '对开章节', ribbon: '横景序页', inkwell: '深色扉页' },
  split: { feature: '左图精读', window: '右幅留白', vista: '横景三栏', dossier: '纵向索引', night: '深色特写', lead: '标题跨栏' },
  stats: { figures: '通栏数字', atlas: '图文对页', register: '数字清单', signal: '深色大字' },
  timeline: { schedule: '通栏日程', columns: '双列日程', track: '侧栏行程', evening: '深色时间轴' },
  collage: { mosaic: '主图与细节', reverse: '侧页组图', journal: '全宽画廊', diagonal: '交错双景', immersion: '沉浸跨页', contact: '纵向画带' },
  rules: { guide: '横排手册', ledger: '双列细则', spotlight: '深色索引', checklist: '纵列清单' },
  closing: { farewell: '全景尾页', credits: '侧页寄语', endnote: '横幅结语', coda: '深色落款' },
} as const satisfies Record<Kind, Record<string, string>>

export const fontChoices = {
  'SimSun': '宋体', 'Microsoft YaHei': '微软雅黑', 'KaiTi': '楷体', 'SimHei': '黑体',
  'Arial': 'Arial', 'Times New Roman': 'Times New Roman', 'Georgia': 'Georgia', 'Calibri': 'Calibri',
}
type Face = keyof typeof fontChoices
type Fonts = Record<'title' | 'body' | 'latin' | 'number', Face>
const travel: Fonts = { title: 'SimSun', body: 'Microsoft YaHei', latin: 'Arial', number: 'Times New Roman' }
const sans: Fonts = { title: 'Microsoft YaHei', body: 'Microsoft YaHei', latin: 'Arial', number: 'Arial' }
export const editions = {
  travel: { name: '旅行杂志', fonts: travel, palette: { ink: '102E39', paper: 'FFFFFF', card: 'F0F5F6', accent: '096C81', accent2: 'D3542E', text: '142D37', muted: '435F6C', onInk: 'FFFFFF' } },
  business: { name: '商务科技', fonts: { ...sans, number: 'Calibri' }, palette: { ink: '0F2342', paper: 'F7F9FD', card: 'FFFFFF', accent: '1658C5', accent2: '07837C', text: '102747', muted: '425874', onInk: 'FFFFFF' } },
  nature: { name: '自然人文', fonts: { ...travel, title: 'KaiTi', number: 'Georgia' }, palette: { ink: '183D35', paper: 'FAFCF8', card: 'EAF2EA', accent: '237160', accent2: 'B45320', text: '213E32', muted: '4F685F', onInk: 'FFFFFF' } },
  campus: { name: '校园青春', fonts: { ...sans, title: 'SimHei' }, palette: { ink: '19366E', paper: 'FFFFFF', card: 'ECF4FF', accent: '3052CF', accent2: 'D24133', text: '183563', muted: '465B77', onInk: 'FFFFFF' } },
} as const
type Style = keyof typeof editions
export interface Design {
  style: Style | 'classic'
  fonts: Partial<Fonts>
  layouts: Record<number, string>
  frames: boolean
  useTheme: boolean
}
export const classic: Design = { style: 'classic', fonts: {}, layouts: {}, frames: false, useTheme: false }
export const designCatalog = { editions, fontChoices, layoutsByKind }
export function parseDesign(input: unknown, pages: SlideSpec[]): Design | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return
  const { style, fonts, layouts, frames, useTheme } = input as Design
  if (style === 'classic') return { ...classic }
  if (typeof style !== 'string' || !Object.hasOwn(editions, style) || typeof frames !== 'boolean' || typeof useTheme !== 'boolean') return
  if (!fonts || typeof fonts !== 'object' || Array.isArray(fonts) || !layouts || typeof layouts !== 'object' || Array.isArray(layouts)) return
  for (const [key, face] of Object.entries(fonts)) {
    if (!Object.hasOwn(travel, key) || typeof face !== 'string' || !Object.hasOwn(fontChoices, face)) return
    if ((key === 'title' || key === 'body') !== ['SimSun','Microsoft YaHei','KaiTi','SimHei'].includes(face)) return
  }
  for (const [key, id] of Object.entries(layouts)) {
    const page = pages[Number(key)]
    if (!/^(0|[1-9]\d?)$/.test(key) || !page || typeof id !== 'string' || !Object.hasOwn(layoutsByKind[page.kind], id)) return
  }
  return { style, fonts: { ...fonts }, layouts: { ...layouts }, frames, useTheme }
}
export type Focus = { x: number; y: number }
export type Edition = {
  layout: string; style: Style; fonts: Fonts; index: number; total: number
  tint: boolean; frames: boolean; focus: (Focus | undefined)[]
  manual?: Partial<Palette>
}
export function photoPaths(s: SlideSpec): string[] {
  return s.kind === 'collage' ? (s.photos || []) : [s.photo]
}
/** Use small local luminance samples. Flat skies and blank margins carry little detail.
 * Keep the crop close to center when the measurement is ambiguous. */
export function detailCenter(pixels: Uint8Array, w: number, h: number): Focus {
  let mass = 0, mx = 0, my = 0
  for (let y = 1; y < h-1; y++) for (let x = 1; x < w-1; x++) {
    const k = y*w+x
    const a = Math.abs(pixels[k-1]! - pixels[k+1]!) + Math.abs(pixels[k-w]! - pixels[k+w]!)
    const weight = Math.min(150, Math.max(0, a-12))
    mass += weight
    mx += weight * (x+.5)/w
    my += weight * (y+.5)/h
  }
  const center = (v:number) => mass < w*h ? .5 : Math.max(.12, Math.min(.88, .5 + (v/mass-.5)*1.25))
  return { x: center(mx), y: center(my) }
}

// Stable page number, never the offset in a partial preview render.
export function chooseLayout(page: SlideSpec, index: number, style: Style, aspect: number, count: number, focus?: Focus): string {
  const wide = aspect > 1.68, tall = aspect < 1.04 && count
  const tech = style === 'business', green = style === 'nature'
  const pick = (...list: string[]) => list[index % list.length]!
  switch (page.kind) {
    case 'cover': return tall ? 'portrait' : !count || tech ? 'masthead' : (focus?.x ?? .5) < .39 || green ? 'cinema' : 'horizon'
    case 'section': return tall || (style === 'travel' && index%3===2) ? 'folio' : wide ? 'ribbon' : tech ? 'inkwell' : 'chapter'
    case 'split': {
      const dense = page.cards.length > 3 || page.cards.some(c => (c.body || '').length > 73)
      if (!count) return dense ? 'window' : pick('dossier','lead','vista','night')
      if (/实践任务/.test(page.kicker || '') && !dense && !wide) return 'dossier'
      if (tall || dense) return page.photoSide === 'left' || !page.photoSide && index % 2 ? 'feature' : 'window'
      if (/探究|观察|实践|探索/.test(page.kicker || '') && wide) return 'vista'
      if (wide) return pick('lead','vista','night')
      return tech ? pick('night','lead','window') : pick('vista','window','lead','feature','night','dossier')
    }
    case 'stats': return !count ? tech ? 'signal' : 'figures' : wide ? 'figures' : tall ? 'atlas' : 'register'
    case 'timeline': return page.entries.length > 7 ? (count ? 'track' : 'schedule') : tech ? 'evening' : 'columns'
    case 'collage':
      if (!count) return pick('mosaic','journal','reverse')
      if (count === 2) return style === 'travel' ? (index%2 ? 'diagonal' : 'immersion') : pick('diagonal','reverse','immersion')
      if (count >= 3) return tech ? 'contact' : pick('mosaic','journal','diagonal','contact')
      if (/实践任务|目的地/.test(page.kicker || '')) return 'immersion'
      if (tall) return index % 2 ? 'reverse' : 'mosaic'
      if (wide) return index % 2 ? 'journal' : 'immersion'
      return pick('immersion','reverse','mosaic','journal')
    case 'rules': return tall ? 'checklist' : wide ? 'guide' : tech ? 'spotlight' : 'ledger'
    case 'closing': return tall ? 'credits' : !count ? 'coda' : green ? 'endnote' : 'farewell'
  }
}
export function dress(page: SlideSpec, index: number, total: number, design: Design, tint: boolean, focus: Edition['focus'] = [], manual?: Partial<Palette>): SlideSpec {
  const style = design.style
  if (style === 'classic') return page
  const paths = photoPaths(page)
  const usable = paths.map((p,i) => p && existsSync(p) ? i : -1).filter(i => i >= 0)
  const first = usable[0] ?? 0
  const dim = usable.length ? imageSize(paths[first]!) : { w: 1, h: 1 }
  const chosen = design.layouts[index]
  const layout = chosen && Object.hasOwn(layoutsByKind[page.kind], chosen) ? chosen :
    chooseLayout(page, index, style, dim.w/dim.h, usable.length, focus[first])
  return { ...page, edition: { index, total, style, fonts: { ...editions[style].fonts, ...design.fonts }, layout, tint, frames: design.frames || page.frameStyle === style, focus, manual } }
}

type Rect = [number, number, number, number]
type Align = 'left' | 'center' | 'right'
type Row = {title:string; body:string}
const seq = (v:number) => String(v).padStart(2,'0')
const ownLayoutIds = Object.values(layoutsByKind).flatMap(group => Object.keys(group))
export const layoutNumber = (id:string) => ownLayoutIds.indexOf(id) + 1

export function mix(a:string, b:string, t:number) {
  return [0,2,4].map(i => Math.round(parseInt(a.slice(i,i+2),16)*(1-t)+parseInt(b.slice(i,i+2),16)*t).toString(16).padStart(2,'0')).join('').toUpperCase()
}
function brightness(hex:string) {
  return [.2126,.7152,.0722].reduce((sum, fraction, i) => {
    const v = parseInt(hex.slice(i*2,i*2+2),16)/255
    return sum + fraction * (v <= .04045 ? v/12.92 : ((v+.055)/1.055)**2.4)
  }, 0)
}
export function lowContrast(color:string, bg:string) {
  const b = brightness(bg), f = brightness(color)
  return (Math.max(b,f)+.05)/(Math.min(b,f)+.05) < 3.9
}
export function readable(color:string, bg:string) {
  return lowContrast(color,bg) ? (brightness(bg) > .18 ? '10212A' : 'FFFFFF') : color
}

/** Conservative line fitting in points. Preserve the entire text in its native text box. */
export function fit(text:string, box:Rect, size:number, tracking:number) {
  const widths = Array.from(text, c => c === '\n' ? -1 : /[ il.,:!|]/.test(c) ? .34 : /[A-ZMW0-9]/.test(c) ? .73 : c.charCodeAt(0)<128 ? .57 : 1.035)
  const maxW = box[2]*72*.975
  for (let pt = size; pt >= 5; pt -= .5) {
    let line = 0, rows = 1
    for (const char of widths) {
      if (char === -1) { line = 0; rows++; continue }
      const w = char*pt+tracking
      if (line && line+w > maxW) { rows++; line=0 }
      line += w
    }
    if (rows*pt*1.32 <= box[3]*72) return pt
  }
  return 5
}

/** One composition pass for the server preview, photo preflight and editable PowerPoint. */
export function drawEdition(c:Canvas, s:SlideSpec, p:Palette, e:Edition) {
  const { layout:id, style, fonts:f } = e
  const {w:W, h:H} = PAGE
  const tech = style === 'business', youth = style === 'campus'
  const paths = photoPaths(s)
  const slots = paths.map((path,i)=> path && existsSync(path) ? i : -1).filter(i=>i>=0)
  const has = slots.length > 0
  const dark = ['night','signal','evening','spotlight','immersion','inkwell','coda','horizon','cinema','chapter','farewell'].includes(id)
  const bg = dark ? p.ink : p.paper
  const fg = readable(dark ? p.onInk : p.text,bg)
  const muted = dark ? mix(bg,fg,.79) : readable(p.muted,bg)
  const accent = readable(dark ? mix(p.accent,fg,.54) : p.accent,bg)
  const coral = dark ? mix(p.accent2,fg,.35) : p.accent2
  const rule = mix(bg, fg, dark ? .28 : .19)
  const gutter = .64, bodyW = W-2*gutter
  const folio = seq(e.index+1)+' / '+seq(e.total)
  const kicker = 'kicker' in s ? s.kicker || '' : ''
  const headline = 'heading' in s ? s.heading : s.title
  const number = kicker.match(/(?:任务|第)\s*(\d+)/)?.[1]
  const tag = ({ cover:'STUDY TOUR', section:'CHAPTER', stats:'AT A GLANCE', timeline:'ITINERARY', split:'FIELD NOTES', collage:'ON LOCATION', rules:'FIELD GUIDE', closing:'LOOKING BACK' })[s.kind]
  c.setBackground(bg)

  // Keep the automatic contrast fallback for untouched text. A deliberate color
  // remains exact in the preview and PPTX, even when its contrast needs a warning.
  type TextRole = 'text' | 'onInk' | 'muted' | 'accent' | 'accent2'
  function paint(role:TextRole, automatic:string, background=bg) {
    const chosen = e.manual?.[role]
    return { role, color:chosen ?? automatic, lowContrast:!!chosen && lowContrast(chosen, background) }
  }
  const primary = paint(dark ? 'onInk' : 'text', fg)
  const secondary = paint('muted', muted)
  const highlight = paint('accent', accent)
  const onInk = paint('onInk', p.onInk, p.ink)

  function put(value:unknown,b:Rect,pt:number,pen=primary,face:Face=f.body,bold=false,align:Align='left',space=0) {
    if (value === undefined || value === null || !String(value).trim()) return
    const text = String(value).replace(/\r\n?/g,'\n')
    const [x,y,w,h] = b
    const fontSize = fit(text,b,pt,space)
    c.addText(text, {x,y,w,h,fontFace:face,fontSize,color:pen.color,bold,align,
      _textRole:pen.role, _lowContrast:pen.lowContrast,
      margin:0,paraSpaceBefore:0,paraSpaceAfter:0,valign:'top',breakLine:false,
      wrap:true,fit:'shrink',charSpacing:space,lineSpacingMultiple:1.25})
  }
  function title(t:string,b:Rect,pt=27,col=primary,align:Align='left') {
    put(t,b,pt,col,f.title,true,align)
  }
  function code(t:string,b:Rect,col=highlight,align:Align='left',size=9) {
    put(t,b,size,col,f.latin,true,align,1.6)
  }
  function rect([x,y,w,h]:Rect, color:string, index?:number) {
    c.addShape('rect',{x,y,w,h,fill:{color},line:{type:'none'}},index)
  }
  const line = (x:number,y:number,w:number,col=rule,h=.014) => rect([x,y,w,h],col)
  function field(b:Rect,index:number) {
    const fill = c.cardColors?.[index] ?? (e.tint || tech || youth ? p.card : bg)
    rect(b,fill,index)
    const ink = readable(fg,fill)
    const alternate = index % 3 === 2
    return {
      ink: paint('text', ink, fill),
      sub: paint('muted', lowContrast(muted,fill) ? mix(ink,fill,.17) : muted, fill),
      spot: paint(alternate ? 'accent2' : 'accent', readable(alternate ? coral : accent,fill), fill),
    }
  }
  function photograph(b:Rect, position=0) {
    const slot = slots[position]
    if (slot === undefined) return
    const anchor = e.focus[slot]
    photo(c,paths[slot],...b,{slot, focusX:anchor?.x, focusY:anchor?.y,
      ...(e.frames ? {treatment:s.treatment, seed:s.seed, intensity:s.treatmentIntensity} : {})})
  }
  function backdrop(direction:'left'|'right'|'bottom',alpha=.95) {
    if (!has) return
    photograph([0,0,W,H])
    scrim(c,0,0,W,H,direction,p.ink,alpha)
    scrim(c,0,0,W,H,'bottom',p.ink,.50)
  }
  function foot(x=gutter,w=bodyW) {
    line(x,6.97,w,rule,.011)
    line(x,7.16,.36,accent,.019)
    put(folio,[x+w-.97,7.035,.97,.26],10.5,secondary,f.number,false,'right')
  }
  function header(x=gutter,w=bodyW) {
    if (tech) line(0,0,W,p.accent,.06)
    code(tag,[x,.30,w*.57,.24])
    put(kicker,[x+w*.58,.28,w*.42,.28],10,secondary,f.body,false,'right')
    title(headline,[x,.57,w,.61],tech?25:28)
    line(x,1.29,w)
    line(x,1.28,youth?1.32:.65,coral,.032)
  }
  function intro(b:Rect) {
    if (s.kind === 'split') put(s.intro,b,13,secondary)
  }
  function indexBox(b:Rect, rows:Row[], columns:number) {
    const [x,y,w,h]=b
    if (!rows.length) return
    const n = Math.ceil(rows.length/columns)
    const gap = columns===1 ? 0 : .26
    const cw = (w-(columns-1)*gap)/columns, rh = h/n
    rows.forEach((r,i)=>{
      const xx=x+i%columns*(cw+gap), yy=y+Math.floor(i/columns)*rh
      const pad = (tech || youth || e.tint || c.cardColors?.[i]) ? .14 : .045
      const {ink,sub,spot}=field([xx,yy,cw,rh*.946],i)
      const tall = rh > 2.22 && cw < 5.6
      const offset = tall ? 0 : Math.min(.57,cw*.12)
      const lh = Math.min(.42,rh*.31)
      const nx=xx+pad, tx=nx+offset, tw=cw-2*pad-offset
      const top=yy+Math.min(.16,rh*.10), ty=top+(tall?.50:0)
      const tint = i%3===0 ? accent : i%3===1 ? fg : coral
      line(xx,yy,cw,tint,tech?.04:.018)
      put(seq(i+1),[nx,top,tall?cw-.3:offset,lh+.04],tall?20:15,spot,f.number,youth)
      title(r.title,[tx,ty,tw,lh],columns===1?18:17,ink)
      put(r.body,[tx,ty+lh+.018,tw,Math.max(.1,yy+rh*.94-ty-lh-.045)],(r.body||'').length<38?15:columns===1?13:12.5,sub)
    })
  }

  if (s.kind==='cover' || s.kind==='section') {
    const chapter=s.kind==='section'
    const num=chapter ? s.number : ''
    const sub=chapter ? '' : s.subtitle
    const facts=chapter ? s.items : s.facts
    const caption=chapter ? 'CHAPTER' : tag
    const imageSide=id==='portrait' || id==='folio' || id==='inkwell'
    const band=id==='masthead' || id==='ribbon'
    let x=.78,y=1.86,w=8.45
    if (imageSide) {
      const left=id==='folio'
      if (has) photograph([left?0:6.88,0,left?7.0:W-6.88,H])
      x=left&&has?7.63:.72; w=has?(left?5.13:5.6):bodyW-.26
      y=chapter?1.35:1.65
    } else if (band) {
      if (has) photograph([gutter,.92,bodyW,3.1])
      x=gutter; y=has?4.22:1.90; w=bodyW
    } else {
      backdrop(id==='cinema'?'bottom':'left')
      if (id==='cinema') y=3.05
      if (chapter) { y=1.29; w=6.85 }
      if (!has) w=bodyW
    }
    const capY=band?.39:.54
    code(caption,[x,capY,Math.min(3.1,w*.52),.25],dark?primary:highlight)
    if (kicker) put(kicker,[x+w*.54,capY-.02,w*.46,.31],11,dark?primary:secondary,f.body,false,'right')
    line(x,capY+.36,band?w:.87,coral,band?.015:.032)
    if (chapter) {
      if (band) { put(num,[x,y,1.6,1.06],51,highlight,f.number); x+=1.77; w-=1.77 }
      else { put(num,[x,y,Math.min(w,4),1.43],75,dark?primary:paint('accent',mix(bg,p.accent,.30)),f.number); y+=1.47 }
    }
    const ht=band?.94:id==='cinema'?1.78:chapter?1.81:2.30
    title(headline,[x,y,w,ht],band?40:imageSide?40:49)
    if (sub) put(sub,[x,y+ht+.08,w,band?.58:.8],band?15:17,dark?primary:secondary)
    const bx=band?gutter:x,bw=band?bodyW:w
    const fy=chapter&&!band?5.17:6.13
    line(bx,fy,bw,dark?mix(bg,fg,.56):rule)
    if (chapter&&!band) {
      const lineHeight=1.59/(facts.length||1)
      facts.forEach((value,i)=>{
        put(seq(i+1),[bx,fy+.13+lineHeight*i,.55,lineHeight-.02],12,highlight,f.number)
        put(value,[bx+.58,fy+.11+lineHeight*i,bw-.6,lineHeight-.02],14,primary,f.body,true)
      })
    }
    else put(facts.join('    ·    '),[bx,fy+.19,bw,.83],12.5,primary)
    return
  }

  if (s.kind==='split') {
    const rows=s.cards, start = s.intro ? 2.19 : 1.57
    if (id==='vista') {
      header()
      const photoH = has ? (rows.some(r=>(r.body||'').length>48) ? 2.24 : 2.92) : 0
      if (has) photograph([gutter,1.48,bodyW,photoH])
      let y=has?1.71+photoH:1.65
      if (s.intro) { intro([gutter,y,bodyW,.52]); y+=.59 }
      indexBox([gutter,y,bodyW,6.86-y],rows,Math.min(rows.length,3)||1)
      foot()
    } else if (id==='feature' || id==='night') {
      header()
      const split = has ? 6.8 : 4.4
      if (has) {
        photograph([gutter,1.5,split-.98,5.22])
        if (s.intro) {
          rect([gutter,5.70,split-1.44,1.1],bg)
          intro([gutter+.09,5.86,split-1.72,.82])
        }
      } else {
        put(seq(e.index+1),[gutter,1.75,3.33,1.62],82,paint(dark?'onInk':'text',mix(bg,fg,.35)),f.number)
        intro([gutter,3.68,3.25,2.64])
      }
      indexBox([split,1.5,W-gutter-split,5.35],rows,rows.length>4?2:1)
      foot()
    } else if (id==='window') {
      const width=has?6.56:bodyW
      if (has) photograph([7.81,0,W-7.81,H])
      header(gutter,width)
      intro([gutter,1.45,width,.64])
      indexBox([gutter,start,width,6.86-start],rows,rows.length>4?2:1)
      foot(gutter,width)
    } else if (id==='dossier') {
      const bar = has ? 5.49 : 4.74
      rect([0,0,bar,H],p.ink)
      code(tag,[.58,.55,bar-1,.23],onInk)
      line(.58,.95,.86,coral,.035)
      if (number) put(number,[.55,1.09,2,.85],43,paint('onInk',mix(p.ink,p.onInk,.67),p.ink),f.number)
      title(headline,[.56,number?2.02:1.27,bar-1.08,number?1.15:has?1.4:2.4],28,onInk)
      if (s.intro) put(s.intro,[.58,has?(number?3.22:2.79):4.10,bar-1.16,has?(number?.78:1.16):1.9],13,onInk)
      if (has) photograph([0,4.12,bar,H-4.12])
      const x=bar+.5,w=W-x-gutter
      put(kicker,[x,.51,w,.42],14,highlight,f.body,true)
      indexBox([x,1.12,w,5.67],rows,rows.length>4?2:1)
      foot(x,w)
    } else {
      code(tag,[gutter,.41,4,.23])
      put(kicker,[W-5.62,.39,5,.3],11,secondary,f.body,false,'right')
      line(gutter,.82,bodyW)
      title(headline,[gutter,1.02,has?6.26:bodyW,1.53],34)
      intro([gutter,2.61,has?6.24:bodyW,.97])
      if (has) photograph([7.18,1.04,W-gutter-7.18,2.66])
      indexBox([gutter,3.99,bodyW,2.88],rows,Math.min(rows.length,3)||1)
      foot()
    }
    return
  }

  if (s.kind==='collage') {
    const n=slots.length, lines = s.bullets||[]
    const bodyText = s.body || ''
    function gallery([x,y,w,h]:Rect, stacked=false) {
      if (n===1) { photograph([x,y,w,h]); return }
      const g=.085
      if (n===2) {
        if (stacked) {
          photograph([x,y,w,h*.55-g]); photograph([x,y+h*.55,w,h*.45],1)
        } else {
          photograph([x,y,w*.58-g,h]); photograph([x+w*.58,y,w*.42,h],1)
        }
      }
      if (n>=3) {
        if (stacked) {
          photograph([x,y,w,h*.58-g])
          photograph([x,y+h*.58,(w-g)/2,h*.42],1)
          photograph([x+(w+g)/2,y+h*.58,(w-g)/2,h*.42],2)
        } else {
          photograph([x,y,w*.61-g,h])
          photograph([x+w*.61,y,w*.39,(h-g)/2],1)
          photograph([x+w*.61,y+(h+g)/2,w*.39,(h-g)/2],2)
        }
      }
    }
    function article([x,y,w,h]:Rect,wide=false) {
      const {ink,sub,spot}=field([x,y,w,h],0)
      const pad=tech||youth||e.tint||c.cardColors?.[0] ? .16 : .045
      x+=pad; y+=pad; w-=pad*2; h-=pad*2
      const a=wide?w*.49:w
      const bodyH=lines.length&&!wide?h*.46:h
      put(bodyText,[x,y,a,bodyH],wide?13:15,ink)
      if (lines.length) {
        const left=wide?x+w*.53:x
        const top=wide?y:y+bodyH+.05
        const rh=(h+y-top)/lines.length
        lines.forEach((str,i)=>{
          line(left,top+rh*i,w+x-left,mix(ink.color,sub.color,.66),.01)
          put(seq(i+1),[left,top+rh*i+.06,.46,rh-.085],14,spot,f.number)
          put(str,[left+.48,top+rh*i+.06,w+x-left-.48,rh-.085],13,sub)
        })
      }
    }
    if (id==='immersion' && has) {
      if (n===1) backdrop('left',.99)
      else gallery([6.84,0,W-6.84,H],true)
      code(tag,[.69,.56,3.7,.26],highlight)
      put(kicker,[4.32,.53,1.96,.3],10,secondary,f.body,false,'right')
      line(.69,.97,.74,coral,.035)
      if (number) put(number,[.67,1.13,3,.9],46,highlight,f.number)
      title(headline,[.67,number?2.09:1.23,5.7,1.29],31)
      article([.63,number?3.48:2.69,5.7,number?3.33:4.12])
      foot(.68,5.62)
    } else if (id==='diagonal' && n>1 && lines.length) {
      header()
      photograph([gutter,1.53,7.01,2.46])
      const {ink,spot}=field([7.90,1.53,4.8,2.46],0)
      line(7.9,1.53,4.8,spot.color,.021)
      code('01',[8.05,1.74,2,.34],spot,'left',14)
      put(bodyText,[8.05,2.18,4.45,1.75],bodyText.length<62?17:13,ink)
      rect([gutter,4.19,4.8,2.52],mix(bg,fg,.045))
      line(gutter,4.19,4.8,coral,.021)
      code('02',[gutter+.19,4.44,2,.34],paint('accent2',readable(coral,bg)),'left',14)
      put(lines.join('\n'),[gutter+.19,4.90,4.41,1.71],16,primary)
      photograph([5.69,4.19,n>2?4.02:7.01,2.52],1)
      if(n>2) photograph([9.8,4.19,2.9,2.52],2)
      foot()
    } else if (id==='journal' || id==='contact' && n>0) {
      header()
      const hh = has ? (bodyText.length>95 ? 2.42:2.97) : 0
      if (has && id==='contact') {
        const cw=(bodyW-.10*(n-1))/n
        slots.forEach((_,i)=>photograph([gutter+i*(cw+.10),1.51,cw,hh],i))
      } else if (has) gallery([gutter,1.51,bodyW,hh])
      const top=1.66+hh
      article([gutter,top,bodyW,6.85-top],true)
      foot()
    } else if (has) {
      const right=id==='reverse' || id==='diagonal'
      if (right) {
        const x=gutter
        gallery([7.21,0,W-7.21,H],true)
        header(x,6.05)
        article([x,1.59,6.05,5.22])
        foot(x,6.05)
      } else {
        header()
        gallery([gutter,1.49,6.34,5.24],true)
        article([7.35,1.50,W-7.35-gutter,5.30])
        foot()
      }
    } else {
      code(tag,[gutter,.42,3.5,.26])
      line(gutter,.89,bodyW)
      put(kicker,[gutter,1.45,4.31,.45],15,highlight,f.body,true)
      title(headline,[gutter,2.13,4.82,3.11],36)
      line(gutter,5.76,1,coral,.04)
      article([6.1,1.38,6.6,5.31])
      foot()
    }
    return
  }

  if (s.kind==='stats') {
    const stacked=id==='atlas'||id==='register'
    const left=id==='atlas', right=id==='register'
    let x=gutter, w=bodyW, top=1.66, bottom=s.note?6.04:6.81
    if (stacked && has) {
      const iw=left?5.48:5.01
      photograph([left?0:W-iw,0,iw,H])
      if(left)x=iw+gutter
      w=bodyW-iw
    }
    header(x,w)
    if (!stacked && has) {
      const ht=id==='signal'?2.15:2.66
      photograph([gutter,1.52,bodyW,ht])
      top=1.78+ht
    }
    if (id==='signal'&&!has) top=2.20
    const cap=Math.max(1,s.stats.length)
    const cols=right?1:stacked?2:cap<=4?cap:3
    const cw=(w+.22)/cols, rh=(bottom-top)/Math.ceil(cap/cols)
    s.stats.forEach((r,i)=>{
      const xx=x+cw*(i%cols), yy=top+rh*Math.floor(i/cols), ww=cw-.22
      const {ink,spot,sub}=field([xx,yy,ww,rh*.94],i)
      line(xx,yy,ww,i%2?coral:accent,.024)
      if(right) {
        put(r.value,[xx+.14,yy+.09,ww*.34,rh*.78],33,spot,f.number,true)
        title(r.label,[xx+ww*.38,yy+.09,ww*.60,rh*.35],16,ink)
        put(r.caption,[xx+ww*.38,yy+.11+rh*.35,ww*.60-.07,rh*.42],11.5,sub)
      } else {
        put(r.value,[xx+.12,yy+rh*.07,ww-.23,rh*.38],id==='signal'?52:39,spot,f.number,true)
        title(r.label,[xx+.12,yy+rh*.47,ww-.23,rh*.20],17,ink)
        put(r.caption,[xx+.12,yy+rh*.69,ww-.23,rh*.24],12,sub)
      }
    })
    if(s.note) put(s.note,[x+.04,6.18,w-.08,.60],11.5,secondary)
    foot(x,w)
    return
  }

  if (s.kind==='rules') {
    if (id==='checklist') {
      if (has) photograph([0,0,4.87,H])
      else {
        rect([0,0,4.87,H],p.ink)
        put(seq(s.rules.length),[.62,1.88,3.7,1.96],96,onInk,f.number)
        code(tag,[.64,4.02,3.4,.42],onInk)
      }
      header(5.41,7.32)
      indexBox([5.41,1.49,7.32,5.36],s.rules,1)
      foot(5.41,7.32)
    } else {
      header()
      let top=1.55
      if(has) {
        const ht=id==='guide'?1.67:1.29
        photograph([gutter,1.48,bodyW,ht])
        top=1.68+ht
      }
      indexBox([gutter,top,bodyW,6.89-top],s.rules,id==='ledger'?2:3)
      foot()
    }
    return
  }

  if (s.kind==='timeline') {
    let x=gutter, w=bodyW, top=1.51
    const side=id==='track'||id==='evening'
    if (side && has) {
      const left=id==='evening'
      const iw=4.13
      photograph([left?0:W-iw,0,iw,H])
      w-=iw
      if(left)x+=iw
    } else if (has) {
      photograph([gutter,1.44,bodyW,1.18])
      top=2.79
    }
    header(x,w)
    const two=id==='columns'||(id==='evening'&&!has)
    const rows=Math.ceil(s.entries.length/(two?2:1))||1
    const rh=(6.84-top)/rows, cw=two?(w-.45)/2:w
    s.entries.forEach((r,i)=>{
      const xx=x+Math.floor(i/rows)*(cw+.45),yy=top+(i%rows)*rh
      if(i%2===0 && (id==='schedule'||tech)) rect([xx,yy,cw,rh],mix(bg,fg,.05))
      line(xx,yy,cw,rule,.01)
      const tw=two?1.21:cw*.157
      const pad=Math.min(.10,rh*.15)
      put(r.time,[xx+.06,yy+pad,tw-.08,rh-pad-.025],15,highlight,f.number,true)
      const stack=two||side&&rh>.85
      const titleH=stack?rh*.38:rh-pad-.025
      title(r.title,[xx+tw,yy+pad,stack?cw-tw-.08:cw*.26,titleH],14)
      const dx=stack?tw:tw+cw*.27
      put(r.detail,[xx+dx,yy+pad+(stack?titleH:0),cw-dx-.08,rh-pad-(stack?titleH:0)-.024],12,secondary)
    })
    foot(x,w)
    return
  }

  const side=id==='credits'||id==='coda'
  const x=side&&has&&id==='coda'?6.73:gutter
  const w=side&&has?5.84:bodyW
  let y=1.1
  if(has && side) photograph([id==='coda'?0:7.04,0,6.29,H])
  if(has && id==='farewell') {
    backdrop('bottom',.99)
    scrim(c,0,0,W,H,'left',p.ink,.63)
  }
  if(has && id==='endnote') { photograph([0,0,W,2.76]); y=2.98 }
  if (id==='farewell') y=2.12
  code(tag,[x,y,w,.25],highlight)
  line(x,y+.37,.8,coral,.034)
  title(s.title,[x,y+.65,side?w:Math.min(w,10),1.22],side?35:40)
  const cols = side ? 1 : Math.min(4,s.lines.length)||1
  const top=id==='farewell'?(s.lines.length>4?4.18:4.67):y+2.04, rh=(6.43-top)/(Math.ceil(s.lines.length/cols)||1), cw=w/cols
  s.lines.forEach((r,i)=>{
    const xx=x+i%cols*cw,yy=top+Math.floor(i/cols)*rh

    line(xx,yy,cw-.06,id==='farewell'?accent:rule,.014)
    title(r.label,[xx+.105,yy+.11,side?1.52:cw-.18,side?rh-.16:.4],16)
    put(r.value,[xx+(side?1.74:.11),yy+(side?.11:.59),cw-(side?1.9:.24),Math.max(.15,rh-(side?.16:.70))],12.5,secondary)
  })
  put(s.footnote,[x,6.57,w,.42],10.5,secondary)
  foot(x,w)
}
