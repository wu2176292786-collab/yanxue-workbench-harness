import type { DeskDoc } from './api.ts'
import type { DeskItem } from './items.ts'

type Format = Pick<DeskItem,'materialId'|'sizeIndex'>

export function pressLimit(doc:DeskDoc,{materialId,sizeIndex}:Format) {
  if (materialId!=='banner') return '该品类不支持专用制版，请另行制作'
  if (sizeIndex!==7) return '该规格不支持制版，仅支持 800 × 70 cm 条幅，请按原尺寸另行制作'
  const cap=doc.pressCapability
  if (cap?.bannerSizeIndex===sizeIndex) {
    if (cap.state==='closed') return '专用制版未开放，请另行制作'
    if (cap.state==='offline') return '制版服务暂不可用，请稍后重新检查'
    if (cap.state==='available') return ''
  }
  return '制版状态未知，请刷新后重新检查'
}

export function PressNotice({doc,materialId,sizeIndex}:{doc:DeskDoc} & Format) {
  return <small>{pressLimit(doc,{materialId,sizeIndex}) || '标准条幅需定稿并核对素材后，由项目所有者制版'}</small>
}
