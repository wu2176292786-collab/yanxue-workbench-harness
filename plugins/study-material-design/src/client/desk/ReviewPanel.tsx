import {MessageSquareText} from "lucide-react"
import { jobStatusLabels, type Job, type Charge } from './GenerationJobs.tsx'
import { paidModeNames, paidStatusLabels } from './PaidPanel.tsx'
import { SampleDownload } from './SampleDownload.tsx'
import { bannerFormat } from './formats.ts'
import { BannerPress } from './BannerPress.tsx'
import { FinalPanel } from './FinalPanel.tsx'
import { ProofChecks } from './ProofChecks.tsx'
import { layerNames, type Layer } from './layout.ts'
import { useRef, useState } from 'react'
import type { DeskDoc } from './api.ts'
import { useDesk } from './context.tsx'
import { current, itemLabel, items, type Design, type DesignVersion, type DeskItem } from './items.ts'
import { DesignPreview } from './DesignPreview.tsx'

interface Stamp { authorId:string; createdAt:number }
interface Review extends Stamp {
  itemId:string
  version:number
  comments:Array<Stamp & {
    id:string; level:'blocking'|'suggestion'; text:string; resolution:(Stamp & {reason:string})|null
  }>
  returned:Stamp|null
}
export const reviewFor = (doc:DeskDoc, itemId:string, version:number) =>
  ((doc.state.reviews ?? []) as Review[]).find(r=>r.itemId===itemId && r.version===version)

function by(stamp:Stamp) {
  return stamp.authorId+' · '+new Date(stamp.createdAt).toLocaleString('zh-CN')
}

function differences(before:Design, after:Design) {
  const fields:Record<string,string> = {
    ...layerNames, fit:'底图排法', template:'模板', palette:'配色', styles:'图层样式',
  }
  const keys = new Set([...Object.keys(before), ...Object.keys(after)] as (keyof Design)[])
  const changed = [...keys].filter(key=>JSON.stringify(before[key])!==JSON.stringify(after[key]))
  return changed.length ? '变更了'+changed.map(key=>fields[key] ?? key).join('、') : '画稿内容相同'
}

function Proof({item, v}: {item:DeskItem; v:DesignVersion}) {
  return <div>
    <b>第 {v.version} 版{v.quantity!=null && ' · '+v.quantity+' 份'}</b>
    <small>作者 {by(v)}</small>
    <DesignPreview item={{...item,versions:[v]}} design={v.design}/>
  </div>
}

function VersionJobs({itemId, version}:{itemId:string; version:number}) {
  const {doc} = useDesk()
  const jobs = ((doc.state.jobs ?? []) as Job[]).filter(j=>j.itemId===itemId && j.version===version)
  const charges = (doc.state.testLedger ?? []) as Charge[]
  const paid = doc.paid?.history.filter(t=>t.item===itemId && t.version===version && t.status!=='quoted') ?? []
  if (!jobs.length && !paid.length) return null
  return <section aria-label="本版生成记录">
    <b>第 {version} 版生成记录</b>
    {jobs.map(j=>{
      const charge = charges.find(c=>c.jobId===j.id)
      return <p key={j.id}>模拟任务 {j.id} · {jobStatusLabels[j.status]}
        {charge && ' · 已扣 '+charge.amount+' 测试积分'}
        {j.candidateReason && <small>{j.candidateReason} · 仅保留原版本候选</small>}
      </p>
    })}
    {paid.map(t=><p key={t.id}>{paidModeNames[t.mode]}任务 {t.id} · {paidStatusLabels[t.status]}
      {t.actual!==undefined && (t.status==='unknown'?' · 账单待核实 ':' · 实扣 ')+t.actual+' 积分'}
      {t.stale && t.result && <small>结果只归原版本</small>}
    </p>)}
  </section>
}

interface Props {
  trigger?: React.Ref<HTMLButtonElement>
  selectLayer(layer:Layer):void
  active?:DeskItem
  dirty:boolean
  frozen:boolean
  choose(item:DeskItem):void
}

