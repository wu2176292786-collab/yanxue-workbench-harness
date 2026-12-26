import {memberLabel} from './member.ts'
import {printed,type WordKey} from './pictureText.ts'
import {useState} from 'react'
import {useDesk} from './context.tsx'
import {current, items, itemLabel, statuses, type DeskItem} from './items.ts'
import type {Draft} from './useDraft.ts'

export interface FactChange {
  layer:WordKey|'quantity'; label:string; from:string; to:string; value:string; after:string
  conflict:boolean; confirmed:boolean
}
interface RecordLine {
  itemId:string; version:number; nextVersion:number; authorId:string; createdAt:number
  action:'sync'|'keep'; changes:FactChange[]
}

export function FactReview({draft,choose,openReview}:{draft:Draft;openReview(item:DeskItem):void;choose(item:DeskItem):void}) {
  const {doc,run,setIntent}=useDesk()
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const all=items(doc)
  if (!all.length) return null
  const affected=all.filter(i=>doc.factChanges?.[i.id]?.length)
  const pending=affected.filter(i=>i.status==='locked').length
  const count=doc.effectiveFinalIds?.length ?? 0
  const records=(doc.state.factReviews ?? []) as RecordLine[]
  const deliveries=(doc.state.deliveries ?? []) as {itemId:string;version:number;recipient:string;createdAt:number}[]
  const reopens=(doc.state.finalReopens ?? []) as {itemId:string;version:number;nextItemId:string}[]
  const owner=doc.access.canWrite && ['owner','admin'].includes(doc.access.role)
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
      const v=current(item)
      const fixed=changes.some(c=>c.layer!=='quantity' && printed(v.design,c.layer))
      const reopened=reopens.findLast(r=>r.itemId===item.id && r.version===v.version)
      const copy=all.find(i=>i.id===reopened?.nextItemId)
      const manual=changes.some(c=>c.conflict)
      const disabled=busy || draft.saving
      return <article className="md-tools" id={'md-fact-'+item.id} tabIndex={-1} key={item.id}>
        <div><b>{itemLabel(item)} · 第 {v.version} 版 · {statuses[item.status]}</b>
          {changes.map(c=><small key={c.label}>{c.label}　{c.from || '未填'} → {c.to || '未填'}
            <br/>{c.conflict?'手改冲突':'绑定资料'} · 稿上实际值「{c.value}」→「{c.after}」</small>)}
          {fixed && <p>文字已画入图片，无法直接同步。请换用无字底图并保存，或另行改图。</p>}
          {deliveries.filter(r=>r.itemId===item.id && r.version===v.version).map((r,i)=>
            <p key={i}>第 {r.version} 版于 {new Date(r.createdAt).toLocaleString('zh-CN')} 已交付。旧件无法收回，请负责人联系{r.recipient}，提醒停用并更换。</p>)}
        </div>
        {item.status==='locked' ? <>
          <span>已暂停交付，原终稿保留。{reopened?'已重开副本。':'请重开副本，修改后重新送审。'}</span>
          {copy ? <button type="button" onClick={()=>choose(copy)}>查看副本 {itemLabel(copy)}</button>
            : owner && !reopened && <button type="button" disabled={disabled} onClick={()=>openReview(item)}>查看终稿并重开</button>}
          {!owner && !reopened && <small>请项目负责人重开副本。</small>}
        </> : item.status==='review' ? owner ? <button type="button" disabled={disabled}
          onClick={()=>openReview(item)}>打开审稿并退回修改</button> : <span>请项目负责人退回修改</span>
          : draft.changes[item.id] ? <span>请先保存本地修改</span>
          : !owner ? <span>请负责人复核</span>
          : fixed ? null
          : changes.some(c=>!c.confirmed) ? <button type="button" onClick={()=>setIntent('brief')}>先确认活动资料</button>
          : <>
            {manual && <button type="button" disabled={disabled} onClick={()=>void review(item,'keep')}>保留手改，同步其余</button>}
            <button type="button" disabled={disabled} onClick={()=>void review(item,'sync',manual)}>
              {manual?'替换本件手改并同步':'确认同步'}</button>
          </>}
        <button type="button" disabled={disabled} onClick={()=>choose(item)}>查看此件</button>
      </article>
    })}
    {error && <p tabIndex={0} role="alert">{error}</p>}
    {!!records.length && <details>
      <summary>复核记录（{records.length}）</summary>
      {records.slice().reverse().map(r=>{
        const item=all.find(i=>i.id===r.itemId)
        return <small key={r.itemId+r.nextVersion}>{item?itemLabel(item):'已移除件'} · 第 {r.version} → {r.nextVersion} 版 ·
          {r.action==='sync'?'确认同步':'保留手改，同步其余'} · {r.changes.map(c=>c.label+' '+c.from+' → '+c.to).join('、')}
          <br/>{new Date(r.createdAt).toLocaleString('zh-CN')} · {memberLabel(r)}</small>
      })}
    </details>}
  </section>
}
