import {coast} from './coast.ts'
import {illustration} from './scenes.ts'
import type { DeskItem, Design } from './items.ts'
import { frameFor, placement } from './framing.ts'
import { paletteOf } from './palette.ts'
import { layout, lineHeight, type TemplateId } from './layout.ts'

// 浏览器和后端分别编译。两端只把同一棵受控的图形树转换为 React 节点或转义的 XML。
export interface Graphic {
  tag: string
  attrs: Record<string, string | number>
  children: (Graphic | string)[]
}

function el(tag: string, attrs: Graphic['attrs'], ...children: (Graphic | Graphic[] | string | false)[]): Graphic {
  return {tag, attrs, children:children.flat().filter(v=>v!==false)}
}

// 各模板的插图是独立底层。替换图片时，排字、标识和其他图层不参与绘制。
function Lake() {
  return el("g", {},
    el("circle", { cx: "730", cy: "718", r: "163", fill: "#fc7845" }),
    el("g", { stroke: "#fff2cf", fill: "none", strokeWidth: "4" }, [600, 654, 711].map(y => el("path", { d: 'M420 ' + y + ' h450' }))),
    el("path", { fill: "#a4d9cc", d: "M0 823 Q171 728 323 822 T640 791 Q843 665 1000 683V1400H0Z" }),
    el("path", { fill: "#51bbb4", d: "M0 719Q111 702 370 903Q608 1054 770 846L1000 748V1400H0Z" }),
    el("path", { fill: "#0c8793", d: "M0 891Q226 837 443 965Q550 1021 780 919L1000 859V1400H0Z" }),
    el("path", { fill: "#0c546d", d: "M0 886L253 984L428 1037L770 990L1000 927V1400H0Z" }),
    el("path", { fill: "#9edac9", d: "M0 1035H1000V1400H0Z" }),
    el("path", { fill: "#2cabb2", d: "M0 1070Q761 1020 1000 1098V1400H0Z" }),
    el("path", { fill: "#ffebaf", d: "M720 1035L768 1035L707 1050H808L746 1070H832L726 1090H855L666 1114L793 1125L507 1133L696 1106L649 1078L727 1062H689Z" }),
    Array.from({ length: 39 }, (_, i) => el("path", { stroke: i % 3 ? '#b9eadd' : '#fff0c9', strokeWidth: "5", d: 'M' + i * 77 % 1000 + ' ' + (1065 + i * 29 % 332) + 'h' + (i % 8 * 9 + 12) })),
    [0, 1, 2].map(i => el("path", { transform: 'translate(' + (320 + i * 72) + ' ' + (654 - i * 32 + i % 2 * 53) + ')', stroke: "#0b4561", strokeWidth: "6", fill: "none", d: "M-28 -7Q-3 -8 0 7Q7 -8 29 -16" })),
    el("path", { fill: "#0b4561", d: "M0 1200 Q190 1208 480 1400H0ZM1000 1130L807 1230L1000 1200Z" }),
    Array.from({ length: 17 }, (_, i) => el("path", { fill: i % 3 ? '#0b4561' : '#147e79', transform: 'translate(' + (i < 12 ? i * 32 : 1010 - (i - 12) * 37) + ' ' + (i < 12 ? 1230 + i * 10 : 1166 + (i - 12) * 18) + ') scale(' + (1.7 - i % 5 * .23) + ')', d: "M-5 10V-40H-34L-17 -77H-27L-12 -116H-20L0 -178L20 -116H12L27 -77H17L34 -40H5V10Z" })),
    el("g", { transform: "translate(571 1198)" },
      el("path", { fill: "#0b4561", d: "M-93 0Q0 22 93 0L68 29H-73Z" }),
      el("path", { fill: "#fff2cf", d: "M-7 0V-132L-71 -9Z" }),
      el("path", { fill: "#fc7845", d: "M4 0V-117L78 -11Z" })));
}
function Orbit() {
  return el("g", {},
    Array.from({ length: 69 }, (_, i) => el("circle", { cx: i * 109 % 1000, cy: i * 157 % 740, r: 2 + i % 4, fill: "#ffe9ac" })),
    el("g", { transform: "translate(500 396) rotate(-22)" },
      el("ellipse", { rx: "476", ry: "128", fill: "none", stroke: "#8eaeee", strokeWidth: "4" }),
      el("circle", { r: "248", fill: "#ffb764" }),
      el("path", { d: "M-233 -82Q-95 -191 222 -105Q245 -64 244 -45Q0 -112 -246 -22Z", fill: "#ff875a" }),
      el("path", { d: "M-244 41Q0 80 246 27Q231 98 225 106Q-28 162 -207 132Z", fill: "#ffde8d" }),
      el("path", { d: "M-414 0A414 101 0 0 0 414 0", stroke: "#f98965", strokeWidth: "34", fill: "none" }),
      el("circle", { cx: "316", cy: "-96", r: "44", fill: "#96e4dd" })),
    el("path", { d: "M0 1400V1289L289 1354L370 1339L716 1296L827 1247L1000 1290V1400Z", fill: "#28568a" }));
}
function City() {
  return el("g", {},
    el("rect", { x: "68", y: "422", width: "864", height: "596", fill: "#ffedca" }),
    el("circle", { cx: "660", cy: "640", r: "146", fill: "#f69244" }),
    el("path", { fill: "#79b8a8", d: "M68 711Q236 637 572 733T932 639V1018H68Z" }),
    [0, 1, 2, 3, 4].map(i => el("g", { transform: 'translate(' + (151 + i * 168) + ' ' + (868 + i % 3 * 36) + ')' },
      el("rect", { x: "-74", width: "148", height: "78", fill: "#efbb70" }),
      el("path", { fill: "#1e5561", d: "M-85 0L0 -55L85 0Z" }),
      el("path", { stroke: "#944532", strokeWidth: "24", strokeDasharray: "16 12", d: "M-56 39H56" }))),
    [0, 1, 2].map(i => el("g", { transform: 'translate(380 ' + (764 - i * 97) + ') scale(' + (1 - i * .12) + ')' },
      el("rect", { x: "-113", width: "226", height: "119", fill: "#b5462e" }),
      el("path", { d: "M-93 61H93", stroke: "#ffedca", strokeWidth: "48", strokeDasharray: "22 10" }),
      el("path", { d: "M-181 -18Q-121 12 0 -97Q117 5 181 -18L133 24H-133Z", fill: "#174654" }))),
    el("rect", { x: "68", y: "939", width: "864", height: "79", fill: "#174654" }),
    el("path", { fill: "none", stroke: "#fcb650", strokeWidth: "4", d: "M42 42H958V1358H42Z" }));
}
function background(item:DeskItem,design:Design,url:string,width:number,height:number) {
  // 图中文字已经成为像素，规格变更时优先保全原图，避免裁掉标题和日期。
  if(design.pictureText)return el('image',{href:url,width,height,preserveAspectRatio:'xMidYMid meet'})
  const f=frameFor(item,design)
  if(!f) return el('image',{href:url,width,height,preserveAspectRatio:'xMidYMid slice'})
  const plan=placement(item,design.fit,f)
  const image=el('image',{href:url,width:f.width,height:f.height})
  if(!plan.split) return el('svg',{width,height,overflow:'hidden',
    viewBox:[f.x,f.y,f.w,f.h].join(' '),preserveAspectRatio:'xMidYMid slice'},image)
  const w=width*plan.w/2,h=height*plan.h,y=(height-h)/2
  const [ink,accent]=paletteOf(design)
  const margin=height*(design.fit==='inset' ? .36 : .12)
  // 按原图坐标分窗，不压扁插画，不把同一个主体复制到两边。
  return el('g',{},
    el('path',{d:'M0 30H'+width+' M0 970H'+width,stroke:accent,strokeWidth:14}),
    design.fit==='inset' && el('path',{d:'M'+width*.155+' 500H'+width*.32+' M'+width*.68+' 500H'+width*.845,
      stroke:accent,strokeWidth:5}),
    [0,1].map(i=>{
      const x=i ? width-margin-w : margin
      return el('g',{},
        el('rect',{x:x-7,y:y-7,width:w+14,height:h+14,fill:ink,opacity:'.16'}),
        el('svg',{x,y,width:w,height:h,overflow:'hidden',viewBox:[f.x+i*f.w/2,f.y,f.w/2,f.h].join(' ')},image))
    }))
}