export function ReviewPanel({trigger,selectLayer,active,dirty,frozen,choose}:Props) {
  const {doc,setIntent} = useDesk()
  const dialog = useRef<HTMLDialogElement>(null)
  const [id, setId] = useState('')
  const all = (doc.state.items ?? []) as DeskItem[]
  const removed = all.filter(i=>i.removedAt && current(i).version)
  const item = all.find(i=>i.id===id)
  const open = (i:DeskItem) => {
    setId(i.id)
    dialog.current?.showModal()
  }
  return <>
    {active && <button type="button" disabled={frozen || !current(active).version}
      ref={trigger} className="dw-review-open" aria-label="审稿" title="版本与审稿" onClick={()=>open(active)}><MessageSquareText size={16}/>审稿</button>}
    {!!removed.length && <button type="button" disabled={frozen}
      className="dw-removed" onClick={()=>open(removed.at(-1)!)}>已移除记录 · {removed.length}</button>}
    <dialog className="md-review" aria-label="版本与审稿" ref={dialog} onClose={()=>setId('')}>
      <style>{reviewCss}</style>
      <div className="md-tools">
        <strong>{item && itemLabel(item)} · {item?.removedAt ? '已移除' : '版本与审稿'}</strong>
        <button type="button" onClick={()=>dialog.current?.close()}>关闭审稿</button>
      </div>
      {!!item?.removedAt && <select aria-label="已移除物料" value={item.id} onChange={e=>setId(e.target.value)}>
        {removed.map(i=><option key={i.id} value={i.id}>{itemLabel(i)}</option>)}
      </select>}
      {item && <ReviewBody locate={layer=>{
        dialog.current?.close()
        if (layer==='brief') return setIntent('brief')
        selectLayer(layer)
        requestAnimationFrame(()=>document.getElementById('md-input-'+layer)?.focus())
      }} key={item.id} item={item} dirty={dirty || frozen} onCopy={i=>{
        dialog.current?.close()
        choose(i)
      }}/>}
    </dialog>
  </>
}

