import { existsSync } from 'node:fs'
import type { Canvas } from './canvas.ts'
import type { SlideSpec } from './deck-builder.ts'
import { pageSize, type Paper } from './documents.ts'
import { photo, scrim } from './layouts.ts'
import { designCatalog, editions, fit, lowContrast, mix, photoPaths, readable, type Design, type Focus } from './magazine.ts'
import type { Palette } from './palette.ts'

// IDs stay within the existing per-kind allowlist. Labels describe the print compositions.
const layouts = {
  cover: { masthead:'图文扉页', horizon:'全幅封面', portrait:'留白封面' },
  split: { dossier:'准备清单', vista:'双栏清单', night:'深色页眉' },
  timeline: { schedule:'行程时间轴', track:'时段清单', evening:'深色页眉' },
  rules: { checklist:'安全清单', ledger:'双栏约定', spotlight:'深色页眉' },
  collage: { journal:'横线笔记', mosaic:'方格观察', immersion:'深色页眉' },
  closing: { endnote:'回顾与分享', credits:'自评方格', coda:'深色页眉' },
  section: { ribbon:'章节扉页', inkwell:'深色页眉' },
  stats: { register:'速览清单', atlas:'双栏速览', signal:'深色页眉' },
}
export const bookCatalog = { ...designCatalog, layoutsByKind:layouts }
export const bookDefault: Design = { style:'nature', fonts:{}, layouts:{}, frames:false, useTheme:false }
export type BookPage = { paper:Paper; index:number; total:number; manual:Partial<Palette>; focus: (Focus|undefined)[] }
export function bookPage(s:SlideSpec, paper:Paper, index:number, total:number, design:Design, manual:Partial<Palette>, focus:(Focus|undefined)[]) {
  const ids = Object.keys(layouts[s.kind])
  const chosen = design.layouts[index]
  const auto = (s.kind==='collage' && s.kicker?.startsWith('观察记录') && index%4===1) ||
    (s.kind==='rules' && s.rules.length>4) || (s.kind==='cover' && design.style==='travel') ? 1 : 0
  const layout = chosen && ids.includes(chosen) ? chosen : ids[auto]!
  const style = design.style
  const edition = style==='classic' ? undefined : { style,index,total,layout,manual,focus, tint:!!manual.card,
    fonts:{ ...editions[style].fonts,...design.fonts },frames:design.frames || s.frameStyle===style }
  return {...s,book:{paper,index,total,manual,focus},edition} as SlideSpec
}

type Box = [number, number, number, number]
type Role = keyof Palette
const n2 = (n:number)=>String(n).padStart(2,'0')

/** Authored in A5 millimetres. Scale uniformly to physical paper width.
 * Centre the fraction of a mm of height difference in the outer print margins. */
