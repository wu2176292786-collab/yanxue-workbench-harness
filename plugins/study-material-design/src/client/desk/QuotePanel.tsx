import { useState, useRef, useEffect } from 'react'
import { GenerationJobs } from './GenerationJobs.tsx'
import { useDesk } from './context.tsx'
import { current, dimensions, editable, itemLabel, items, itemSize, statusLabel } from './items.ts'
import { incompatible, quotes, type Mode, type Quote, type QuotePreset } from './quotes.ts'
import { FormatAdvice } from './FitOptions.tsx'
import { visuals } from './visual.ts'

const modes = {text:'单件文案',single:'单件底图',batch:'整套衍生',visual:'单独创建主视觉'}
const status = {pending:'待确认',approved:'已批准',expired:'已失效',rejected:'已拒绝'}
type Choice = {selected:boolean,model:string,quantity:number,useReference:boolean}
function readChoices(quote?:Quote):Record<string,Choice> {
  return Object.fromEntries((quote?.lines ?? []).map(l=>[l.itemId ?? 'visual',{
    selected:true,model:l.model,quantity:l.quantity,useReference:l.useReference,
  }]))
}

export function QuotePanel({dirty,preset}:{dirty:Record<string,unknown>;preset?:QuotePreset}) {
  const {doc,run,reload} = useDesk()
  const {generation} = doc
  const all = items(doc)
  const visual = visuals(doc).at(-1)
  const q = quotes(doc.state).at(-1)
  const [mode,setMode] = useState<Mode>(q?.mode ?? (all.length?'batch':'visual'))
  const [choices,setChoices] = useState(()=>readChoices(q))
  const [busy,setBusy] = useState(false)
  const [error,setError] = useState('')
  const panel = useRef<HTMLDetailsElement>(null)
  useEffect(()=>{
    if (!preset || !panel.current) return
    setMode(preset.mode)
    setChoices(Object.fromEntries(preset.ids.map(id=>[id,{selected:true,model:'',quantity:1,useReference:false}])))
    panel.current.open=true
    panel.current.scrollIntoView({block:'start'})
  },[preset])
  if (!generation?.canQuote) return null
  const {models,balance,canApprove} = generation
  const active = q && (q.status==='pending' || q.status==='approved')
  const submit = async (command:string,payload:Record<string,unknown>)=>{
    setBusy(true)
    setError('')
    try {
      await run(command,payload)
      if (command==='expireGeneration' && q) {
        setMode(q.mode)
        setChoices(readChoices(q))
      }
    } catch (e) {setError(e instanceof Error?e.message:'操作失败，请重试')}
    finally {setBusy(false)}
  }
  const text = mode==='text'
  const targets = mode==='visual'?[null]:all
  const rows = targets.map(item=>{
    const id = item?.id ?? 'visual'
    const size = item && itemSize(item)
    const ratio = size ? size.w/size.h : 1.5
    const name = item ? itemLabel(item) : '项目主视觉'
    const version = item ? current(item).version : 0
    const choice = choices[id] ?? {selected:!item,model:'',quantity:1,useReference:false}
    const update = (change:Partial<Choice>)=>{
      const next = {...choices}
      if ((mode==='single'||text) && change.selected) {
        for (const key of Object.keys(next)) next[key]={...next[key]!,selected:false}
      }
      next[id]={...choice,...change}
      setChoices(next)
    }
    const blocked = item && (!editable(item) || !version || dirty[id])
    const {selected,useReference} = choice
    const skip = mode==='batch' && !!blocked && !selected
    const unavailable = item && (item.status==='locked' || item.status==='review') ? statusLabel(doc,item) : '请先保存可编辑版本'
    const model = text ? 'copy' : choice.model
    const quantity = text ? 1 : choice.quantity
    const ref = mode==='batch' && useReference
    const reason = blocked ? unavailable : text ? (generation.textPrice?'':'暂时无法报价') : ref && !visual?.reference ? '缺少已确认的参考图' :
      incompatible(models.find(m=>m.id===model),ratio,ref) ||
      (!Number.isInteger(quantity) || quantity<1 || quantity>10 ? '请选择 1–10 张' : '')
    const line = {itemId:item?.id ?? null,version,model,quantity,useReference:ref}
    return {line,selected,reason,ui:<div key={id} className="md-tools">
      <label>{item && <input type={mode==='single'||text?'radio':'checkbox'} checked={selected} disabled={skip}
        onChange={e=>update({selected:e.target.checked})}/>} {name}
        <small>{item?'第 '+version+' 版 · '+dimensions(item):'1536 × 1024 px'}</small>
      </label>
      {skip && <small>{unavailable}，已跳过</small>}
      {selected && text && <small>{reason || '1 条模拟文案建议 · '+generation.textPrice+' 测试积分 · 仅提供示例，不读取对话或稿件文字'}</small>}
      {selected && !text && <>
        <FormatAdvice item={item}/>
        <select value={model} aria-label={name+'模型'} onChange={e=>update({model:e.target.value})}>
          <option value="">手选测试模型</option>
          {models.map(m=>{
            const why = incompatible(m,ratio,ref)
            return <option key={m.id} value={m.id} disabled={!!why}>{m.name} · {m.price ?? '未知'} 分 {why}</option>
          })}
        </select>
        <label>生成 <input aria-label={name+'数量'} type="number" min={1} max={10} value={quantity||''}
          style={{width:72}} onChange={e=>update({quantity:Number(e.target.value)})}/> 张</label>
        {mode==='batch' && (visual?.reference || ref) && <label><input type="checkbox" checked={ref}
          onChange={e=>update({useReference:e.target.checked})}/> 使用主视觉参考图</label>}
        {reason && <small role="alert">{reason}</small>}
      </>}
    </div>}
  })
  const chosen = rows.filter(r=>r.selected)
  const visualVersion = mode==='single' || text ? 0 : visual?.version ?? 0
  const missing = mode==='batch' && (!visual || visual.blocked)
  const dirtyLine = q?.lines.some(l=>l.itemId && dirty[l.itemId])
  return <details ref={panel} className="md-quote" style={{borderBlock:'1px solid var(--md-line)',padding:'12px 0',overflowWrap:'anywhere'}}>
    <summary>生成报价 · 隔离测试 {q && ' · '+status[q.status]+' · '+q.cap+' 分'}</summary>
    <p>排版预览免费。仅模拟生成，原图不外传。报价和批准均不派单、不扣款。测试余额 {balance} 分。</p>
    {active && q ? <>
      <strong>{doc.project.name} · {modes[q.mode]} {q.visualVersion>0 && ' · 主视觉第 '+q.visualVersion+' 版'}</strong>
      {q.lines.map(l=>{
        const m=models.find(m=>m.id===l.model)
        return <div key={l.id} className="md-tools">
          {q.mode==='text' ? <span>{l.name} · 第 {l.version} 版 · 1 条模拟文案建议 · {l.cost} 分
            <small>仅提供隔离示例，不读取对话、图片或稿件文字。</small></span> : <>
          <span>{l.name} · 第 {l.version} 版 · {l.spec}
            <small>{m?.name ?? l.model} · {m?.reference?'支持':'不支持'}参考图 · {l.useReference?'使用参考':'不用参考'} · 预计时间未知</small>
          </span>
          <FormatAdvice item={all.find(item=>item.id===l.itemId)}/>
          <span>预计得到 {l.quantity} 张{l.itemId?'候选底图':'主视觉参考稿'} · {l.unitPrice} 分 × {l.quantity} = {l.cost} 分</span></>}
        </div>
      })}
      <div className="md-tools">
        <strong>合计上限 {q.cap} 测试积分</strong>
        {q.status==='pending' && (canApprove ? <>
          <button type="button" disabled={busy||balance<q.cap||dirtyLine} className="md-primary"
            onClick={()=>void submit('approveGeneration',{quoteId:q.id,cap:q.cap})}>确认本批上限</button>
          <button type="button" disabled={busy} onClick={()=>void submit('rejectGeneration',{quoteId:q.id})}>拒绝</button>
        </> : <span>请由测试预算授权人确认</span>)}
        <button type="button" disabled={busy} onClick={()=>void submit('expireGeneration',{quoteId:q.id})}>作废并修改清单</button>
      </div>
      {q.status==='pending' && balance<q.cap && <small role="alert">测试余额不足，无法批准</small>}
      {dirtyLine && <small role="alert">存在未保存的修改，请先保存并重新报价。</small>}
      {q.approvedBy && <small>批准人 {q.approvedBy}</small>}
    </> : <>
      <div className="md-tools">{(Object.keys(modes) as Mode[]).map(key=>
        <button key={key} type="button" aria-pressed={mode===key} onClick={()=>{setMode(key);setChoices({});setError('')}}>{modes[key]}</button>)}</div>
      {missing && <p>衍生前请先确认主视觉</p>}
      {!rows.length && <p>请先新增并保存物料</p>}
      {rows.map(r=>r.ui)}
      <button className="md-primary" type="button" disabled={busy||missing||!chosen.length||chosen.some(r=>!!r.reason)}
        onClick={()=>void submit('quoteGeneration',{mode,visualVersion,lines:chosen.map(r=>r.line)})}>核对报价</button>
    </>}
    {error && <p role="alert">{error}</p>}
    <GenerationJobs doc={doc} run={run} reload={reload} entry="desk" dirty={!!dirtyLine}/>
  </details>
}