function ReviewBody({item, dirty, onCopy, locate}:{item:DeskItem; locate(layer:Layer|'brief'):void; dirty:boolean; onCopy(item:DeskItem):void}) {
  const {doc, run} = useDesk()
  const [version, select] = useState(current(item).version)
  const saved = item.versions.filter(v=>v.version)
  const v = saved.find(s=>s.version===version)!
  const spec = bannerFormat(item,doc.longBanner)
  const latest = v===current(item)
  const other = latest ? saved.at(-2) : current(item)
  const review = reviewFor(doc,item.id,version)
  const writable = !item.removedAt && doc.access.canWrite && !v.blocked
  const reviewing = writable && latest && item.status==='review' && review && !review.returned &&
    ['owner','admin'].includes(doc.access.role)
  const [busy,setBusy] = useState(false)
  const [error,setError] = useState('')
  const act = async (command:string, payload:Record<string,unknown>={}, form?:HTMLFormElement) => {
    setBusy(true)
    setError('')
    try {
      const next = await run(command,{itemId:item.id,version,...payload})
      form?.reset()
      if (command==='reopenFinal' || command==='restoreCopy') onCopy(items(next).at(-1)!)
    } catch (err) {
      setError(err instanceof Error ? err.message : '操作失败，请重试')
    } finally {
      setBusy(false)
    }
  }
  const label = '第 '+version+' 版'
  return <>
    <div className="md-tools">
      <label>查看版本 <select disabled={busy} value={version} onChange={e=>{select(Number(e.target.value));setError('')}}>
        {saved.map(s=><option key={s.version} value={s.version}>第 {s.version} 版{s===current(item)?'（当前）':''}</option>)}
      </select></label>
      {writable && <button type="button" disabled={busy || dirty} onClick={()=>void act('restoreCopy')}>恢复为新副本</button>}
      {writable && latest && item.status==='editing' && !review &&
        <button type="button" className="md-primary" disabled={busy || dirty} onClick={()=>void act('submitReview')}>提交{label}审稿</button>}
      {dirty && !item.removedAt && <small>这里只显示已保存版本，操作前请先保存修改。</small>}
    </div>
    {error && <p role="alert">{error}</p>}
    <div className="md-compare">
      <section>
        <div className="md-proofs">
          {other && <Proof item={item} v={other}/>}
          <Proof item={item} v={v}/>
        </div>
        {other && !other.blocked && !v.blocked && <p>第 {other.version} 版与第 {version} 版 · {differences(other.design,v.design)}</p>}
        {!v.blocked && <VersionJobs itemId={item.id} version={version}/>}
        {latest && !dirty && !busy && spec &&
          doc.access.role==='owner' && doc.effectiveFinalIds?.includes(item.id) && <BannerPress item={item} spec={spec}/>}
      </section>
      <section key={version} className="md-comments">
        {latest && !v.blocked && !item.removedAt && <ProofChecks item={item} locate={locate}
          writable={writable && !busy && !dirty && item.status!=='locked'}
          accept={reason=>void act('acceptProof',{reason})}/>}
        {latest && !item.removedAt && <SampleDownload item={item} disabled={busy || dirty}/>}
        {!review ? <b>{label}未送审</b> : <>
          <b>{label}{review.returned ? '已退回' : latest && item.status==='review' ? '待审稿' : '审稿记录'}</b>
          <small>送审 {by(review)}</small>
          {review.returned && <small>退回 {by(review.returned)}</small>}
          {latest && review.returned && !item.removedAt && <p>修改并保存为新版本后可再次送审。</p>}
          {!review.comments.length && <p>本版暂无批注</p>}
          {review.comments.map(c=><article key={c.id}>
            <b>{c.level==='blocking'?'阻断':'建议'} · {c.resolution?'已处理':review.returned?'已退回修改':'待处理'}</b>
            <p>{c.text}</p><small>批注 {by(c)}</small>
            {c.resolution ? <><p>{c.resolution.reason}</p><small>处理 {by(c.resolution)}</small></> :
              reviewing && <form onSubmit={e=>{
                e.preventDefault()
                void act('resolveReview',{commentId:c.id,reason:new FormData(e.currentTarget).get('reason')})
              }}>
                <input required name="reason" aria-label="处理理由" placeholder="填写处理理由" maxLength={500}/>
                <button disabled={busy}>记录处理结果</button>
              </form>}
          </article>)}
          {reviewing && <>
            <form onSubmit={e=>{
              e.preventDefault()
              const data = new FormData(e.currentTarget)
              void act('commentReview',{level:data.get('level'),text:data.get('text')},e.currentTarget)
            }}>
              <label>意见级别 <select name="level"><option value="suggestion">建议</option><option value="blocking">阻断</option></select></label>
              <textarea required name="text" aria-label="审稿意见" rows={3} placeholder="填写审稿意见" maxLength={500}/>
              <button className="md-primary" disabled={busy}>添加批注</button>
            </form>
            <button type="button" disabled={busy} onClick={()=>void act('returnReview')}>退回修改</button>
          </>}
          <FinalPanel item={item} version={version} act={act} disabled={busy || dirty}
            blocking={review.comments.some(c=>c.level==='blocking' && !c.resolution)}/>
        </>}
      </section>
    </div>
  </>
}

const reviewCss = `
.md-review{box-sizing:border-box;width:min(95vw,980px);max-height:92vh;padding:0 clamp(12px,2vw,24px) 20px;border:1px solid var(--md-line);border-radius:15px;background:var(--md-paper);color:inherit;overscroll-behavior:contain;overflow-wrap:anywhere}
.md-review::backdrop{background:#0b1c4359}
.md-review>.md-tools:first-of-type{position:sticky;top:0;background:var(--md-paper);border-bottom:1px solid var(--md-line);z-index:1}
.md-compare{display:grid;grid-template-columns:minmax(0,1.7fr) minmax(260px,1fr);gap:20px}
.md-proofs{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(46%,190px),1fr));gap:12px}
.md-proofs small{margin:4px 0 8px}
.md-comments,.md-comments form{display:grid;align-content:start;gap:8px}
.md-comments article,.md-comments form{padding-top:12px;border-top:1px solid var(--md-line)}
.md-review .md-final{min-width:0;padding:14px;background:var(--md-soft,#eef5ff);border-radius:10px}
.md-review .md-final label{display:grid;gap:4px}
.md-review .md-final input{box-sizing:border-box;width:100%;min-width:0}
.md-review .md-final summary{cursor:pointer;font-size:13px}
.md-comments p{margin:6px 0;white-space:pre-wrap}
.md-comments textarea{resize:vertical;box-sizing:border-box;width:100%;font:inherit;color:inherit;background:var(--md-paper);padding:10px;border:1px solid var(--md-line);border-radius:8px}
@media(max-width:720px){.md-compare{grid-template-columns:minmax(0,1fr)}}
`