// 方向的三种构图各有取景：题名在上配底部全幅、圆窗居上、画框居中。返回占位后的插图节点。
function framed(design:Design,format:string,width:number,height:number) {
  const [,accent,paper]=paletteOf(design)
  const view=(x:number,y:number,w:number,h:number)=>el('svg',{'aria-hidden':'true',x,y,width:w,height:h,viewBox:'0 0 1000 700',
    preserveAspectRatio:'xMidYMax slice'},illustration(design.illustration!,paletteOf(design)))
  if (format==='banner') return view(width-height*1.42,0,height*1.42,height)
  // 证书底部是窄长条，取场景下半幅横向拼接，中间一段镜像，接缝处地形连续。
  if (format==='certificate') return el('g',{},[0,1,2].map(i=>el('g',{transform:'translate('+width*(i===1 ? 2 : i)/3+' '+height*.8+')'+(i===1 ? ' scale(-1 1)' : '')},
    el('svg',{'aria-hidden':'true',width:width/3,height:height*.2,viewBox:'0 270 1000 430',preserveAspectRatio:'none'},illustration(design.illustration!,paletteOf(design))))))
  if (format!=='poster') return view(0,height*.44,width,height*.56)
  if (design.template==='orbit') {
    const r=width*.33, cx=width/2, cy=height*.25
    return el('g',{},view(cx-r,cy-r,r*2,r*2),
      el('path',{fill:paper,fillRule:'evenodd',d:'M'+(cx-r-2)+' '+(cy-r-2)+'h'+(r*2+4)+'v'+(r*2+4)+'h'+-(r*2+4)+'ZM'+
        (cx-r)+' '+cy+'a'+r+' '+r+' 0 1 0 '+r*2+' 0a'+r+' '+r+' 0 1 0 '+-r*2+' 0Z'}),
      el('circle',{cx,cy,r,fill:'none',stroke:accent,strokeWidth:'10'}))
  }
  if (design.template==='folio') return el('g',{},view(width*.09,height*.34,width*.82,height*.37),
    el('rect',{x:width*.09,y:height*.34,width:width*.82,height:height*.37,fill:'none',stroke:accent,strokeWidth:'8'}),
    el('rect',{x:width*.045,y:height*.03,width:width*.91,height:height*.94,fill:'none',stroke:accent,strokeWidth:'4'}))
  return view(0,height*.45,width,height*.55)
}

