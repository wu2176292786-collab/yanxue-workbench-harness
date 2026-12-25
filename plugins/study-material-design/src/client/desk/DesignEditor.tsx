import {permitsLettering,printed} from './pictureText.ts'
import {textLayers} from './transfer.ts'
import {PageProperties} from './PageProperties.tsx'
import {AssetPicker, AssetUpload} from './AssetPicker.tsx'
import {FitOptions} from './FitOptions.tsx'
import {DesignAssistant} from './DesignAssistant.tsx'
import {useState} from 'react'
import {AlignCenter, AlignLeft, AlignRight} from 'lucide-react'
import {useDesk} from './context.tsx'
import {current, dimensions, itemLabel, designAvailable, statusLabel, type DeskItem, type Design} from './items.ts'
import type {Draft} from './useDraft.ts'
import type {Editor} from './useDesignEditor.ts'
import {alignLayer, changeStyle, layerNames, styleOf, type Layer} from './layout.ts'
import {Artboard} from './Artboard.tsx'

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
  if (layer==='logo' && !design.logo) return <small>请从当前项目获准素材中选择标识。</small>
  const style = styleOf(design,layer,item)
  const patch = (next:Partial<typeof style>)=>update(changeStyle(design,layer,next,item))
  const limit = layer==='logo'?500:200
  return <fieldset className="md-properties" disabled={disabled}>
    <legend>{layerNames[layer]}属性</legend>
    <div className="md-line">
      {layer!=='logo' && <label>字体<select value={style.font} onChange={e=>patch({font:e.target.value as typeof style.font})}>
        <option value="sans">系统黑体</option><option value="serif">系统宋体</option>
      </select></label>}
      <label>{layer==='logo'?'标识大小（等比）':'字号'}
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

import {CalendarDays,ChevronRight,LockKeyhole,Copy,Image,ImagePlus,PanelsTopLeft,Paintbrush,PenLine,SlidersHorizontal,Sparkles,PanelRight} from 'lucide-react'
import {TemplateShelf} from './TemplateShelf.tsx'
import {openStyleBatch} from './StyleBatch.tsx'
import {Themes,Swatches} from './Starter.tsx'
import {withCoast} from './coast.ts'

