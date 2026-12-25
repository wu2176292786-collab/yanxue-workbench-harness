import {useDesk} from './context.tsx'
import {current,findAsset,itemSize,type DeskItem,type Design} from './items.ts'
import {frameFor,originalFrame,placement,supportsFit,type Fit} from './framing.ts'
import type {Editor} from './useDesignEditor.ts'

export function FormatAdvice({item}:{item?:DeskItem|null}) {
  if(!item) return null
  if(item.materialId==='badge') return <small>姓名区在中部，请把主插画留在底部三分之一。</small>
  if(item.materialId==='handbook') return <small>封面需铺到四边，选图后可去除白边。</small>
  if(item.materialId!=='banner') return null
  const {w,h}=itemSize(item)
  return <small>整幅按 75 PPI 需约 {Math.round(w*75/2.54)} × {Math.round(h*75/2.54)} 像素。模型返回尺寸可能不同。
    比例不符时居中铺满会裁掉上下或左右画面，可改用两端插画。</small>
}

export function FitOptions({item,design,editor,disabled}:{item:DeskItem;design:Design;editor:Editor;disabled:boolean}) {
  const {doc}=useDesk()
  const asset=findAsset(doc,design.background)
  if(asset&&design.pictureText)return <small>完整显示含字原图，不裁边。原图 {asset.width} × {asset.height} 像素，与成品比例不同时会留边。</small>
  if(!asset || !supportsFit(item.materialId)) return null
  const {materialId}=item
  const banner=materialId==='banner', badge=materialId==='badge'
  const {w,h}=itemSize(item)
  const minW=Math.round(w*75/2.54), minH=Math.round(h*75/2.54)
  const mode=design.fit ?? 'cover'
  const f=frameFor(item,design)
  const {width,height}=originalFrame(item,design) ?? asset
  const measured=mode==='cover'?{width,height,x:0,y:0,w:width,h:height}:f
  const plan=measured && placement(item,mode,measured)
  const inset=f && placement(item,'inset',f)
  return <div className="md-tools">
    <label>{badge?'姓名区位置':'底图排法'}
      <select disabled={disabled} value={mode} onChange={e=>editor.update({...design,fit:e.target.value as Fit})}>
        <option value="safe">{badge?'居中 · 露出下方插画':banner?'自动适配 · 宽度不足时分放两端':'识别白边后铺满'}</option>
        {banner && <option value="inset">两端小幅插画 · 中间留给标题</option>}
        <option value="cover">{badge?'靠下 · 原版':'居中铺满 · 不去白边'}</option>
      </select>
    </label>
    {!badge && <small>原图 {width} × {height} 像素。
      {f && (f.x || f.y || f.w!==f.width || f.h!==f.height) ? '去边后 '+f.w+' × '+f.h+' 像素。' : ''}
      {!plan ? (current(item).design===design?'未能测量白边，请核对原图。':'保存后显示测量结果。') :
        plan.split ? '图片从中间分开，请核对两端主体。' :
        plan.h>1.01 ? '上下合计裁去约 '+Math.round((1-1/plan.h)*100)+'%。' :
        plan.w>1.01 ? '左右合计裁去约 '+Math.round((1-1/plan.w)*100)+'%。' : ''}
    </small>}
    {plan && !badge && <small>当前约 {Math.floor(plan.ppi)} PPI。
      {banner && plan.ppi<75 ? '低于 75 PPI，不能按当前排法制版。' : ''}
      {banner && mode==='safe' && plan.split && plan.ppi>=75 && f && (f.w<minW || f.h<minH) &&
        '大幅排法需 '+minW+' × '+minH+' 像素，请改选两端小幅插画。'}
      {banner && mode==='safe' && plan.ppi<75 && inset && inset.ppi>=75 && '可选两端小幅插画，预计约 '+Math.floor(inset.ppi)+' PPI。'}
      {!banner && plan.ppi<300 && '手册建议至少 300 PPI。'}
    </small>}
  </div>
}
