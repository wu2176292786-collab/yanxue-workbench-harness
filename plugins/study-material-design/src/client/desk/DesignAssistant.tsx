import {ArrowUp,Sparkles} from 'lucide-react'
import {printed,consistentWords} from './pictureText.ts'
import {openStyleBatch} from './StyleBatch.tsx'
import {useDesk} from './context.tsx'
import {quotes} from './quotes.ts'
import {flushSync} from 'react-dom'
import {useEffect,useRef,useState} from 'react'
import {current,designAvailable,itemLabel,type DeskItem,type Design} from './items.ts'
import {canonical,type Editor} from './useDesignEditor.ts'
import {assistantReply,logoReply,paletteReply,type Answer} from './assistant.ts'
import {DesignPreview} from './DesignPreview.tsx'
import {layerNames,type Layer} from './layout.ts'

export function DesignAssistant({item,design,editor,disabled}:{item:DeskItem;design:Design;editor:Editor;disabled:boolean}) {
  const {chat,setChat,layer,update} = editor
  const {doc,setIntent,reload} = useDesk()
  const version=current(item).version
  const [preview,setPreview]=useState<{base:string;next:Design;layer:Layer;version:number;dirty:boolean}>()
  const [check,setCheck]=useState<'preview'|'apply'|'done'|'failed'>()
  const checking=check==='preview' || check==='apply'
  // 手动修改可能在比较时自动保存。仅允许同内容的下一版接续预览。
  const sameVersion=preview && (preview.version===version || (preview.dirty && preview.version+1===version))
  const invalid=preview && (!designAvailable(doc,preview.next) ? '素材已变更或无权使用，请重新选择。'
    : preview.layer!==layer || !sameVersion || preview.base!==canonical(design)
      ? '选择或稿件已变化，请重新发送要求。' : '')
  useEffect(()=>{
    if (check!=='done') return
    setCheck(undefined)
    if (!invalid && !disabled && preview) {
      update(preview.next)
      setPreview(undefined)
    }
  },[check,invalid,disabled,preview,update])
  function verifyLogo(step:'preview'|'apply') {
    setCheck(step)
    void reload().then(()=>setCheck(step==='apply'?'done':undefined),()=>setCheck('failed'))
  }
  function apply() {
    if (!preview || invalid || disabled || checking) return
    if (preview.next.logo && preview.next.logo.id!==design.logo?.id) verifyLogo('apply')
    else {
      update(preview.next)
      setPreview(undefined)
    }
  }
  const quote = quotes(doc.state).at(-1)
  const paid = doc.paid?.history[0]
  const active = paid ? (paid.status==='quoted' && !paid.expired) || ['queued','sent','checking','unknown'].includes(paid.status)
    : quote?.status==='approved' || quote?.status==='pending'
  const canQuote = !!doc.paid || doc.generation?.canQuote
  const log = useRef<HTMLDivElement>(null)
  useEffect(()=>{
    if (log.current) log.current.scrollTop=log.current.scrollHeight
  },[chat.turns])
  function submit() {
    const request = chat.input.trim()
    if (!request || disabled || checking) return
    if(design.pictureText&&/图内|画面|标题|改图|生图|重新画/.test(request)){
      respond(request,{reply:'图里的文字需要重新绘制。请核对改图内容和单价，确认后才会发送。'},true)
      editor.openQuote({mode:'single',ids:[item.id],edit:true,lettering:design.pictureText.kind,topic:request.length<=100?request:''})
      return
    }
    const answer=assistantReply(request,item,design,layer,doc)
    respond(request,answer,true)
    if (answer.intent==='preview') previewSet()
    if (answer.intent==='backgroundQuote' && canQuote && !active)
      editor.openQuote({mode:'single',ids:[item.id]})
  }
  function previewSet() {
    // 总览保留用户选中的方向，单件视图默认从已保存的海报套用。
    flushSync(()=>setIntent('overview'))
    openStyleBatch()
  }
  function respond(request:string,{next,reply,intent}:Answer,submitted=false) {
    if(next&&(!consistentWords(next)||(printed(design,layer)&&next.styles?.[layer as keyof NonNullable<Design['styles']>]!==design.styles?.[layer as keyof NonNullable<Design['styles']>]))){
      next=undefined
      reply='当前文字画在图片中，请使用改图，或选择未画入图片的正文和日期。'
    }
    const replaceLogo=next?.logo && next.logo.id!==design.logo?.id
    const target=replaceLogo ? 'logo' : layer
    if (target!==layer) editor.select(target)
    if (replaceLogo) verifyLogo('preview')
    else setCheck(undefined)
    setPreview(next ? {base:canonical(design),next,layer:target,version,dirty:design!==current(item).design} : undefined)
    setChat({...chat,input:submitted?'':chat.input,turns:[...chat.turns.slice(-19),{request,reply,intent}]})
  }
  const intent = chat.turns.at(-1)?.intent
  return <>
    <style>{`
      .md-chat-log{overflow:auto;max-height:255px;overflow-wrap:anywhere}
      .md-chat-log p{margin:0 16px 8px 0;border-radius:10px;padding:9px 12px;background:#8fa3c51c}
      .md-chat-log p:first-child{margin:0 0 8px auto;width:fit-content;max-width:86%;box-sizing:border-box;color:white;background:#245bea}
      .md-chat-diff{display:grid;gap:8px;padding:10px;border-radius:10px;background:var(--md-soft);overflow-wrap:anywhere}
      .md-chat-diff figure{margin:0;text-align:center;flex:1}
      .md-chat-diff figcaption{margin-top:4px}
      .md-inspector .md-chat-input{display:grid;gap:8px}
    `}</style>
    <div role="log" ref={log} className="md-chat-log">{chat.turns.map(({request,reply},i)=>
      <div key={i}><p>{request}</p><p>{reply}</p></div>)}</div>
    {check==='preview' && <small role="status">正在核对素材权限…</small>}
    {check==='failed' && <small role="alert">暂时无法核对素材权限，请联网后重新发送要求。</small>}
    {preview && check!=='preview' && check!=='failed' && (!invalid ?
      <section className="md-chat-diff" aria-label="改稿预览">
        <strong>{itemLabel(item)} · {version?'第 '+version+' 版':'新稿'}</strong>
        <span>{chat.turns.at(-1)?.reply}</span>
        <div className="md-line">
          <figure><DesignPreview item={item} design={design}/><figcaption>当前稿</figcaption></figure>
          <figure><DesignPreview item={item} design={preview.next}/><figcaption>修改后</figcaption></figure>
        </div>
        <div className="md-line">
          <button type="button" disabled={checking} onClick={()=>setPreview(undefined)}>取消修改</button>
          <button type="button" className="md-primary" disabled={disabled || checking} onClick={apply}>
            {checking?'正在核对权限…':'应用修改'}
          </button>
        </div>
      </section> : <small role="alert">{invalid}</small>)}
    {intent==='palette' && <div className="md-line">{doc.directions?.map(d=>
      <button type="button" key={d.name} disabled={disabled} onClick={()=>respond(d.name+'配色',paletteReply(d,design))}>
        {d.name}配色
      </button>)}</div>}
    {intent==='logo' && doc.assets.length>0 && <label>获准标识
      <select disabled={disabled || checking} value="" onChange={event=>{
        const asset=doc.assets.find(a=>a.id===event.target.value)
        if (asset) respond('选用 '+asset.filename,logoReply(asset,design,doc))
      }}>
        <option value="" disabled>请选择图片</option>
        {doc.assets.map(a=><option key={a.id} value={a.id}>
          {doc.assets.some(b=>b.id!==a.id && b.filename===a.filename) ? a.filename+' · '+a.version+' · '+a.ownerId : a.filename}
        </option>)}
      </select>
    </label>}
    {(intent==='background'||(intent==='logo' && !doc.assets.length)) && <button type="button" disabled={disabled} onClick={()=>{
      flushSync(()=>{
        editor.select(intent)
        setChat({...chat,open:false,template:false})
      })
      document.getElementById('md-input-'+intent)?.focus()
    }}>选用获准{layerNames[intent]}</button>}
    {intent==='preview' && <button type="button" disabled={disabled} onClick={previewSet}>预览整套差异</button>}
    {(intent==='backgroundQuote'||intent==='textQuote') && (canQuote ? <>
      {active && <small>本项目已有有效清单。请核对物料与用途，另行报价前须先处理原清单。</small>}
      <button type="button" disabled={disabled} onClick={()=>editor.openQuote({
        mode:intent==='textQuote'?'text':'single',ids:[item.id]
      })}>{active?'查看原报价与任务':intent==='textQuote'?'核对文案报价':'核对底图报价'}</button>
    </> : <small>{doc.access.role==='owner'?'本次试用暂未开放付费生成，可先使用模板或已有图片。':'当前账号没有报价权限。'}</small>)}
    <div className="dw-message">
      <div className="dw-hints">
        {(design.pictureText?['修改图内标题','改图为暖色'] : ['标题小一点','改成深蓝色','标题居中']).map(label=><button key={label} type="button"
          disabled={disabled||checking||!!chat.input} onClick={()=>design.pictureText?editor.openQuote({mode:'single',ids:[item.id],edit:true,lettering:design.pictureText.kind,topic:label}):respond(label,assistantReply(label,item,design,layer,doc),true)}>{label}</button>)}
      </div>
      <form className="md-chat-input" onSubmit={e=>{e.preventDefault();submit()}}>
        <textarea aria-label="设计要求" disabled={disabled} value={chat.input} maxLength={240} rows={2}
          autoComplete="off" placeholder="说说你想怎么改…" onChange={e=>setChat({...chat,input:e.target.value})}
          onKeyDown={e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.nativeEvent.isComposing){e.preventDefault();submit()}}}/>
        <div><small><Sparkles size={13}/>{design.pictureText?'单独排版免费 · 改图计费':'改字调色免费'}</small>
          <button className="md-primary" type="submit" title="发送要求" aria-label="发送要求" disabled={!chat.input.trim() || disabled || checking}><ArrowUp size={17}/></button>
        </div>
      </form>
    </div>
  </>
}
