import { crc32, deflateSync, inflateSync } from 'node:zlib'

// Deliberately narrow subset for the Office and image-edit renderers. No APNG,
// indexed color, 16-bit, interlace, color key, or partial transparency. Invalid
// inputs never grant protection. The decoder cannot inflate past the exact IHDR.
const signature=Buffer.from('89504e470d0a1a0a','hex')
function requirePng(ok:boolean):asserts ok {
  if(!ok)throw Error('无法无损保留原页文字。')
}
function paeth(left:number,top:number,diag:number) {
  const p=left+top-diag,a=Math.abs(p-left),b=Math.abs(p-top),c=Math.abs(p-diag)
  return a<=b&&a<=c?left:b<=c?top:diag
}
export function readOpaquePng(bytes:Uint8Array) {
  const b=Buffer.from(bytes.buffer,bytes.byteOffset,bytes.length)
  requirePng(b.length<=8*1024*1024&&b.subarray(0,8).equals(signature))
  let w=0,h=0,n=0,ended=false,closed=false,count=0
  const pieces:Buffer[]=[]
  for(let i=8;i<b.length;){
    requirePng(i+12<=b.length&&++count<=1024)
    const size=b.readUInt32BE(i),end=i+8+size
    requirePng(end+4<=b.length&&crc32(b.subarray(i+4,end))===b.readUInt32BE(end))
    const type=b.toString('latin1',i+4,i+8)
    if(i===8){
      requirePng(type==='IHDR'&&size===13)
      w=b.readUInt32BE(16);h=b.readUInt32BE(20)
      requirePng(w>=640&&h>=360&&w*h<=4_000_000&&Math.abs(w/h-16/9)<=.008&&
        b[24]===8&&(b[25]===2||b[25]===6)&&!b[26]&&!b[27]&&!b[28])
      n=b[25]===2?3:4
    } else if(type==='IDAT') {
      requirePng(!closed)
      pieces.push(b.subarray(i+8,end))
    } else if(type==='IEND') {
      requirePng(end+4===b.length&&size===0&&pieces.length>0)
      ended=true
    } else {
      requirePng(/^[a-z][a-zA-Z]{3}$/.test(type)&&!['tRNS','acTL','fcTL','fdAT','eXIf'].includes(type))
      if(pieces.length)closed=true
    }
    i=end+4
  }
  requirePng(ended)
  const stride=w*n+1, expected=stride*h
  const rows=inflateSync(Buffer.concat(pieces),{maxOutputLength:expected})
  requirePng(rows.length===expected)
  const pixels=Buffer.alloc(w*h*3)
  let dst=0
  for(let y=0;y<h;y++){
    const base=y*stride,filter=rows[base]
    requirePng(filter<=4)
    for(let x=0;x<w*n;x++) {
      const i=base+x+1,a=x>=n?rows[i-n]:0,b=y?rows[i-stride]:0,c=y&&x>=n?rows[i-stride-n]:0
      rows[i]+=filter===1?a:filter===2?b:filter===3?(a+b)>>1:filter===4?paeth(a,b,c):0
      if(n===4&&x%4===3)requirePng(rows[i]===255)
      else pixels[dst++]=rows[i]
    }
  }
  return {w,h,pixels}
}
export type Raster=ReturnType<typeof readOpaquePng>

export function writeOpaquePng({w,h,pixels}:Raster) {
  const chunk=(type:string,value:Buffer)=>{
    const b=Buffer.alloc(value.length+12)
    b.writeUInt32BE(value.length)
    b.write(type,4)
    value.copy(b,8)
    b.writeUInt32BE(crc32(b.subarray(4,b.length-4)),b.length-4)
    return b
  }
  const info=Buffer.alloc(13)
  info.writeUInt32BE(w);info.writeUInt32BE(h,4);info[8]=8;info[9]=2
  const raw=Buffer.alloc((w*3+1)*h)
  for(let y=0;y<h;y++)pixels.copy(raw,(w*3+1)*y+1,y*w*3,(y+1)*w*3)
  const out=Buffer.concat([signature,chunk('IHDR',info),chunk('IDAT',deflateSync(raw,{level:3})),chunk('IEND',Buffer.alloc(0))])
  requirePng(out.length<=8*1024*1024)
  return out
}

// Resample only the decorative model layer. Never resample the original glyphs.
export function fitBackdrop(image:Raster,w:number,h:number) {
  if(image.w===w&&image.h===h)return image
  const pixels=Buffer.alloc(w*h*3)
  for(let y=0;y<h;y++){
    const v=Math.max(0,(y+.5)*image.h/h-.5),top=Math.floor(v),bottom=Math.min(top+1,image.h-1),dy=v-top
    for(let x=0;x<w;x++){
      const u=Math.max(0,(x+.5)*image.w/w-.5),left=Math.floor(u),right=Math.min(left+1,image.w-1),dx=u-left
      for(let k=0;k<3;k++){
        const tl=image.pixels[(top*image.w+left)*3+k],tr=image.pixels[(top*image.w+right)*3+k]
        const bl=image.pixels[(bottom*image.w+left)*3+k],br=image.pixels[(bottom*image.w+right)*3+k]
        pixels[(y*w+x)*3+k]=Math.round((tl*(1-dx)+tr*dx)*(1-dy)+(bl*(1-dx)+br*dx)*dy)
      }
    }
  }
  return {w,h,pixels}
}
