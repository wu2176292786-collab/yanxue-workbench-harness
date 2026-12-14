import { criticalKinds } from './showcase-checks.ts'
import { fitBackdrop, readOpaquePng, writeOpaquePng, type Raster } from './showcase-png.ts'

export type LockedRow={ text:string; top:number; bottom:number }
const emu=914400
// Recognize only vectorPrint.ts's schoolPresentation interior slide. The full
// ordered shape sequence and dimensions must agree. Do not guess positions on
// arbitrary imports, edited/moved boxes, groups, tables, hidden or rotated text.
export function schoolRows(xml:string,decode:(s:string)=>string):LockedRow[]|undefined {
  if(xml.length>100_000 || /<(?:p:(?:grpSp|graphicFrame|pic|cxnSp|timing)|a:(?:fld|br|tab)|!)[\s>:/\[]|<mc:|<!\[CDATA\[|\b(?:hidden|rot|flipH|flipV|vert|baseline)=/.test(xml) ||
    !xml.includes('<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>'))return
  const shapes=Array.from(xml.matchAll(/<p:sp>([\s\S]*?)<\/p:sp>/g),m=>m[1])
  const count=(shapes.length-5)/2
  if(!Number.isInteger(count)||count<1||count>5||(xml.match(/<a:t\b/g)??[]).length!==3+count)return
  const at=(i:number,geom:string,x:number,y:number,w:number,h:number)=>{
    const m=/<a:xfrm><a:off x="(\d+)" y="(\d+)"\/><a:ext cx="(\d+)" cy="(\d+)"\/><\/a:xfrm>/.exec(shapes[i])
    return !!m&&shapes[i].includes('<a:prstGeom prst="'+geom+'">')&&
      [x,y,w,h].every((v,k)=>Math.abs(v*emu-Number(m[k+1]))<=1)
  }
  if(!at(0,'rect',0,0,13.33,.12)||!at(1,'rect',.62,.28,12.09,.9)||!at(2,'line',.62,7.02,12.09,0)||
    !at(3,'rect',.62,7.11,11.39,.2)||!at(4,'rect',12.33,7.10,.38,.2))return
  const rows:LockedRow[]=[]
  const add=(i:number,y:number,h:number,size:number)=>{
    const run=/<a:t>([^<]+)<\/a:t>/.exec(shapes[i])
    if(!run||!shapes[i].includes('sz="'+size+'"')||!shapes[i].includes('lIns="0" tIns="0" rIns="0" bIns="0"'))return false
    const text=decode(run[1])
    if(!text.trim()||text.length>300||/[\r\n]/.test(text))return false
    if(criticalKinds(text).length)rows.push({text,top:(y-.03)/7.5,bottom:(y+h+.03)/7.5})
    return true
  }
  if(!add(1,.28,.9,3600))return
  const rowH=(5.6-.14*(count-1))/count
  for(let i=0;i<count;i++){
    const index=5+2*i,y=1.28+i*(rowH+.14)
    if(!at(index,'roundRect',.62,y,12.09,rowH)||!at(index+1,'rect',.94,y+.04,11.45,rowH-.08)||
      !add(index+1,y,rowH,count===1?3200:i===0&&count<=3?2800:2400))return
  }
  if(rows.length)return rows
}

function bounds(image:Raster,row:LockedRow) {
  return {x0:Math.floor(.59/13.333333*image.w),x1:Math.ceil(12.74/13.333333*image.w),
    y0:Math.floor(row.top*image.h),y1:Math.ceil(row.bottom*image.h)}
}

// Require blank margins AND contrasting ink within each native block. Otherwise
// the Office renderer may have overflowed the box or not rendered the text.
function hasSafeBorder(image:Raster,row:LockedRow) {
  const {w,pixels}=image
  const {x0,x1,y0,y1}=bounds(image,row)
  const corner=(y0*w+x0)*3
  const different=(idx:number,ref:number,limit:number)=>[0,1,2].some(k=>Math.abs(pixels[idx+k]-pixels[ref+k])>limit)
  for(let y=y0;y<y1;y++)for(const x of [x0,x1-1])if(different((y*w+x)*3,corner,12))return false
  for(let x=x0;x<x1;x++)for(const y of [y0,y1-1])if(different((y*w+x)*3,corner,12))return false
  const inset=Math.ceil(w*.02),ref=(Math.floor((y0+y1)/2)*w+x0+inset)*3
  let ink=0
  for(let y=y0+Math.ceil(image.h*.012);y<y1-Math.ceil(image.h*.012);y++)
    for(let x=x0+inset;x<x1-inset;x++)if(different((y*w+x)*3,ref,65)&&++ink>=25)return true
  return false
}

export function coverRows(source:Uint8Array,rows:LockedRow[]) {
  const image=readOpaquePng(source)
  if(!rows.length||!rows.every(row=>hasSafeBorder(image,row)))throw Error('原页文字边界无法确认。')
  for(const row of rows){
    const {x0,x1,y0,y1}=bounds(image,row)
    for(let y=y0;y<y1;y++)image.pixels.fill(Buffer.from([229,237,233]),(y*image.w+x0)*3,(y*image.w+x1)*3)
  }
  return writeOpaquePng(image)
}

export function restoreRows(source:Uint8Array,candidate:Uint8Array,rows:LockedRow[]) {
  const original=readOpaquePng(source)
  const output=fitBackdrop(readOpaquePng(candidate),original.w,original.h)
  for(const row of rows){
    const {x0,x1,y0,y1}=bounds(original,row)
    for(let y=y0;y<y1;y++){
      const offset=(y*original.w+x0)*3
      original.pixels.copy(output.pixels,offset,offset,(y*original.w+x1)*3)
    }
  }
  return writeOpaquePng(output)
}

export function reservation(rows:LockedRow[]){
  const slots=rows.map(row=>Math.round(row.top*100)+'% 至 '+Math.round(row.bottom*100)+'%').join('、')
  return '原页的浅灰绿色横条是系统保留区，位于距顶部 '+slots+'，横跨页面宽度 4% 至 96%。原位保留这些空区，不在其中写字、绘图，不在其他位置猜测或补写内容；其余区域重新设计，周围保留间距。'
}
