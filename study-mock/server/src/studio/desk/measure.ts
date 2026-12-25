import sharp from 'sharp'
import type { Frame } from './framing.ts'

// 只在更换底图时读获准原件。缩略图仅用于测边，绘图仍用原件，不写回素材库。
export async function measureFrame(file:string):Promise<Frame> {
  const image = sharp(file)
  const {autoOrient:{width,height},format} = await image.metadata()
  if (format!=='jpeg' && format!=='png') throw Error('unsupported')
  const {data,info} = await image.autoOrient().resize(960,960,{fit:'inside',withoutEnlargement:true})
    .flatten({background:'#fff'}).toColourspace('srgb').raw().toBuffer({resolveWithObject:true})
  const w=info.width,h=info.height
  const rows=new Uint32Array(h),cols=new Uint32Array(w)
  for(let y=0;y<h;y++) for(let x=0;x<w;x++){
    const k=(y*w+x)*3
    if(Math.min(data[k]!,data[k+1]!,data[k+2]!)<243){rows[y]!++;cols[x]!++}
  }
  // 至少 1% 连续近白边，且结束处有清晰的色块分界。整张白纸、浅色渐变和过窄画芯不自动裁。
  function edges(counts:Uint32Array,span:number,pixels:number){
    const n=counts.length
    function scan(reverse:boolean){
      if(n<64) return 0
      for(let i=0;i<n*.45;i++){
        const ink=counts[reverse?n-i-1:i]!/span
        if(ink>.01){
          const next=counts[reverse?n-i-2:i+1]!/span
          return i>=n*.01 && Math.max(ink,next)>.55 ? Math.ceil((i+2)*pixels/n) : 0
        }
      }
      return 0
    }
    const a=scan(false),b=scan(true)
    return a+b>pixels*.8 ? [0,pixels] as const : [a,pixels-a-b] as const
  }
  const [x,w0]=edges(cols,h,width),[y,h0]=edges(rows,w,height)
  return {width,height,x,y,w:w0,h:h0}
}
