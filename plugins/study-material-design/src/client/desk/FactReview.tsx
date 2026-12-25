import {useState} from 'react'
import {useDesk} from './context.tsx'
import {printed} from './pictureText.ts'
import {current, items, itemLabel, itemStage, statusLabel, type DeskItem} from './items.ts'
import type {Draft} from './useDraft.ts'

export interface FactChange {
  layer:'quantity'|'activity'|'date'; label:string; from:string; to:string; value:string; after:string
  conflict:boolean; confirmed:boolean
}
interface RecordLine {
  itemId:string; version:number; nextVersion:number; authorId:string; createdAt:number
  action:'sync'|'keep'; changes:FactChange[]
}

function OtherProgress({all}:{all:DeskItem[]}) {
  const {doc}=useDesk()
  const jobs=(doc.state.jobs ?? []) as {status:string}[]
  const tasks=doc.paid?.history ?? jobs
  const count=(...states:string[])=>tasks.filter(t=>states.includes(t.status)).length
  const unknown=count('unknown')
  const failed=count('failed','invalid','rejected')
  // 只统计有明确交付记录的当前版本，下载和校方确认都不算交付。
  const receipts=(doc.state.deliveries ?? []) as {itemId:string;version:number}[]
  const delivered=all.filter(i=>receipts.some(r=>r.itemId===i.id && r.version===current(i).version))
  return <>
    <small>已交付　{receipts.length ? delivered.length+' 件' : '暂无记录'}</small>
    <small>生成任务　完成 {count('succeeded','ready')} · 进行中 {count('queued','dispatched','processing','sent','checking')}
      {!!unknown && ' · 待核实 '+unknown}{!!failed && ' · 失败 '+failed}</small>
  </>
}

export function FactReview({draft,choose}:{draft:Draft;choose(item:DeskItem):void}) {
  const {doc,run,setIntent}=useDesk()
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const all=items(doc)
  if (!all.length) return null
  const affected=all.filter(i=>doc.factChanges?.[i.id]?.length)
  const pending=all.filter(i=>itemStage(doc,i)==='recheck').length
  const count=doc.effectiveFinalIds?.length ?? 0
  const records=(doc.state.factReviews ?? []) as RecordLine[]
  const owner=['owner','admin'].includes(doc.access.role)
  async function review(item:DeskItem,action:'keep'|'sync',manual=false) {
    setBusy(true)
    setError('')
    try {
      await run('reviewFacts',{itemId:item.id,version:current(item).version,briefVersion:doc.brief?.version,
        action,replaceManual:manual})
    } catch (e) {setError(e instanceof Error ? e.message : '复核失败，请刷新重试')}
    finally {setBusy(false)}
  }
  return <section className="md-facts" aria-label="准备进度">
    <style>{`
      .md-facts {padding:0 16px;background:var(--md-paper);border:1px solid var(--md-line);border-radius:12px;overflow-wrap:anywhere}
      .md-facts progress {accent-color:#245bea;width:120px;max-width:100%}
      .md-facts article,.md-facts details {padding:10px 0;border-top:1px solid var(--md-line)}
      .md-facts article>div:first-child {flex:1;min-width:min(240px,100%)}
      .md-facts article small,.md-facts details small {margin-top:5px}
    `}</style>
    <div className="md-tools">
      <b style={{color:'#245bea'}}>有效定稿 {count}/{all.length}</b>
      <progress aria-label="定稿进度" value={count} max={all.length}/>
      <b style={{color:pending?'#954800':undefined}}>终稿待复核 {pending}</b>
      <small>印刷共 {all.reduce((n,i)=>n+i.quantity,0)} 份 · 进度按件计算</small>
      <OtherProgress all={all}/>
      {!!affected.length && <span>资料变更影响 {affected.length} 件</span>}
    </div>
    {affected.map(item=>{
      const changes=doc.factChanges![item.id]!
      const manual=changes.some(c=>c.conflict)
      const baked=changes.filter(c=>c.layer!=='quantity'&&printed(current(item).design,c.layer)&&c.after!==c.value)
      const disabled=busy || draft.saving
      return <article className="md-tools" key={item.id}>
        <div><b>{itemLabel(item)} · {statusLabel(doc,item)}</b>
          {changes.map(c=><small key={c.label}>{c.label}　{c.from || '未填'} → {c.to || '未填'}
            {c.layer==='quantity' && <b>　印刷份数　{c.value} 份 → {c.after ? c.after+' 份' : '待核实'}</b>}
            {c.conflict && <b style={{color:'#954800'}}>　手改冲突「{c.value}」→「{c.after}」</b>}</small>)}
        </div>
        {item.status==='locked' ? <span>待复核 · 保留原终稿，暂不计入进度。修改须重开。</span>
          : item.status==='review' ? <span>须先退回修改</span>
          : draft.changes[item.id] ? <span>请先保存本地修改</span>
          : !owner ? <span>请负责人复核</span>
          : changes.some(c=>!c.confirmed) ? <button type="button" onClick={()=>setIntent('brief')}>先核准简报</button>
          : <>
            {!!baked.length&&<small>画面中的{baked.map(c=>c.label).join('、')}无法直接替换。请先换成无字底图并保存，再同步资料。旧版会保留。</small>}
            {manual && <button type="button" disabled={disabled||baked.some(c=>!c.conflict)} onClick={()=>void review(item,'keep')}>保留手改，同步其余</button>}
            <button type="button" disabled={disabled||!!baked.length} className="md-primary" onClick={()=>void review(item,'sync',manual)}>
              {manual?'替换本件手改并同步':'确认同步'}</button>
          </>}
        <button type="button" disabled={disabled} onClick={()=>choose(item)}>查看此件</button>
      </article>
    })}
    {error && <p role="alert">{error}</p>}
    {!!records.length && <details>
      <summary>复核记录（{records.length}）</summary>
      {records.slice().reverse().map(r=>{
        const item=all.find(i=>i.id===r.itemId)
        return <small key={r.itemId+r.nextVersion}>{item?itemLabel(item):'已移除件'} · 第 {r.version} → {r.nextVersion} 版 ·
          {r.action==='sync'?'确认同步':'保留手改，同步其余'} · {r.changes.map(c=>c.label+' '+c.from+' → '+c.to).join('、')}
          <br/>{new Date(r.createdAt).toLocaleString('zh-CN')} · {r.authorId}</small>
      })}
    </details>}
  </section>
}
