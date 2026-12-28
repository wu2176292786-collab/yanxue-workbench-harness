import {inkEnabled} from '../ink.ts'
import {samples} from '../samples.ts'
/**
 * 左栏里的「本项目物料清单」：这个项目要做哪些物料、各自做到哪一步。
 * 助手提议的行在这里等用户确认；点一行就把它的内容放进右边的表单。
 */
import { useEffect, useRef, useState } from 'react'
import { Check, Trash2 } from 'lucide-react'
import { cancelSheetRun, confirmSheet, confirmSheetItem, removeSheetItem, type SheetItem } from './sheet-api.ts'
import type { SheetSnapshot, SheetStore } from './sheet-store.ts'
import { BackgroundResult } from './BackgroundResult.tsx'
import { PressStatus } from './PressJob.tsx'
import { track } from '../telemetry.ts'

const STATE_TONE: Record<string, string> = { unconfirmed: 'warn', incomplete: 'warn', ready: 'go', requested: 'info', changed: 'warn', done: 'ok' }

export function SheetBlock({ store, snap, icons, onOpen, checkbox, onLocate }: {
  store: SheetStore
  snap: SheetSnapshot
  icons: Record<string, string>
  onOpen(item: SheetItem): void
  onLocate?(projectId: string, rowId: string): void
  checkbox?(item: SheetItem): React.ReactNode
}) {
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const projectId = snap.projectId
  const items = snap.sheet?.items ?? []
  const pending = snap.sheet?.counts.unconfirmed ?? 0

  // 待确认的行是什么时候出现在用户眼前的：用来算「看了多久才点确认」。
  const shownAt = useRef<number | null>(null)
  useEffect(() => { shownAt.current = pending > 0 ? shownAt.current ?? Date.now() : null }, [pending])
  const sinceShown = () => (shownAt.current === null ? 0 : Date.now() - shownAt.current)

  if (!projectId) return null
  const act = async (key: string, run: () => Promise<void>) => {
    if (busy) return
    setBusy(key); setError(null)
    try { await run() } catch (e) { setError((e as Error).message) } finally { setBusy(null) }
  }
  const confirmOne = (item: SheetItem) => act(item.rowId, async () => {
    track('ui.sheet_confirm_click', projectId, { msSinceShown: sinceShown(), all: false, rows: 1 })
    store.put(projectId, (await confirmSheetItem(projectId, item.rowId, undefined, fetch, item.revision)).item, item.revision)
  })
  const run = snap.sheet?.run ?? null
  const stopRun = () => act('run', async () => { if (run) store.replace((await cancelSheetRun(projectId, run.id)).sheet) })
  const confirmAll = () => act('all', async () => {
    track('ui.sheet_confirm_click', projectId, { msSinceShown: sinceShown(), all: true, rows: pending })
    store.replace((await confirmSheet(projectId)).sheet)
  })
  const remove = (item: SheetItem) => act(item.rowId, async () => {
    if (!window.confirm(`把「${item.name}」从物料清单里删掉？${item.assetId ? '已归档的成品仍留在素材中心。' : ''}`)) return
    await removeSheetItem(projectId, item.rowId)
    await store.reload()
  })

  return <section className="yx-ms-sheet" aria-label="本项目物料清单">
    <div className="yx-ms-sheet-head">
      <b>物料清单{items.length > 0 && <small> {items.length}</small>}</b>
      {pending > 0 && <button type="button" className="yx-ms-link" disabled={busy !== null} onClick={confirmAll}>全部确认（{pending}）</button>}
    </div>
    {run && !items.some(i=>i.run?.id===run.id && i.run.background) && <p className="yx-ms-sheet-run" role="status">
      <span>已批准 {run.total} 张，待发确认指令 {run.remaining}，助手已接单 {run.claimed}，已归档 {run.archived}{run.outdated > 0 && `，${run.outdated} 行内容改过需重新批准`}</span>
      {run.remaining + run.outdated > 0 && <button type="button" className="yx-ms-link" disabled={busy !== null} onClick={() => void stopRun()}>停止剩下的</button>}
    </p>}
    {snap.error && <p className="yx-ms-error" role="alert">{snap.error} <button type="button" className="yx-ms-link" onClick={() => void store.reload()}>重试</button></p>}
    {error && <p className="yx-ms-error" role="alert">{error}</p>}
    {!snap.sheet && snap.loading && <p className="yx-ms-hint" role="status">正在读取物料清单…</p>}
    {snap.sheet && items.length === 0 && <p className="yx-ms-hint">还没有物料。选一种物料填好后点「加入清单」，或让助手按项目提议。</p>}
    {items.map(item => <div key={item.rowId} className={`yx-ms-sheet-row${snap.activeRowId === item.rowId ? ' is-active' : ''}`} data-state={item.state ?? 'unsupported'}>
      {checkbox?.(item)}
      <button type="button" className="yx-ms-sheet-open" disabled={!item.supported} title={item.supported ? item.values?.title || '打开这一行' : item.note}
        aria-pressed={snap.activeRowId === item.rowId} onClick={() => { track('ui.sheet_open_row', projectId, { state: item.state ?? 'unsupported' }); onOpen(item) }}>
        <span className="yx-ms-item-icon" aria-hidden="true">{inkEnabled&&item.materialId&&samples[item.materialId]?<img className="materialSample" src={samples[item.materialId]} alt=""/>:(item.materialId && icons[item.materialId]) || '📦'}</span>
        <span className="yx-ms-sheet-text">
          <span className="yx-ms-item-name">{item.name}{item.quantity > 1 && <small> ×{item.quantity}</small>}</span>
          {item.values?.title && item.values.title !== item.name && <small className="yx-ms-sheet-title">{item.values.title}</small>}
          {item.check && <small className="yx-ms-sheet-check" data-level={item.check.level} title={item.check.items.map(i => `${i.level === 'ok' ? '✓' : i.level === 'warn' ? '!' : '?'} ${i.text}`).join('\n')}>
            {item.check.items.some(i => i.level === 'warn') ? `自检 ${item.check.items.filter(i => i.level === 'warn').length} 项要处理` : '尺寸已核对，文字未自动识别'}
          </small>}
          {item.assetId && <small className="yx-ms-sheet-check">{item.acceptance
            ? item.acceptance.acceptedWarnings ? '已验收并接受风险' : '用户已验收'
            : '历史归档，无验收记录'}</small>}
          <i className="yx-ms-chip" data-tone={item.supported ? STATE_TONE[item.state ?? ''] : 'mute'}>
            {item.run?.background ? item.stateLabel : item.supported ? (item.run?.valid && !item.run.claimed ? '待发确认指令' :
              item.run?.claimed && item.state==='requested' ? '助手已接单' : item.stateLabel) : item.assetId ? '已归档' : '不支持'}{item.addedBy === 'agent' && !item.confirmed ? (item.requestedAs ? ' · 你点名的' : ' · 助手提议') : ''}
          </i>
        </span>
      </button>
      <span className="yx-ms-sheet-actions">
      {item.assetId && item.acceptance?.vector && <a className="yx-ms-link" download="研学条幅.svg" href={'/study/api/assets/'+encodeURIComponent(item.assetId)+'/print-source'} aria-label="下载归档条幅矢量源文件">SVG</a>}
      {onLocate && item.addedBy === 'agent' && !item.confirmed && <button type="button" className="yx-ms-link"
        aria-label={'在设计台核对提议' + item.name} onClick={() => onLocate(projectId,item.rowId)}>核对活动资料</button>}
      {item.supported && !item.confirmed && <button type="button" className="yx-ms-icon-btn" title="确认要做这种物料" aria-label={`确认${item.name}`} disabled={busy !== null} onClick={() => void confirmOne(item)}><Check size={14} /></button>}
      <button type="button" className="yx-ms-icon-btn" title="从清单里删掉" aria-label={`删除${item.name}`} disabled={busy !== null || ['running','queued'].includes(item.run?.background?.state??'')} onClick={() => void remove(item)}><Trash2 size={13} /></button>
      </span>
      {item.run?.valid && !item.run.claimed && !item.run.background &&
        <label style={{gridColumn:'1 / -1',width:'100%'}}>复制后单独发送到本项目对话
          <input readOnly style={{width:'100%'}} aria-label={item.name + '生成确认指令'} onFocus={e=>e.currentTarget.select()}
            value={`确认生成 ${projectId} ${item.rowId}`} />
        </label>}
      {item.run?.background && <BackgroundResult key={projectId+item.run.id+item.revision} row={item} projectId={projectId}
        reload={()=>void store.reload()} stop={()=>void act('run',async()=>store.replace((await cancelSheetRun(projectId,item.run!.id)).sheet))}/>}
      {item.press && <PressStatus key={item.press.id} projectId={projectId} row={item} reload={()=>store.reload()}/>}
    </div>)}
  </section>
}
