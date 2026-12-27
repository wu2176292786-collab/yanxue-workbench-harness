import type {Edit,TextKey,Turn} from '../../desk-roles.ts'
import {current,type Design,type DeskItem} from './items.ts'
import {layerNames,layout,styleOf,changeStyle,type Layer} from './layout.ts'
import {printed} from './pictureText.ts'
import {canonical} from './draftRecovery.ts'

export function propose(item:DeskItem,design:Design,layer:Layer,turn?:Turn){
  if(!turn||turn.role!=='material-designer'||turn.version!==current(item).version||
    turn.layer!==layer||canonical(design)!==canonical(current(item).design))return
  const edits:Edit[]=[...(turn.edits??[])]
  if(!edits.length&&turn.change){
    const {field,value}=turn.change
    if(field==='color'||field==='size'){
      if(layer==='background'||layer==='logo')return
      edits.push({target:layer,property:field,value})
    }else edits.push({target:field,property:'text',value})
  }
  if(!edits.length)return
  let next=design
  const diff:string[]=[]
  const names={text:'',font:'字体',size:'字号',color:'颜色',x:'横向 %',y:'纵向 %',align:'对齐'}
  const format=(v:string|number|undefined)=>v==='serif'?(item.fixedFonts?'霞鹜文楷':'系统宋体'):v==='sans'?(item.fixedFonts?'思源黑体':'系统黑体'):v||'空'
  for(const {target,property,value} of edits){
    if(printed(design,target))return
    const before=property==='text'?design[target]:styleOf(next,target,item)[property]
    if(String(before)===value)continue
    if(property==='text')next={...next,[target]:value}
    else next=changeStyle(next,target,{[property]:['size','x','y'].includes(property)?Number(value):value},item)
    diff.push(layerNames[target]+names[property]+'　'+format(before)+' → '+format(value))
  }
  if(!diff.length||edits.some(e=>!next[e.target]))return
  const changed=new Set<TextKey>(edits.map(e=>e.target))
  const boxes=layout(item,next).boxes
  const risky=boxes.some((a,i)=>a.layer!=='logo'&&changed.has(a.layer)&&(a.overflow||boxes.some((b,j)=>
    i!==j&&a.left<b.left+b.width&&b.left<a.left+a.width&&a.top<b.top+b.height&&b.top<a.top+a.height)))
  return {next,diff,risky}
}
