import {onNewPicture,printed} from './pictureText.ts'
import {textLayers} from './transfer.ts'
import {supportsFit} from './framing.ts'
import {FitOptions} from './FitOptions.tsx'
import {DesignAssistant} from './DesignAssistant.tsx'
import {useState} from 'react'
import {AlignCenter, AlignLeft, AlignRight} from 'lucide-react'
import {useDesk} from './context.tsx'
import {current, dimensions, itemLabel, findAsset, designAvailable, statuses, type DeskItem, type Design} from './items.ts'
import type {Draft} from './useDraft.ts'
import type {Editor} from './useDesignEditor.ts'
import {alignLayer, changeStyle, layerNames, styleOf, type Layer} from './layout.ts'
import {Artboard} from './Artboard.tsx'
import {paletteOf} from './palette.ts'
import {visuals} from './visual.ts'

function AssetPicker({source,design,editor,disabled,item}:{item:DeskItem;source:'background'|'logo';design:Design;editor:Editor;disabled:boolean}) {
  const {doc} = useDesk()
  const asset = findAsset(doc,design[source] ?? null)
  return <div>
    <label>{layerNames[source]}
      <select id={'md-input-'+source} aria-label={layerNames[source]} disabled={disabled}
        value={asset?.id ?? ''} onFocus={()=>editor.select(source)} onChange={e=>{
          const selected = doc.assets.find(a => a.id === e.target.value)
          const ref = selected ? {id:selected.id, ownerId:selected.ownerId, version:selected.version} : null
          editor.select(source)
          const next=source==='background' ? onNewPicture(design,ref) : {...design,logo:ref}
          if (source==='background') {
            if (ref && supportsFit(item.materialId)) next.fit=design.fit ?? 'safe'
            else delete next.fit
          }
          editor.update(next)
        }}>
        <option value="">{source==='logo'?'不添加标识':'移除底图，保留可编辑文字'}</option>
        {doc.assets.map(a=><option value={a.id} key={a.id}>{a.filename}</option>)}
      </select>
    </label>
    {asset && <details><summary>素材来源 · {asset.filename}</summary>
      <small>所有者　{asset.ownerId}<br/>版本　{asset.version}</small>
    </details>}
    {source==='background' && asset && <small>合成图中的文字不能单独编辑，可另加标题、活动名和日期。</small>}
  </div>
}

function NumberField({value,min,max,change}:{value:number;min:number;max:number;change(n:number):void}) {
  // 允许逐位输入，临时空值及未达下限的首位不写入草稿。
  const [pending,setPending] = useState<string>()
  return <input type="number" min={min} max={max} step="any" value={pending ?? value}
    onBlur={()=>setPending(undefined)} onChange={e=>{
      const n=e.target.valueAsNumber
      if (n>=min && n<=max) {
        change(n)
        setPending(undefined)
      } else setPending(e.target.value)
    }}/>
}

function Properties({item,design,editor,disabled}:{item:DeskItem;design:Design;editor:Editor;disabled:boolean}) {
  const {layer,update} = editor
  if (layer==='background') return <small>替换底图保留文字和标识，可在下方核对排版。</small>
  if (printed(design,layer)) return <small>文字已画入图片，请更换无字底图后再排版。</small>
  if (layer==='logo' && !design.logo) return <small>请从当前项目获准素材中选择标识。</small>
  const style = styleOf(design,layer,item)
  const patch = (next:Partial<typeof style>)=>update(changeStyle(design,layer,next,item))
  const limit = layer==='logo'?500:200
  return <fieldset className="md-properties" disabled={disabled}>
    <legend>{layerNames[layer]}属性</legend>
    <div className="md-line">
      {layer!=='logo' && <label>字体<select value={style.font} onChange={e=>patch({font:e.target.value as typeof style.font})}>
        <option value="sans">{item.fixedFonts?'思源黑体':'系统黑体'}</option><option value="serif">{item.fixedFonts?'霞鹜文楷':'系统宋体'}</option>
      </select></label>}
      <label>{layer==='logo'?'标识大小':'字号'}
        <NumberField min={12} max={limit} value={style.size} change={size=>patch({size})}/>
      </label>
      {layer!=='logo' && <label>颜色<input type="color" value={style.color} onChange={e=>patch({color:e.target.value})}/></label>}
    </div>
    <div className="md-line">
      {(['x','y'] as const).map(key=><label key={key}>{key==='x'?'横向 %':'纵向 %'}
        <NumberField min={0} max={100} value={style[key]} change={n=>patch({[key]:n})}/>
      </label>)}
    </div>
    <div className="md-line">
      {([['left','居左',AlignLeft],['center','居中',AlignCenter],['right','居右',AlignRight]] as const).map(([align,label,Icon])=>
        <button type="button" key={align} aria-label={label+'对齐'} title={label+'对齐'} aria-pressed={style.align===align}
          onClick={()=>update(alignLayer(design,layer,align,item))}><Icon size={16}/></button>)}
    </div>
  </fieldset>
}

