import {openStyleBatch} from './StyleBatch.tsx'
import {useDesk} from './context.tsx'
import {quotes} from './quotes.ts'
import {flushSync} from 'react-dom'
import {useEffect,useRef} from 'react'
import type {DeskItem, Design} from './items.ts'
import type {Editor} from './useDesignEditor.ts'
import {assistantReply} from './assistant.ts'
import {layerNames} from './layout.ts'

export function DesignAssistant({item,design,editor,disabled}:{item:DeskItem;design:Design;editor:Editor;disabled:boolean}) {
  const {chat,setChat,layer,update} = editor
  const {doc,setIntent} = useDesk()
  const quote = quotes(doc.state).at(-1)
  const active = quote?.status==='approved' || quote?.status==='pending'
  const log = useRef<HTMLDivElement>(null)
  useEffect(()=>{
    if (log.current) log.current.scrollTop=log.current.scrollHeight
  },[chat.turns])
  function submit() {
    const request = chat.input.trim()
    if (!request || disabled) return
    const {next,reply,intent} = assistantReply(request,item,design,layer)
    if (next) update(next)
    setChat({...chat,input:'',turns:[...chat.turns.slice(-19),{request,reply,intent}]})
  }
  const intent = chat.turns.at(-1)?.intent
  return <>
    <style>{`
      .md-chat-log{overflow:auto;max-height:255px;overflow-wrap:anywhere}
      .md-chat-log p{margin:0 16px 8px 0;border-radius:10px;padding:9px 12px;background:#8fa3c51c}
      .md-chat-log p:first-child{margin:0 0 8px auto;width:fit-content;max-width:86%;box-sizing:border-box;color:white;background:#245bea}
      .md-inspector .md-chat-input{display:grid;gap:8px}
    `}</style>
    <strong>当前选择 · {layerNames[layer]}</strong>
    <small>本地指令免费，不学习偏好。支持改字、放大和改色。对话仅留在本页。</small>
    <div role="log" ref={log} className="md-chat-log">{chat.turns.map(({request,reply},i)=>
      <div key={i}><p>{request}</p><p>{reply}</p></div>)}</div>
    {(intent==='background'||intent==='logo') && <button type="button" disabled={disabled} onClick={()=>{
      flushSync(()=>{
        editor.select(intent)
        setChat({...chat,open:false})
      })
      document.getElementById('md-input-'+intent)?.focus()
    }}>选用获准{layerNames[intent]}</button>}
    {intent==='preview' && <button type="button" disabled={disabled} onClick={openStyleBatch}>预览整套差异</button>}
    {(intent==='backgroundQuote'||intent==='textQuote') && (doc.paid||doc.generation?.canQuote ? <>
      {active && <small>本项目已有有效清单。请核对物料与用途，另行报价前须先处理原清单。</small>}
      <button type="button" disabled={disabled} onClick={()=>editor.openQuote({
        mode:intent==='textQuote'?'text':'single',ids:[item.id]
      })}>{active?'查看原报价与任务':intent==='textQuote'?'核对文案报价':'核对底图报价'}</button>
    </> : <small>{doc.access.role==='owner'?'本次试用暂未开放付费生成，可先使用模板或已有图片。':'当前账号没有报价权限。'}</small>)}
    <div className="md-line">
      <button type="button" onClick={()=>{
        flushSync(()=>setIntent('brief'))
        document.getElementById('md-recommendations')?.focus()
      }}>推荐物料</button>
      {['放大一点','改成蓝色','换底图'].map(label=><button key={label} type="button"
        disabled={disabled || !!chat.input} onClick={()=>setChat({...chat,input:label})}>{label}</button>)}
    </div>
    <form className="md-chat-input" onSubmit={e=>{e.preventDefault();submit()}}>
      <input aria-label="设计要求" disabled={disabled} value={chat.input} maxLength={240}
        autoComplete="off" placeholder="例如，标题改为海河探索记" onChange={e=>setChat({...chat,input:e.target.value})}/>
      <button className="md-primary" type="submit" disabled={!chat.input.trim() || disabled}>发送要求</button>
    </form>
  </>
}
