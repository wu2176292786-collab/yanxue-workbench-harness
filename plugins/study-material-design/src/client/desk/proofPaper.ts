// Keep the raw gateway image intact. The reviewed crop and contrast layer are
// sent to both the proof and the press worker. All text stays in the sheet.
export function bannerCrop(width:number,height:number,position:number){
  const crop=Math.round(width*70/800)
  if(width<1478||crop>height||!Number.isFinite(position)||position<0||position>100)
    throw Error('原图尺寸或取景位置不适合 8 米条幅制版，请更换底图')
  return {top:Math.round((height-crop)*position/100),crop}
}

export async function proofPaper(input:Blob,banner:boolean,ink:boolean,position:number){
  if(!banner&&!ink)return input
  const bitmap=await createImageBitmap(input)
  try{
    const w=bitmap.width
    const {top,crop:h}=banner?bannerCrop(w,bitmap.height,position):{top:0,crop:bitmap.height}
    const canvas=document.createElement('canvas')
    canvas.width=w
    canvas.height=h
    const c=canvas.getContext('2d',{alpha:false})
    if(!c)throw Error('设备无法创建校样')
    c.fillStyle='#f7f4e9'
    c.fillRect(0,0,w,h)
    c.drawImage(bitmap,0,top,w,h,0,0,w,h)
    if(ink){
      const wash=(horizontal:boolean,stops:number[][])=>{
        const g=c.createLinearGradient(0,0,horizontal?w:0,horizontal?0:h)
        for(const [at,alpha] of stops)g.addColorStop(at,'rgba(8,53,47,'+alpha+')')
        c.fillStyle=g
        c.fillRect(0,0,w,h)
      }
      if(banner){
        wash(true,[[0,0],[.21,.04],[.41,.84],[.59,.84],[.79,.04],[1,0]])
        wash(false,[[0,0],[.56,0],[.84,.64],[1,.76]])
      }else wash(false,[[0,.83],[.17,.70],[.24,.54],[.40,0],[.73,0],[1,.32]])
    }
    return await new Promise<Blob>((resolve,reject)=>canvas.toBlob(
      blob=>blob?resolve(blob):reject(Error('无法生成校样底图')),'image/png'))
  }finally{bitmap.close()}
}