const roles=['文字','强调','纸色']
function PaletteEditor({design,editor,disabled}:{design:Design;editor:Editor;disabled:boolean}) {
  const {doc}=useDesk()
  if (design.coast!==undefined) return <small>固定插画自带配色。换用左侧模板后可单独调整。</small>
  const colors=paletteOf(design)
  const project=visuals(doc).at(-1)?.palette
  // 沿用原配色的文字一起换，单独改过颜色的图层保持不变。
  const recolor=(next:[string,string,string])=>editor.update({...design,palette:next,
    styles:design.styles && Object.fromEntries(Object.entries(design.styles).map(([key,style])=>{
      const index=colors.indexOf(style.color)
      return [key,index<0 ? style : {...style,color:next[index]!}]
    }))})
  const adjusted=project && colors.some((color,i)=>color!==project[i])
  return <fieldset className="md-properties" disabled={disabled}>
    <legend>整件配色</legend>
    <div className="md-line">{colors.map((color,i)=><label key={i}>{roles[i]}
      <input type="color" aria-label={'整件'+roles[i]+'颜色'} value={color}
        onChange={e=>recolor(colors.map((c,n)=>n===i ? e.target.value : c) as [string,string,string])}/></label>)}</div>
    {adjusted && <div className="md-line"><small>本件配色已单独调整，不影响其他物料</small>
      <button type="button" onClick={()=>recolor([...project])}>恢复项目配色</button></div>}
  </fieldset>
}

export function DesignEditor({item,draft,editor,remove}:{item:DeskItem;draft:Draft;editor:Editor;remove():void}) {
  const {doc} = useDesk()
  const {design,disabled,saving,error,dirty,save} = draft
  const version = current(item)
  if (!design || !designAvailable(doc,design)) return <p role="alert">素材已变更或失去使用权限，暂时无法查看此稿。</p>
  const {chat,setChat} = editor
  const show = (open:boolean)=>setChat({...chat,open})
  return <>
    <Artboard key={item.id} item={item} design={design} disabled={disabled}
      editor={{...editor,select:layer=>{show(false); editor.select(layer)}}}/>
    {editor.right && <section className="md-inspector">
      <div><strong>{itemLabel(item)}</strong><small>{dimensions(item)} · {statuses[item.status]}</small></div>
      {item.materialId==='badge' && <small>仅制作胸牌母版，姓名、编号与分组为占位内容。请勿填写实名信息。</small>}
      {item.materialId==='certificate' && <small>仅制作证书版面，姓名为占位内容。请勿填写实名信息。</small>}
      {item.materialId==='handbook' && <small>仅设计手册封面，活动名可填写项目名称。</small>}
      <div className="md-line">
        <button type="button" aria-pressed={!chat.open} onClick={()=>show(false)}>编辑属性</button>
        <button type="button" aria-pressed={chat.open} onClick={()=>show(true)}>设计助手</button>
      </div>
      <div className="md-line md-tabs">
        {(Object.keys(layerNames) as Layer[]).map(layer=>
          <button type="button" key={layer} onClick={()=>editor.select(layer)} aria-pressed={editor.layer===layer}>{layerNames[layer]}</button>)}
      </div>
      {chat.open ? <DesignAssistant key={item.id} item={item} design={design} editor={editor} disabled={disabled}/> : <>
        {textLayers.map(layer=>
          <label key={layer}>{layerNames[layer]}{printed(design,layer) && ' · 图内文字，请先更换无字底图'}
            <textarea rows={layer==='body'?3:1} id={'md-input-'+layer} disabled={disabled || printed(design,layer)} maxLength={200} value={design[layer] ?? ''}
              onFocus={()=>editor.select(layer)} onChange={e=>editor.update({...design,[layer]:e.target.value})}
              placeholder={'填写'+layerNames[layer]}/>
          </label>)}
        <Properties item={item} design={design} editor={editor} disabled={disabled}/>
        <PaletteEditor design={design} editor={editor} disabled={disabled}/>
        <AssetPicker item={item} source="logo" design={design} editor={editor} disabled={disabled}/>
        <AssetPicker item={item} source="background" design={design} editor={editor} disabled={disabled}/>
        <FitOptions item={item} design={design} editor={editor} disabled={disabled}/>
        {!doc.assets.length && <small>本项目暂无可用图片，可以先排版。</small>}
      </>}
      <div className="md-save">
        <button type="button" className="md-primary" disabled={disabled || saving || draft.conflict || (!dirty && version.version>0)}
          onClick={()=>void save()}>保存草稿</button>
        {error ? <span role="alert">{error}</span> : <small role="status">
          {saving?'正在保存…':dirty?'有未保存修改':version.version?'已保存 · 第 '+version.version+' 版':'尚未保存草稿'}
        </small>}
      </div>
      {!disabled && <button type="button" disabled={saving} onClick={remove}>{version.version?'移除此件':'撤销新增'}</button>}
    </section>}
  </>
}
