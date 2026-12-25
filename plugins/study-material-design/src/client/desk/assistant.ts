import type {DeskItem,Design} from './items.ts'
import {changeStyle,layerNames,styleOf,type Layer} from './layout.ts'

export type AssistantIntent = 'preview'|'backgroundQuote'|'textQuote'|'background'|'logo'
type Answer = {reply:string; next?:Design; intent?:AssistantIntent}
const colors = new Map(Object.entries({
  蓝:'#245bea', 红:'#d83b3b', 绿:'#137879', 黑:'#000000', 白:'#ffffff', 黄:'#fcb650', 橙:'#ee701a', 紫:'#804dc7'
}))
const fields = new Map<string,Layer>([['主标题','title'],['标题','title'],['活动名','activity'],['日期','date'],['标识','logo']])

// 只执行完整匹配的单条本地指令。报价意向不包含原始输入，也不授权任何操作。
export function assistantReply(request:string, item:DeskItem, design:Design, layer:Layer):Answer {
  if (/^(?:预览整套|整套预览|套用整套|应用到整套)$/.test(request))
    return {intent:'preview',reply:'整套预览免费。请核对来源和逐件差异，确认前不会改稿。'}
  if (/^(?:重做|重画|生成|重新生成|换个)(?:一张)?(?:新的)?(?:宣传海报|海报|胸牌|手册|条幅)?(?:背景|底图|图片)$/.test(request))
    return {intent:'backgroundQuote',reply:'重新生成背景可能收费，须先查看报价并确认。尚未发起生成。'}
  if (/^(?:AI|智能)?(?:改写|润色|生成|扩写)(?:标题|文案|文字)$/.test(request))
    return {intent:'textQuote',reply:'生成文案可能收费，须先查看报价并确认。尚未发起处理。'}
  if (/删除|去掉|去除|擦掉|移除|抹掉|消除/.test(request) && /图|画|背景|照片/.test(request))
    return {intent:'background',reply:'无法直接删除合成图里的文字或物体。可换用获准底图，再单独添加文字。'}
  if (/^(?:替换|更换|换)(?:背景|底图|图片|图|标识)$/.test(request))
    return {intent:request.endsWith('标识')?'logo':'background',reply:'请从当前项目选择获准图片，保留其他图层。'}

  const instruction = request.replace(/^放大选中(的)?文字$/,'选中文字放大')
  const match = /^(?:请)?(?:把)?(主标题|标题|活动名|日期|标识|选中文字|选中的文字)?(放大(?:一点)?|(?:颜色)?(?:改为|改成|换成|设为).+)$/.exec(instruction)
  if (!match) return {reply:'想换掉什么？请选中具体图层，一次提一个要求，例如“标题改为海河探索记”或“换底图”。'}
  const [,subject,action] = match
  const target = fields.get(subject)
  if (target && target!==layer) return {reply:'请先选中'+layerNames[target]+'，再发送要求。当前稿未变。'}
  const name = layerNames[layer]
  if (layer==='background' || (layer==='logo' && !design.logo))
    return {reply:'请先选择有内容的图层，或在属性中更换获准图片。'}
  const style = styleOf(design,layer,item)
  if (action.startsWith('放大')) {
    if (!design[layer] || (layer==='logo' && subject?.includes('文字'))) return {reply:'请先选中要放大的文字。'}
    const size = Math.min(layer==='logo'?500:200,style.size+8)
    if (style.size>=size) return {reply:name+'已达到大小上限。'}
    return {reply:name+'已从 '+style.size+' 放大到 '+size+'。',next:changeStyle(design,layer,{size},item)}
  }
  if (layer==='logo') return {reply:'标识可以放大或替换，不能直接改色。',intent:'logo'}
  const value = action.replace(/^(?:颜色)?(?:改为|改成|换成|设为)/,'').trim()
  const color = /^#[a-f0-9]{6}$/i.test(value) ? value.toLowerCase() : colors.get(value.replace(/色$/,''))
  if (color && design[layer]) return {reply:name+'颜色已设为 '+color+'。',next:changeStyle(design,layer,{color},item)}
  if (color || !target || !value || value.length>200 || /色$|^#|[，,；;]|然后|并且|[并再同时](?:放大|缩小|改|换|生成|删除|重做)/.test(value) || action.startsWith('颜色'))
    return {reply:'请指定文字层和新内容。改色可用“改成蓝色”或六位色值，复杂内容请在编辑属性里填写。'}
  return {reply:'已修改'+name+'。',next:{...design,[layer]:value}}
}
