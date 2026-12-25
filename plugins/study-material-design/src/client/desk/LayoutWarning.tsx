import {layerNames,type layout} from './layout.ts'

export function LayoutWarning({boxes}:{boxes:ReturnType<typeof layout>['boxes']}) {
  const outside = boxes.filter(b=>b.overflow).map(b=>layerNames[b.layer])
  const overlap = boxes.filter(a=>boxes.some(b=>a!==b &&
    a.left < b.left+b.width && b.left < a.left+a.width &&
    a.top < b.top+b.height && b.top < a.top+a.height
  )).map(b=>layerNames[b.layer])
  if (!outside.length && !overlap.length) return null
  return <span role="alert">
    {!!outside.length && outside.join('、')+'超出安全线。'}
    {!!overlap.length && overlap.join('、')+'的图层可能重叠。'}
    请移动或缩小。
  </span>
}
