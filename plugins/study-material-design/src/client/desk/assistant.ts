import {textLayers} from './transfer.ts'
import type {Direction} from './visual.ts'
import {paletteOf} from './palette.ts'
import {formatNames} from './formats.ts'
import type {DeskDoc} from './api.ts'
import {findAsset,type DeskItem,type Design} from './items.ts'
import {alignLayer,changeStyle,layerNames,styleOf,type Layer} from './layout.ts'

export type AssistantIntent = 'preview'|'backgroundQuote'|'textQuote'|'background'|'logo'|'palette'
export type Answer = {reply:string; next?:Design; intent?:AssistantIntent}
const colors = new Map(Object.entries({
  蓝:'#245bea', 深蓝:'#063d5b', 红:'#d83b3b', 绿:'#137879', 黑:'#000000', 白:'#ffffff', 黄:'#fcb650', 橙:'#ee701a', 紫:'#804dc7'
}))
const fields = new Map<string,Layer>([['主标题','title'],['标题','title'],['副标题','subtitle'],['正文','body'],['活动名','activity'],['日期','date'],['标识','logo']])

export function logoReply(asset:DeskDoc['assets'][number],design:Design,doc:DeskDoc):Answer {
  const {id,version,ownerId,filename}=asset
  const before=findAsset(doc,design.logo ?? null)
  if (before?.id===id) return {reply:'当前已使用该标识。'}
  return {reply:'标识 · '+(before?.filename ?? '未添加')+' → '+filename,
    next:{...design,logo:{id,version,ownerId}}}
}

export function paletteReply({name,palette}:Direction,design:Design):Answer {
  let next:Design={...design,palette}
  for (const layer of textLayers) {
    if (design.styles?.[layer]) next=changeStyle(next,layer,{color:palette[layer==='activity'?1:0]})
  }
  return {reply:'本件配色 · '+paletteOf(design).join(' ')+' → '+name+' '+palette.join(' '),next}
}

// 只执行完整匹配的单条本地指令。报价意向不包含原始输入，也不授权任何操作。
export function assistantReply(request:string, item:DeskItem, design:Design, layer:Layer, doc:DeskDoc):Answer {
  if (/^(?:请|帮我|我想)?(?:(?:看(?:看|一下)?|预览)整套(?:效果)?|整套预览|套用整套|应用到整套)[。！!]?$/.test(request))
    return {intent:'preview',reply:'整套预览免费。请核对来源和逐件差异，确认前不会改稿。'}
  const generate=/^(?:重做|重画|生成|重新生成|换个)(?:一张)?(?:新的)?((?:宣传)?海报|胸牌|手册|条幅)?(?:背景|底图|图片)$/.exec(request)
  const material=generate?.[1]?.replace(/^宣传/,'')
  if (material && !formatNames[item.materialId]?.includes(material))
    return {reply:'当前选中的是'+item.name+'。请先选中'+material+'，再发送要求。'}
  if (generate || /^(?:请|帮我|我想)?(?:更换|替换|换个?)(?:一张|张)?(?:新的?)?底图[。！!]?$/.test(request))
    return {intent:'backgroundQuote',reply:'重新生成背景可能收费，须先查看报价并确认。尚未发起生成。'}
  if (/^(?:AI|智能)?(?:改写|润色|生成|扩写)(?:标题|文案|文字)$/.test(request))
    return {intent:'textQuote',reply:'生成文案可能收费，须先查看报价并确认。尚未发起处理。'}
  if (/^(?:确认|同意|批准|直接生成|立即生成|开始生成)/.test(request))
    return {reply:'对话不能代替付费确认。请在后台任务中核对物料、发送内容和费用上限，再单独确认。'}
  if (/删除|去掉|去除|擦掉|移除|抹掉|消除/.test(request) && /图|画|背景|照片/.test(request))
    return {intent:'background',reply:'无法直接删除合成图里的文字或物体。可换用获准底图，再单独添加文字。'}
  if (/^(?:替换|更换|换)(?:背景|图片|图|标识)$/.test(request))
    return {intent:request.endsWith('标识')?'logo':'background',reply:'请从当前项目选择获准图片，保留其他图层。'}

  const palette=/^(?:请)?(?:换个?配色|更换配色|配色(?:换成|改为|改成)(.+))$/.exec(request)
  if (palette) {
    const direction=doc.directions?.find(d=>d.name===palette[1])
    return direction ? paletteReply(direction,design) : {intent:'palette',reply:'想给当前件换哪组配色？版式和图片会保留。'}
  }
  const replacement=/^(?:请)?(?:把)?(?:标识|校徽|机构标识)(?:换成|改为|改成|替换为)\s*(.+)$/.exec(request)
  if (replacement) {
    const name=replacement[1].trim()
    const matches=doc.assets.filter(a=>a.filename===name || a.filename.replace(/\.(?:png|jpe?g)$/i,'')===name)
    if (matches.length!==1) return {intent:'logo',reply:'请从本项目获准图片中选择一个明确的标识。'}
    return logoReply(matches[0],design,doc)
  }

  if (/^(?:主?标题)?(?:居中|缩小一点|小一点)$/.test(request)) {
    const target=request.includes('标题')?'title':layer
    if(target==='background'||!design[target])return {reply:'请先选择有内容的图层。'}
    const size=styleOf(design,target,item).size
    if(request.endsWith('居中'))return {reply:layerNames[target]+'水平居中',next:alignLayer(design,target,'center',item)}
    if(size<=12)return {reply:'已经是最小字号。'}
    return {reply:layerNames[target]+'大小 · '+size+' → '+Math.max(12,size-8),next:changeStyle(design,target,{size:Math.max(12,size-8)},item)}
  }
  const instruction = request.replace(/^(?:请)?放大(?:选中的?)?(主标题|标题|副标题|正文|活动名|日期|标识|文字)(一点)?$/,
    (_,name)=> (name==='文字'?'选中文字':name)+'放大')
  const match = /^(?:请)?(?:把)?(?:选中的?)?(主标题|标题|副标题|正文|活动名|日期|标识|选中文字|选中的文字)?(放大(?:一点)?|(?:颜色)?(?:改为|改成|换成|设为).+)$/.exec(instruction)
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
    return {reply:name+'大小 · '+style.size+' → '+size,next:changeStyle(design,layer,{size},item)}
  }
  if (layer==='logo') return {reply:'标识可以放大或替换，不能直接改色。',intent:'logo'}
  const value = action.replace(/^(?:颜色)?(?:改为|改成|换成|设为)/,'').trim()
  if (/还是|或者|[?？]/.test(value)) return {reply:'想采用哪一个？请只写一项明确的修改。'}
  const color = /^#[a-f0-9]{6}$/i.test(value) ? value.toLowerCase() : colors.get(value.replace(/色$/,''))
  if (color && design[layer]) return {reply:name+'颜色 · '+style.color+' → '+color,next:changeStyle(design,layer,{color},item)}
  if (color || !target || !value || value.length>200 || /色$|^#|[，,；;]|然后|并且|[并再同时](?:放大|缩小|改|换|生成|删除|重做)/.test(value) || action.startsWith('颜色'))
    return {reply:'请指定文字层和新内容。改色可用“改成蓝色”或六位色值，复杂内容请在编辑属性里填写。'}
  return {reply:name+' · '+(design[layer] || '未填写')+' → '+value,next:{...design,[layer]:value}}
}
