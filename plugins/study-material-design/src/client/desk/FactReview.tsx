import {useState} from 'react'
import {useDesk} from './context.tsx'
import {current, items, itemLabel, statuses, type DeskItem} from './items.ts'
import type {Draft} from './useDraft.ts'

export interface FactChange {
  label:string; from:string; to:string; value:string; after:string
  conflict:boolean; confirmed:boolean
}
interface RecordLine {
  itemId:string; version:number; nextVersion:number; authorId:string; createdAt:number
  action:'sync'|'keep'; changes:FactChange[]
}

export function FactReview({draft,choose}:{draft:Draft;choose(item:DeskItem):void}) {
  const {doc,run,setIntent}=useDesk()
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const all=items(doc)
  if (!all.length) return null
  const affected=all.filter(i=>doc.factChanges?.[i.id]?.length)
  const pending=affected.filter(i=>i.status==='locked').length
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
      {!!affected.length && <span>资料变更影响 {affected.length} 件</span>}
    </div>
    {affected.map(item=>{
      const changes=doc.factChanges![item.id]!
      const manual=changes.some(c=>c.conflict)
      const disabled=busy || draft.saving
      return <article className="md-tools" key={item.id}>
        <div><b>{itemLabel(item)} · {statuses[item.status]}</b>
          {changes.map(c=><small key={c.label}>{c.label}　{c.from || '未填'} → {c.to || '未填'}
            {c.conflict && <b style={{color:'#954800'}}>　手改冲突「{c.value}」→「{c.after}」</b>}</small>)}
        </div>
        {item.status==='locked' ? <span>待复核 · 保留原终稿，暂不计入进度。修改须重开。</span>
          : item.status==='review' ? <span>须先退回修改</span>
          : draft.changes[item.id] ? <span>请先保存本地修改</span>
          : !owner ? <span>请负责人复核</span>
          : changes.some(c=>!c.confirmed) ? <button type="button" onClick={()=>setIntent('brief')}>先核准简报</button>
          : <>
            {manual && <button type="button" disabled={disabled} onClick={()=>void review(item,'keep')}>保留手改，同步其余</button>}
            <button type="button" disabled={disabled} className="md-primary" onClick={()=>void review(item,'sync',manual)}>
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
