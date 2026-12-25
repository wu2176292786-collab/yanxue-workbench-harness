import {MATERIAL_BY_ID,defaultSizeIndex,sizeLabel} from '../studio/materials.ts'

export const formatNames: Record<string,string> = {
  poster:'海报', banner:'条幅', badge:'胸牌母版', handbook:'手册封面'
}

const bannerFormats = [
  {w:800,h:70,long:false,bleed:3,ppi:75,width:23640,height:2085},
  {w:1200,h:100,long:true,bleed:3,ppi:75,width:35451,height:2971},
] as const
export type BannerFormat = typeof bannerFormats[number]

export function bannerFormat(item:{materialId:string;sizeIndex:number},longBanner=false) {
  if (item.materialId!=='banner') return
  const size=MATERIAL_BY_ID.get('banner')!.sizes[item.sizeIndex]
  if (size?.unit!=='cm') return
  return bannerFormats.find(f=>f.w===size.w && f.h===size.h && (!f.long || longBanner))
}

export function sizeOptions(id:string,longBanner=false) {
  const material = MATERIAL_BY_ID.get(id)!
  return material.sizes.flatMap((size,index)=>{
    if (id==='handbook' && index!==defaultSizeIndex(material)) return []
    if (id==='banner' && !bannerFormat({materialId:id,sizeIndex:index},longBanner)) return []
    return [{index,label:sizeLabel(size)}]
  })
}
