import {MATERIAL_BY_ID,defaultSizeIndex,sizeLabel} from '../studio/materials.ts'

export const formatNames: Record<string,string> = {
  poster:'海报', banner:'条幅', badge:'胸牌母版', handbook:'手册封面'
}

export function sizeOptions(id:string) {
  const material = MATERIAL_BY_ID.get(id)!
  const fixed = id==='banner' || id==='handbook'
  return material.sizes.flatMap((size,index)=>fixed && index!==defaultSizeIndex(material)
    ? [] : [{index,label:sizeLabel(size)}])
}