interface Props {
  item: DeskItem
  draft: Draft
  editor: Editor
  remove():void
  copy(index:number):void
  busy:boolean
  collapse():void
  reschedule():void
  review():void
}
export function DesignEditor({item,draft,editor,remove,copy,busy,collapse,reschedule,review}:Props){
  const {doc}=useDesk()
  const {design,disabled,dirty,saving}=draft
  const {chat,layer}=editor
  const version=current(item).version
  const tab=chat.template?'template':chat.open?'ai':'properties'
  const show=(mode:string)=>{
    editor.setChat({...chat,open:mode==='ai',template:mode==='template'})
  }
  const changeLayer=(key:Layer)=>{show('properties');editor.select(key)}
  const withWords=doc.paid?.lettering&&permitsLettering(item.materialId)
  const ask=(kind:'text'|'base'|'edit'|'art')=>editor.openQuote({
    lettering:kind==='text'?undefined:kind==='art'?'all':kind==='edit'?design?.pictureText?.kind:'clean',
    mode:kind==='text'?'text':'single',ids:[item.id],edit:kind==='edit',
    topic:chat.input.trim().length<=100?chat.input.trim():''
  })
  const enabled=doc.paid?.accepting||doc.generation?.canQuote
  const canGenerate=!disabled&&!dirty&&!saving&&!!version&&!!enabled
  return <section className="md-inspector dw-inspector" aria-label="设计工具">
    <div className="dw-tabs">
      <button aria-pressed={tab==='ai'} onClick={()=>show('ai')}><Sparkles size={16}/>AI 助手</button>
      <button aria-pressed={tab==='properties'} onClick={()=>show('properties')}><SlidersHorizontal size={16}/>属性</button>
      <button aria-pressed={tab==='template'} onClick={()=>show('template')}><PanelsTopLeft size={16}/>模板</button>
      <button aria-label="收起右栏" title="收起右栏" onClick={collapse}><PanelRight size={16}/></button>
    </div>
    {!design||!designAvailable(doc,design)?<p role="alert">素材已变更或无权使用，请核对。</p>:
    <div className="dw-inside" data-tab={tab}>
      {tab==='ai'?<>
        <div className="dw-greeting"><h3>{disabled?'此稿暂时只读':'想怎么调整这'+(item.materialId==='poster'?'张':item.materialId==='banner'?'条':'件')+item.name+'？'}</h3>
          <small>选中「{item.name}」　·　第 {version} 版　·　{statusLabel(doc,item)}</small>
        </div>
        {disabled?<button onClick={review}>查看版本与审稿</button>:<>
          {withWords&&<button className="ink-entry md-primary" disabled={!canGenerate} onClick={()=>ask('art')} aria-label="AI 生图">
            <span>AI 生图<small>GPT Image 2.6 · 画面与中文一起设计</small></span><ChevronRight size={17}/>
          </button>}
          <div className="dw-quick">
            <button disabled={!canGenerate} onClick={()=>ask('text')}><PenLine size={16}/>生成文案</button>
            <button disabled={!canGenerate} onClick={()=>ask('base')}><ImagePlus size={16}/>生成底图</button>
            <button disabled={!canGenerate} onClick={()=>design.background?ask('edit'):changeLayer('background')}><Paintbrush size={16}/>{design.pictureText?'修改图内文字':'智能改图'}</button>
            <button onClick={reschedule}><CalendarDays size={16}/>项目改期</button>
          </div>
          {!enabled?<small>当前未开放付费生成，可先排版或使用项目素材。</small>:!canGenerate&&<small>请先保存当前稿件，再查看生成报价。</small>}
          {!version&&<button className="md-primary" disabled={saving} onClick={()=>void draft.save()}>保存首版</button>}
          {design.pictureText&&<div className="ink-locked">
            <b>文字已画入图片</b><small>{design.pictureText.kind==='heading'?'主副标题随画面生成。正文、活动名和日期仍可单独修改。':'请核对图内文字。未画进图里的内容可在属性中添加。'}</small>
            <button onClick={()=>changeLayer((['date','activity','body','subtitle'] as const).find(k=>!printed(design,k))??'title')}>查看文字与排版</button>
          </div>}
          {!chat.turns.length&&!design.pictureText&&<>
            <div className="dw-stylehead"><b>画面风格</b><button onClick={openStyleBatch}>整套应用<ChevronRight size={14}/></button></div>
            <Themes index={design.coast} change={i=>editor.update(withCoast(design,i))}/>
            {design.coast!==undefined&&<Swatches index={design.coast}/>}
            {design.background&&<small>保留当前底图，只调整文字配色。</small>}
            <button className="dw-assets" onClick={()=>changeLayer('background')}><Image size={16}/>换用项目素材</button>
          </>}
        </>}
        <DesignAssistant item={item} design={design} editor={editor} disabled={disabled}/>
        {!!chat.turns.length&&<button type="button" onClick={()=>editor.setChat({...chat,turns:[],input:''})}>返回画面风格</button>}
      </>:tab==='template'?<>
        <strong>插画风格</strong>
        <Themes index={design.coast} disabled={disabled} change={i=>editor.update(withCoast(design,i))}/>
        <TemplateShelf item={item} design={design} update={editor.update} disabled={disabled}/>
        <PageProperties item={item} design={design} copy={copy} disabled={busy||dirty||saving}/>
      </>:<>
        <strong>{item.name}　{dimensions(item)}</strong>
        <PageProperties item={item} design={design} copy={copy} disabled={busy||dirty||saving}/>
        {item.materialId==='badge'&&<small>仅制作胸牌母版，姓名、编号与分组留空，请勿输入实名信息。</small>}
        {item.materialId==='handbook'&&<small>仅设计手册封面，活动名可填写项目名称。</small>}
        <div className="dw-fields">
          {(Object.keys(layerNames) as Layer[]).map(k=><button key={k} onClick={()=>editor.select(k)}
            title={printed(design,k)?'已画在图中，选择后可用模型改字':layerNames[k]}
            aria-label={layerNames[k]+(printed(design,k)?' · 图内':'')} aria-pressed={layer===k}>
            {layerNames[k]}{printed(design,k)&&<LockKeyhole size={12} aria-hidden="true"/>}
          </button>)}
        </div>
        {layer==='logo'||layer==='background'?<>
          <AssetPicker key={item.id+layer} item={item} source={layer} design={design} editor={editor} disabled={disabled}/>
          {layer==='background'&&<FitOptions item={item} design={design} editor={editor} disabled={disabled}/>}
          <AssetUpload disabled={disabled}/>
          {!doc.assets.length&&<small>上传底图后可返回 AI 助手，选择智能改图。</small>}
          {layer==='background'&&design.background&&<button onClick={()=>ask('edit')} disabled={!canGenerate}>修改当前底图</button>}
        </>:printed(design,layer)?<div className="ink-locked">
          <b>{layerNames[layer]} · 已画入图片</b>
          <span>{design[layer]}</span>
          <small>这是生图时指定的原文，请与画面逐字对照。修改图内文字会重新生成一张图，确认费用后才发送。</small>
          <button disabled={!canGenerate} onClick={()=>ask('edit')}>用模型改字</button>
          <button disabled={!canGenerate} onClick={()=>ask('base')}>重新生成无字底图</button>
        </div>:<label>{layerNames[layer]}<textarea id={'md-input-'+layer} rows={layer==='body'?5:3} disabled={disabled} maxLength={200}
              value={design[layer]??''} onChange={e=>editor.update({...design,[layer]:e.target.value})} placeholder={'填写'+layerNames[layer]}/></label>}
        {!printed(design,layer)&&<Properties item={item} design={design} editor={editor} disabled={disabled}/>}
        {!disabled&&<button className="md-primary" disabled={saving||draft.conflict||(!dirty&&version>0)}
          onClick={()=>void draft.save()}>{saving?'正在保存…':'保存草稿'}</button>}
        {doc.access.canWrite&&<button disabled={busy||dirty||saving} onClick={()=>copy(item.sizeIndex)}><Copy size={15}/>复制此件</button>}
        {!disabled&&<button disabled={saving||busy} onClick={remove}>{version?'移除此件':'撤销新增'}</button>}
      </>}
    </div>}
  </section>
}