function scenery(design:Design, width:number, height:number, url:string|null, item:DeskItem) {
  const format=item.materialId
  const template:TemplateId = design.template ?? 'ridge'
  const [ink,accent,paper] = paletteOf(design)
  // 动态方向稿不画场景插画：纸色底加版型装饰件。旧稿没有 sceneless 标记，画面逐节点不变。
  const scene = design.sceneless===true || design.illustration ? null : design.coast!==undefined && !url ?
    el("g",{transform:"scale(1.666667 1.555556)"},coast(design.coast)) : template === 'ridge' ? Lake() : template === 'orbit' ? Orbit() : City();
  const banner = format === 'banner';
  const sheet = height * (!url && design.illustration ? .8 : 1);
  const book = format === 'handbook';
  const badge = format === 'badge';
  const picture = !url && design.illustration ? framed(design,format,width,height) : false
  const raised=badge && !!url && design.fit==='safe'
  const cropTop = { ridge: 400, orbit: 0, folio: 210 }[template];
  return el("g", {},
    el("rect", { width: width, height: height, fill: paper }),
    url ? background(item,design,url,width,height) :
      banner ? el("g", {},
        el("path", { d: 'M0 32H' + width + 'M0 968H' + width, stroke: accent, strokeWidth: "16" }),
        el("path", { d: 'M' + width * .14 + ' 500H' + width * .27 + ' M' + width * .73 + ' 500H' + width * .86, stroke: accent, strokeWidth: "8" }),
        scene ? el("svg", { x: width - height, width: height, height: height, viewBox: '0 ' + cropTop + ' 1000 1000' }, scene) : false) : badge || book ?
        (scene ? el("svg", { y: height * .44, width: width, height: height * .56, viewBox: '0 ' + cropTop + ' 1000 1000', preserveAspectRatio: "xMidYMid slice" }, scene) : false) :
        (scene ? el("svg", { width: width, height: height, viewBox: "0 0 1000 1400", preserveAspectRatio: "none" }, scene) : false),
    picture,
    badge && el("g", { fontFamily: "PingFang SC, Microsoft YaHei, sans-serif", transform: 'translate(80 ' + height * (raised ? .405 : .54) + ')' },
      el("rect", { width: "840", height: height * (raised ? .215 : .37), rx: "28", fill: "#fffdf5", opacity: ".97" }),
      // 制作术语不上成品。旧件没有标记，已确认的画面不变。
      !item.plainBadge && el("text", { x: "420", y: raised?54:98, fontSize: "38", fontWeight: "700", fill: "#385069", textAnchor: "middle" }, "胸牌母版"),
      el("text", { x: "420", y: raised?159:264, fontSize: raised?92:108, fontWeight: "700", fill: "#15304c", textAnchor: "middle" }, "〔姓名〕"),
      el("path", { d: raised?"M60 195H780":"M60 332H780", stroke: "#a0b1bf", strokeWidth: "3" }),
      el("g", { fontSize: "45", fill: "#385069" },
        el("text", { x: "66", y: raised?262:438 }, "编号　____"),
        el("text", { x: "466", y: raised?262:438 }, "分组　____"))),
    book && !design.pictureText && el("g", {},
      el("rect", { width: "46", height: height, fill: accent }),
      el("rect", { x: "76", y: height * .85, width: "368", height: "114", fill: paper }),
      el("text", { x: "260", y: height * .85 + 75, textAnchor: "middle", fontSize: "48", fontWeight: "700", letterSpacing: "12", fill: ink }, "研学手册")),
    format==='certificate' && el("g", { textAnchor: "middle", fill: ink, fontFamily: "PingFang SC, Microsoft YaHei, sans-serif" },
      el("rect", { x: "28", y: "28", width: width-56, height: sheet-56, fill: "none", stroke: accent, strokeWidth: "8" }),
      el("rect", { x: "44", y: "44", width: width-88, height: sheet-88, fill: "none", stroke: accent, strokeWidth: "2" }),
      el("text", { x: width/2, y: "180", fontSize: "92", fontWeight: "700", letterSpacing: "28" }, "研学证书"),
      el("text", { x: width/2, y: "300", fontSize: "50", fontWeight: "700" }, "〔姓名〕　同学"),
      el("text", { x: width/2, y: "372", fontSize: "32" }, "参加以下研学实践活动，完成全部课程，特发此证。")));
}

