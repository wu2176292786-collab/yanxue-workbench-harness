import { useDesk } from './context.tsx'
import { current, itemSize, findAsset, type DeskItem, type Design } from './items.ts'

export function DesignPreview({ item, design = current(item).design }: {item: DeskItem; design?: Design}) {
  const {doc} = useDesk()
  const size = itemSize(item)
  const image = findAsset(doc, design.background)
  if (current(item).blocked || (design.background && !image)) return <span>素材失效，无法预览</span>
  return <span className="md-art" style={{aspectRatio: size.w + '/' + size.h}}>
    {image && <img src={image.url} key={image.url} alt={image.filename}/>}
    <span>{design.title || '未填写标题'}</span>
  </span>
}