export function drawBook(c:Canvas, s:SlideSpec, p:Palette, book:BookPage) {
  const { w:W, h:H } = pageSize(book.paper)
  const k = W/148, top = (H-210*k)/2
  const box = ([x,y,w,h]:Box):Box => {
    const start = y === 0 ? 0 : top+y*k
    return [x*k,start,w*k,Math.min(H,top+(y+h)*k)-start]
  }
  const size = (pt:number)=>pt*k*25.4
  const design = s.edition
  const id = design?.layout ?? Object.keys(layouts[s.kind])[0]!
  const f = design?.fonts ?? editions.business.fonts
  const dark = ['night','evening','spotlight','immersion','coda','inkwell','signal'].includes(id)
  const grid = ['mosaic','credits'].includes(id)
  const double = ['vista','atlas','ledger'].includes(id)
  const paths = photoPaths(s)
  const slots = paths.map((v,i)=>v && existsSync(v) ? i : -1).filter(i=>i>=0)
  const edge = mix(p.paper,p.ink,.28)
  const light = mix(p.paper,p.ink,.18)
  const dir = (book.index % 2 === 0 ? 13 : 10)
  const width = 125
  const title = 'heading' in s ? s.heading : s.title
  const tag = 'kicker' in s && s.kicker || (s.kind==='closing' ? '研学回顾' : '研学手册')
  const pt = (value:unknown, b:Box, font:number, role:Role='text', bold=false,
    face:keyof typeof f='body', bg=p.paper, align='left', tracking=0) => {
    const text = String(value??'').trim()
    if (!text) return
    const [x,y,w,h]=box(b)
    const color = book.manual[role] ?? readable(p[role],bg)
    c.addText(text,{x,y,w,h,margin:0,fontFace:f[face],bold,align,valign:'middle',color,
      fontSize:fit(text,[x,y,w,h],size(font),size(tracking)),charSpacing:size(tracking),
      _textRole:role,_lowContrast:lowContrast(color,bg),wrap:true,fit:'shrink',paraSpaceBefore:0,paraSpaceAfter:0,lineSpacingMultiple:1.23})
  }
  function rect(b:Box,color:string,idx?:number,shape='rect'){
    const [x,y,w,h]=box(b)
    c.addShape(shape,{x,y,w,h,fill:{color},line:{type:'none'}},idx)
  }
  const line = (x:number,y:number,w:number,color=light,h=.23)=>rect([x,y,w,h],color)
  function image(pos:number,b:Box) {
    const slot=slots[pos]
    if (slot===undefined) return
    const a=book.focus[slot]
    photo(c,paths[slot],...box(b),{slot,focusX:a?.x,focusY:a?.y,...(!design||design.frames?{
      treatment:s.treatment,seed:s.seed,intensity:s.treatmentIntensity}: {})})
  }
  function writing(x:number,y:number,w:number,h:number) {
    const pitch=grid?6.25:8
    if(h<5) return
    const count=Math.max(1,Math.floor(h/pitch))
    const faint=mix(p.paper,p.ink,grid ? .15 : .26)
    for(let i=grid?0:1;i<=count;i++)line(x,y+i*h/count,w,faint,.2)
    if(grid){
      const across=Math.round(w/pitch)
      for(let j=0;j<=across;j++)rect([x+w*j/across,y,.19,h],faint)
    }
  }
  c.setBackground(p.paper)
  if(s.kind==='cover'){
    const bleed=id==='horizon', white=id==='portrait'
    const bg=white?p.paper:p.ink, fg=white?'text':'onInk'
    const scene:Box = bleed ? [0,0,148,170] : white ? [12,13,124,83] : [0,0,148,95]
    if(!white)rect([0,0,148,168],bg)
    if(slots.length){
      image(0,scene)
      if(bleed) {
        scrim(c,...box(scene),'bottom',p.ink,.98)
        scrim(c,...box(scene),'bottom',p.ink,.94)
      }
    }else{
      // A pencil-and-paper cover also works with no network image or paid generation.
      const [x,y,w,h]=scene
      rect(scene,mix(p.ink,p.accent,.36))
      const sun=mix(p.accent2,'FFFFFF',.23)
      const horizon = y+Math.min(71,h*.76)
      const t=w/148
      rect([x+94*t,y+13,29*t,29*t],sun,undefined,'ellipse')
      const hill=(left:number,span:number,height:number,color:string)=>{
        rect([x+left*t,horizon-height*t,span*t,height*t*2],color,undefined,'ellipse')
      }
      const near=mix(p.ink,p.accent,.18)
      hill(0,92,36,mix(p.ink,p.accent,.64))
      hill(66,82,26,mix(p.ink,p.accent,.49))
      hill(16,101,17,near)
      rect([x,horizon,w,Math.max(y+h-horizon,36*t)],near)
      rect([x,horizon,w,.8],mix(near,p.paper,.35))
      for (let i=0;i<4;i++) line(x+w*.67+i*2*t,horizon+4+i*2.4,18*t-i*4*t,mix(near,sun,.52),.45)
      if (!bleed) rect([x,y+h,w,Math.max(.1,horizon+36*t-y-h)],bg)
    }
    rect([12,102,14,.96],p.accent2)
    pt(s.kicker,[12,105,78,8],10,fg,true,'body',bg)
    pt('FIELD NOTES',[81,105,55,8],8,fg,true,'latin',bg,'right',1.4)
    pt(s.title,[12,115,124,29],25,fg,true,'title',bg)
    pt(s.subtitle,[12,145,124,10],11,fg,false,'body',bg)
    pt(s.facts.join('   ·   '),[12,155,124,10],9,fg,false,'body',bg)
    rect([0,168,148,41],p.paper)
    for(const [i,label] of ['班级','姓名','小组'].entries()){
      const x=12+i*43
      pt(label,[x,179,37,6],9,'muted',true)
      line(x,195,37,edge,.35)
    }
    return
  }
  const header=dark?p.ink:p.paper
  if(dark) rect([0,0,148,39],p.ink)
  const primary=dark?'onInk':'text'
  const x=dir, w=width
  rect([x,11,2.4,5],p.accent2)
  pt(tag,[x+5,9,83,9],9.5,dark?'onInk':'accent',true,'body',header)
  pt('FIELD NOTES',[x+89,9,36,9],7.5,dark?'onInk':'muted',true,'latin',header,'right',.9)
  pt(title,[x,19,w,16],19,primary,true,'title',header)
  if(!dark)line(x,38,w,edge,.33)
  line(x,194,w,edge)
  line(x,194,13,p.accent2,.62)
  pt('研学手册',[x,196,68,7],8,'muted')
  pt(n2(book.index+1)+'  /  '+n2(book.total),[x+w-35,196,35,7],9,'muted',true,'number',p.paper,'right')
  let y=44
  const bottom=189
  if(slots.length){
    const h=s.kind==='collage'? 46 : s.kind==='timeline' && s.entries.length>7 ? 25 : 34
    const col=(w-2*(slots.length-1))/slots.length
    slots.forEach((_,i)=>image(i,[x+i*(col+2),y,col,h]))
    y+=h+5
  }
  if(s.kind==='collage'){
    const color=s.cardColors?.[0]||p.card
    const textH=Math.min(42,Math.max(14,Math.ceil((s.body?.length||1)/28)*5.8+7))
    rect([x,y,w,textH],color,0)
    rect([x,y,1.2,textH],p.accent)
    pt(s.body,[x+4,y+2,w-8,textH-4],10.6,'text',false,'body',color)
    y+=textH+3
    const bullets=s.bullets??[]
    const spacing=Math.min(12,Math.max(1,(bottom-y-16)/Math.max(1,bullets.length)))
    bullets.forEach((b,i)=>{
      pt(n2(i+1),[x,y,10,spacing],10,'accent',true,'number')
      pt(b,[x+11,y,w-11,spacing],10.2,'text')
      y+=spacing
    })
    y+=3
    pt(grid?'画一画，标出关键细节':'我的记录',[x,y,w,7],9.4,'accent',true)
    writing(x,y+9,w,bottom-y-9)
    return
  }
  if(s.kind==='closing'){
    const step=(bottom-y-(s.footnote?12:0))/Math.max(1,s.lines.length)
    s.lines.forEach((r,i)=>{
      const t=y+i*step
      pt(r.label,[x,t,22,11],10.5,'accent',true)
      pt(r.value,[x+23,t,w-23,11],10.5,'text')
      writing(x,t+13,w,step-16)
    })
    pt(s.footnote,[x,bottom-9,w,9],9,'muted')
    return
  }
  if(s.kind==='timeline'){
    const step=Math.min(26,(bottom-y)/Math.max(1,s.entries.length))
    const side=id==='track'
    s.entries.forEach((r,i)=>{
      const t=y+i*step
      if(side)rect([x,t,24,step-.8],p.card)
      else {
        if(i+1<s.entries.length)rect([x+23,t+step/2,.35,step],edge)
        rect([x+21.5,t+step/2-1.5,3,3],i%2?p.accent2:p.accent,undefined,'ellipse')
      }
      pt(r.time||n2(i+1),[x,t,side?24:19,step],10,'accent',true,/[^0-9:–\s-]/.test(r.time)?'body':'number',side?p.card:p.paper,'center')
      const text=r.detail?[r.title,r.detail].filter(Boolean).join('   '):r.title
      pt(text,[x+28,t+.4,w-28,step-.8],10,'text',!r.detail)
      line(x+28,t+step,w-28)
    })
    if(bottom-y-s.entries.length*step>16)writing(x,y+s.entries.length*step+6,w,bottom-y-s.entries.length*step-6)
    return
  }
  if(s.kind==='split' && s.intro || s.kind==='stats' && s.note){
    pt(s.kind==='split'?s.intro:s.note,[x,y,w,14],10,'muted')
    y+=17
  }
  const rows = s.kind==='split'?s.cards : s.kind==='rules'?s.rules :
    s.kind==='stats'?s.stats.map(r=>({title:[r.value,r.label].join('  '),body:r.caption})):
    s.items.map(title=>({title,body:''}))
  const cols=double?2:1
  const cellW=(w-4*(cols-1))/cols
  const step=Math.min(double?55:36,(bottom-y+3)/Math.max(1,Math.ceil(rows.length/cols)))
  rows.forEach((row,i)=>{
    const t=y+Math.floor(i/cols)*step, left=x+(cellW+4)*(i%cols)
    const color=s.cardColors?.[i]||p.card
    const h=step-Math.min(3,step*.09)
    rect([left,t,cellW,h],color,s.kind==='section'?undefined:i)
    const indent=double?4:13
    if(!double){
      rect([left+4,t+h/2-2.2,4.4,4.4],p.accent)
      rect([left+4.42,t+h/2-1.78,3.56,3.56],p.paper)
    }
    const headH=Math.min(11,h*.42)
    pt(row.title,[left+indent,t+.8,cellW-indent-3,headH],11,'accent',true,'body',color)
    pt(row.body,[left+indent,t+headH+1,cellW-indent-3,h-headH-2],10,'text',false,'body',color)
  })
  const y2=y+Math.ceil(rows.length/cols)*step
  if(bottom-y2>9)writing(x,y2,w,bottom-y2)
}