export type Glyphs=Record<'sans'|'serif',Record<string,string>>

// 输出与排版相同的字距和对齐。只替换文字，保留原有图层、图片和编辑热区。
function outline(node:Graphic,paths:Record<string,string>,parent:Graphic['attrs']={}) {
  const attrs={...parent,...node.attrs}
  if (node.tag!=='text') {
    for(const child of node.children) if(typeof child!=='string') outline(child,paths,attrs)
    return
  }
  const value=node.children.join('')
  const chars=Array.from(value)
  // 尚未保存的编辑可能包含新字，留作本机输入预览，保存时重新验证。
  if(chars.some(c=>!/^\s$/u.test(c) && !paths[c])) return
  const size=Number(attrs.fontSize)
  const spacing=Number(attrs.letterSpacing ?? 0)
  const advance=(c:string)=>size*(/^[ -~]$/.test(c) ? .58 : 1)+spacing
  const width=chars.reduce((sum,c)=>sum+advance(c),0)-spacing
  let x=Number(attrs.x)-width*(attrs.textAnchor==='middle' ? .5 : attrs.textAnchor==='end' ? 1 : 0)
  const children=[el('title',{},value)]
  for (const char of chars) {
    if(paths[char]) children.push(el('path',{d:paths[char]!,transform:'translate('+x+' '+attrs.y+') scale('+size/100+')'}))
    x+=advance(char)
  }
  node.tag='g'
  node.attrs=node.attrs.fill ? {fill:node.attrs.fill} : {}
  node.children=children
}

export function artwork(item:DeskItem, design:Design, url:(ref:NonNullable<Design['background']>)=>string,glyphs?:Glyphs) {
  const {width,height,boxes} = layout(item,design)
  const base = scenery(design, width, height, design.background && url(design.background), item)
  const layers = boxes.map(({layer,lines,style,x,left,top})=>layer==='logo'
    ? el('image',{href:url(design.logo!),x:left,y:top,width:style.size,height:style.size,preserveAspectRatio:'xMidYMid meet'})
    : el('g',{
      fill:style.color, textAnchor:{left:'start',center:'middle',right:'end'}[style.align],
      fontFamily:style.font==='serif' ? 'Songti SC, STSong, SimSun, serif' : 'PingFang SC, Microsoft YaHei, sans-serif',
      fontWeight:layer==='title'?800:600, fontSize:style.size
    },lines.map((line,i)=>el('text',{
      x,y:top+style.size*(.94+i*lineHeight),textLength:line.width,lengthAdjust:'spacingAndGlyphs',xmlSpace:'preserve'
    },line.text))))
  if (item.fixedFonts && glyphs) {
    outline(base,glyphs.sans)
    layers.forEach((layer,i)=>outline(layer,glyphs[boxes[i]!.style.font]))
  }
  return {width,height,root:el('g',{},base,layers)}
}
