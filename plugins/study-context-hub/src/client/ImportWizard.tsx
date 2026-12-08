/**
 * 供应商表格导入：下载模板 → 上传 xlsx/csv → 字段对应（可改）→ 预览（错误/提醒/重复高亮，逐行决定新增/更新/跳过，重复默认跳过）
 * → 确认导入 → 结果与失败明细（可下载失败行）。以及导入记录列表。
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { CheckCircle2, Download, FileSpreadsheet, History, Upload } from 'lucide-react'
import { ctxApi, type ImportBatch, type ImportRow } from './api.ts'
import {
  DECISION, DUPLICATE_KIND, IMPORT_FIELDS, OUTCOME, decisionOptions, effectiveDecision, fileSize, fmtDateTime, importFieldLabel, missingRequiredMapping, rowPricesText,
} from './format.ts'
import { Empty, ErrorBox, Modal, Skeleton, Tag, useLoad } from './parts.tsx'

type Decision = 'create' | 'update' | 'skip'
type RowFilter = 'all' | 'error' | 'warning' | 'duplicate'
const MAX_BYTES = 5 * 1024 * 1024

export function ImportWizard({ batchId, onClose, onCommitted }: { batchId: string | null; onClose: () => void; onCommitted: () => void }) {
  const [batch, setBatch] = useState<ImportBatch | null>(null)
  const [loadingBatch, setLoadingBatch] = useState(batchId !== null)
  const [error, setError] = useState<unknown>(null)
  useEffect(() => {
    if (!batchId) return
    let alive = true
    ctxApi.importBatch(batchId).then(b => { if (alive) setBatch(b) }, e => { if (alive) setError(e) }).finally(() => { if (alive) setLoadingBatch(false) })
    return () => { alive = false }
  }, [batchId])
  const step = !batch ? 1 : batch.status === 'previewed' ? 2 : 3
  return <Modal size="wide" title="导入供应商表格" sub={batch ? `${batch.fileName} · ${fileSize(batch.fileSize)}${batch.sheetName ? ` · 工作表「${batch.sheetName}」` : ''}` : '一行 = 一家供应商的一项服务和它的价格'} onClose={onClose}>
    <div className="cx-steps" aria-label="导入步骤">
      <span className={step === 1 ? 'on' : ''}><b>1</b>上传表格</span><i />
      <span className={step === 2 ? 'on' : ''}><b>2</b>核对并选择</span><i />
      <span className={step === 3 ? 'on' : ''}><b>3</b>导入结果</span>
    </div>
    {loadingBatch ? <Skeleton rows={6} />
      : step === 1 ? <UploadStep onUploaded={setBatch} initialError={error} />
      : step === 2 ? <PreviewStep batch={batch!} onBatch={setBatch} onCommitted={b => { setBatch(b); onCommitted() }} />
      : <ResultStep batch={batch!} onAgain={() => setBatch(null)} onClose={onClose} />}
  </Modal>
}

function UploadStep({ onUploaded, initialError }: { onUploaded: (b: ImportBatch) => void; initialError: unknown }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(initialError)
  const [localErr, setLocalErr] = useState('')
  const [over, setOver] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const upload = async (file: File | undefined) => {
    setLocalErr(''); setError(null)
    if (!file) return
    if (!/\.(xlsx|csv)$/i.test(file.name)) return setLocalErr('只支持 Excel（.xlsx）或 CSV 表格。旧版 .xls 请先在 Excel 里另存为 .xlsx。')
    if (file.size > MAX_BYTES) return setLocalErr('表格不能超过 5 MB，请拆成几份分别导入。')
    setBusy(true)
    try { onUploaded(await ctxApi.uploadImport(file)) } catch (e) { setError(e) } finally { setBusy(false); if (input.current) input.current.value = '' }
  }
  return <div className="cx-form">
    <div className="cx-alert info"><FileSpreadsheet size={16} /><div className="cx-alert-body">
      建议先<b>下载导入模板</b>，按模板填写：带 * 的列必填；学生价、教师价、团队价写数字（元），明确免费写「免费」，还没问价写「待询价」，不知道就留空。
      模板第 2 行是示例，导入时会自动跳过。表格里的公式只读取保存的结果，超链接和宏会被忽略。
    </div><a className="cx-btn small" href={ctxApi.templateUrl} download="供应商导入模板.xlsx"><Download size={13} />下载导入模板</a></div>
    <div className={`cx-drop${over ? ' over' : ''}`} onDragOver={e => { e.preventDefault(); setOver(true) }} onDragLeave={() => setOver(false)}
      onDrop={e => { e.preventDefault(); setOver(false); void upload(e.dataTransfer.files?.[0]) }}>
      <Upload size={28} />
      <div>把表格拖到这里，或</div>
      <button type="button" className="cx-btn primary" disabled={busy} onClick={() => input.current?.click()}>{busy ? '正在读取表格…' : '选择表格文件'}</button>
      <small>支持 .xlsx、.csv（CSV 请用 UTF-8 编码保存），不超过 5 MB、2000 行</small>
      <input ref={input} type="file" accept=".xlsx,.csv" hidden onChange={e => void upload(e.target.files?.[0])} />
    </div>
    {localErr && <div className="cx-alert" role="alert">{localErr}</div>}
    <ErrorBox error={error} />
  </div>
}

function PreviewStep({ batch, onBatch, onCommitted }: { batch: ImportBatch; onBatch: (b: ImportBatch) => void; onCommitted: (b: ImportBatch) => void }) {
  const [mapping, setMapping] = useState<Record<string, string | null>>(batch.mapping)
  const [decisions, setDecisions] = useState<Record<string, Decision>>({})
  const [filter, setFilter] = useState<RowFilter>('all')
  const [busy, setBusy] = useState<'' | 'mapping' | 'commit'>('')
  const [error, setError] = useState<unknown>(null)
  const rows = batch.rows ?? []
  const mappingDirty = JSON.stringify(mapping) !== JSON.stringify(batch.mapping)
  const missing = missingRequiredMapping(mapping)
  const decisionOf = (r: ImportRow): Decision => effectiveDecision(r, decisions[String(r.rowNo)] ?? r.decision)
  const counts = useMemo(() => ({
    error: rows.filter(r => r.issues.some(i => i.level === 'error')).length,
    warning: rows.filter(r => r.issues.some(i => i.level === 'warning')).length,
    duplicate: rows.filter(r => r.duplicate).length,
  }), [rows])
  const shown = rows.filter(r => filter === 'all' ? true : filter === 'duplicate' ? r.duplicate : r.issues.some(i => i.level === filter))
  const plan = rows.reduce((acc, r) => { acc[decisionOf(r)]++; return acc }, { create: 0, update: 0, skip: 0 } as Record<Decision, number>)

  const applyMapping = async () => {
    setBusy('mapping'); setError(null)
    try { const next = await ctxApi.patchImport(batch.batchId, { mapping }); setDecisions({}); onBatch(next); setMapping(next.mapping) } catch (e) { setError(e) } finally { setBusy('') }
  }
  const commit = async () => {
    setBusy('commit'); setError(null)
    try {
      const changed = Object.fromEntries(Object.entries(decisions).filter(([rowNo, d]) => rows.find(r => String(r.rowNo) === rowNo)?.decision !== d))
      if (Object.keys(changed).length) onBatch(await ctxApi.patchImport(batch.batchId, { rowDecisions: changed }))
      onCommitted(await ctxApi.commitImport(batch.batchId))
    } catch (e) { setError(e) } finally { setBusy('') }
  }
  const setAll = (from: 'duplicate' | 'fresh', to: Decision) => setDecisions(prev => {
    const next = { ...prev }
    for (const r of rows) if (decisionOptions(r).includes(to) && (from === 'duplicate' ? r.duplicate : !r.duplicate)) next[String(r.rowNo)] = to
    return next
  })

  return <div className="cx-form">
    <div className="cx-section">
      <div className="cx-section-head"><h3>表头对应</h3><span className="cx-sub">系统已按表头自动对应，可以修改；不需要的列选「不导入」</span></div>
      <div className="cx-mapping">{batch.columns.map(col => <label key={col}>
        <span title={col}>表格列：{col}</span>
        <select className="cx-input sm" value={mapping[col] ?? ''} onChange={e => setMapping(m => ({ ...m, [col]: e.target.value || null }))}>
          <option value="">不导入</option>
          {IMPORT_FIELDS.map(f => <option key={f.key} value={f.key}>{f.label}{f.required ? '（必填）' : ''}</option>)}
        </select>
      </label>)}</div>
      {missing.length > 0 && <div className="cx-alert warn">还没有对应到必填项：{missing.join('、')}。</div>}
      {mappingDirty && <div><button type="button" className="cx-btn primary small" disabled={busy !== ''} onClick={applyMapping}>{busy === 'mapping' ? '重新核对中…' : '按新的对应关系重新核对'}</button>
        <span className="cx-sub" style={{ marginLeft: 8 }}>修改对应关系后需要重新核对，逐行的选择会重置。</span></div>}
    </div>

    <div className="cx-summary">
      <div><b>{batch.summary.total}</b>总行数</div>
      <div className="green"><b>{batch.summary.valid}</b>可导入</div>
      <div className="orange"><b>{batch.summary.warnings}</b>有提醒</div>
      <div className="red"><b>{batch.summary.errors}</b>有错误</div>
      <div className="violet"><b>{batch.summary.duplicates}</b>与已有资料重复</div>
    </div>

    <div className="cx-toolbar" style={{ padding: 0 }}>
      {([['all', '全部', rows.length], ['error', '有错误', counts.error], ['warning', '有提醒', counts.warning], ['duplicate', '重复', counts.duplicate]] as const).map(([k, label, n]) =>
        <button key={k} type="button" className="cx-chip" aria-pressed={filter === k} onClick={() => setFilter(k)}>{label}<em>{n}</em></button>)}
      <span className="cx-spacer" />
      {counts.duplicate > 0 && <>
        <button type="button" className="cx-btn small" onClick={() => setAll('duplicate', 'update')}>重复行全部更新</button>
        <button type="button" className="cx-btn small" onClick={() => setAll('duplicate', 'skip')}>重复行全部跳过</button>
      </>}
    </div>

    {rows.length === 0 ? <Empty icon={<FileSpreadsheet size={22} />} title="表格里没有读到数据行" text="请检查表头是否在第 1 行、数据是否从第 3 行开始（第 2 行是示例说明）。" />
      : <div className="cx-table-wrap" style={{ padding: 0, maxHeight: 460, overflowY: 'auto' }}>
        <table className="cx-table compact">
          <thead><tr><th>行号</th><th>供应商</th><th>服务</th><th>价格</th><th>检查结果</th><th>重复情况</th><th>处理方式</th></tr></thead>
          <tbody>{shown.map(r => {
            const hasError = r.issues.some(i => i.level === 'error')
            const hasWarn = r.issues.some(i => i.level === 'warning')
            const options = decisionOptions(r)
            return <tr key={r.rowNo} className={hasError ? 'row-error' : r.duplicate ? 'row-dup' : hasWarn ? 'row-warn' : ''}>
              <td>第 {r.rowNo} 行</td>
              <td><div className="cx-name">{r.parsed?.supplierName ?? Object.values(r.raw)[0] ?? '—'}</div></td>
              <td>{r.parsed?.serviceName ?? <span className="cx-muted">—</span>}</td>
              <td>{rowPricesText(r.parsed?.prices)}</td>
              <td>{r.issues.length === 0 ? <Tag tone="green">没有问题</Tag> : <div className="cx-issues">{r.issues.map((i, k) => <span key={k} className={i.level}>{i.level === 'error' ? '错误' : '提醒'}：{IMPORT_FIELDS.some(f => f.key === i.field) ? `${importFieldLabel(i.field)}，` : ''}{i.message}</span>)}</div>}</td>
              <td>{r.duplicate ? <><Tag tone="violet">{DUPLICATE_KIND[r.duplicate.kind] ?? '已存在'}</Tag>{r.duplicate.confirmed && <div className="cx-sub">原价格已确认，更新会保留原价为历史版本，新价格待确认</div>}</> : <span className="cx-muted">新资料</span>}</td>
              <td><select value={decisionOf(r)} disabled={options.length === 1} aria-label={`第 ${r.rowNo} 行处理方式`}
                onChange={e => setDecisions(d => ({ ...d, [String(r.rowNo)]: e.target.value as Decision }))}>
                {options.map(o => <option key={o} value={o}>{DECISION[o]}</option>)}
              </select>{hasError && <div className="cx-sub">有错误，只能跳过</div>}</td>
            </tr>
          })}</tbody>
        </table>
      </div>}

    <ErrorBox error={error} />
    <div className="cx-pane-foot" style={{ margin: '0 -20px -20px' }}>
      <span className="cx-sub">将新增 {plan.create} 行、更新 {plan.update} 行、跳过 {plan.skip} 行。更新只会给报价追加新版本，不会改写原有价格。</span>
      <span className="cx-spacer" />
      <button type="button" className="cx-btn primary" disabled={busy !== '' || mappingDirty || missing.length > 0 || plan.create + plan.update === 0} onClick={commit}>
        {busy === 'commit' ? '正在导入…' : '确认导入'}</button>
    </div>
  </div>
}

function ResultStep({ batch, onAgain, onClose }: { batch: ImportBatch; onAgain: () => void; onClose: () => void }) {
  const rows = batch.rows ?? []
  const failed = rows.filter(r => r.result?.outcome === 'failed')
  const notes = rows.filter(r => r.result?.message && r.result.outcome !== 'failed')
  return <div className="cx-form">
    <div className={`cx-alert ${batch.summary.failed ? 'warn' : 'ok'}`}><CheckCircle2 size={16} /><div className="cx-alert-body">
      {batch.status === 'failed' ? '这次导入没有完成。' : '导入完成。'}{batch.replayed ? '（这批表格之前已经导入过，下面是当时的结果，没有重复导入。）' : ''}
      {batch.committedAt ? ` 完成时间 ${fmtDateTime(batch.committedAt)}。` : ''}
    </div></div>
    <div className="cx-summary">
      <div className="green"><b>{batch.summary.created}</b>新增</div>
      <div className="violet"><b>{batch.summary.updated}</b>更新</div>
      <div><b>{batch.summary.skipped}</b>跳过</div>
      <div className="red"><b>{batch.summary.failed}</b>失败</div>
    </div>
    {failed.length > 0 && <div className="cx-section">
      <div className="cx-section-head"><h3>失败明细</h3><span className="cx-spacer" />
        <a className="cx-btn small" href={ctxApi.failuresUrl(batch.batchId)} download="导入失败行.csv"><Download size={13} />下载失败行</a></div>
      <div className="cx-note">下载的表格保留了原来的列，并多一列「失败原因」。改好之后可以直接重新导入。</div>
      <table className="cx-table compact"><thead><tr><th>行号</th><th>供应商</th><th>原因</th></tr></thead>
        <tbody>{failed.map(r => <tr key={r.rowNo} className="row-error"><td>第 {r.rowNo} 行</td><td>{r.parsed?.supplierName ?? '—'}</td><td>{r.result?.message ?? '未知原因'}</td></tr>)}</tbody></table>
    </div>}
    {notes.length > 0 && <div className="cx-section">
      <h3>需要留意</h3>
      <div className="cx-issues">{notes.map(r => <span key={r.rowNo} className="warning">第 {r.rowNo} 行（{OUTCOME[r.result!.outcome]}）：{r.result!.message}</span>)}</div>
    </div>}
    <div className="cx-pane-foot" style={{ margin: '0 -20px -20px' }}>
      <button type="button" className="cx-btn" onClick={onAgain}><Upload size={14} />再导入一份</button>
      <span className="cx-spacer" />
      <button type="button" className="cx-btn primary" onClick={onClose}>完成</button>
    </div>
  </div>
}

const BATCH_STATUS: Record<string, string> = { previewed: '待确认导入', committed: '已导入', failed: '导入失败' }

export function ImportHistory({ onClose, onOpen, onNew }: { onClose: () => void; onOpen: (batchId: string) => void; onNew: () => void }) {
  const list = useLoad(() => ctxApi.imports(), [])
  const items = list.data ?? []
  return <Modal size="wide" title="导入记录" sub="最近 20 次" onClose={onClose}>
    {list.error ? <ErrorBox error={list.error} onRetry={list.reload} />
      : list.loading ? <Skeleton rows={4} />
      : items.length === 0 ? <Empty icon={<History size={22} />} title="还没有导入过表格" text="下载模板填好后上传，就能一次登记很多家供应商和报价。">
        <a className="cx-btn" href={ctxApi.templateUrl} download="供应商导入模板.xlsx"><Download size={14} />下载模板开始导入</a>
        <button type="button" className="cx-btn primary" onClick={onNew}><Upload size={14} />上传表格</button>
      </Empty>
      : <table className="cx-table compact clickable">
        <thead><tr><th>文件</th><th>上传时间</th><th>状态</th><th>结果</th><th /></tr></thead>
        <tbody>{items.map(b => <tr key={b.batchId} onClick={() => onOpen(b.batchId)}>
          <td><div className="cx-name">{b.fileName}</div><div className="cx-sub">{fileSize(b.fileSize)}</div></td>
          <td>{fmtDateTime(b.createdAt)}</td>
          <td><Tag tone={b.status === 'committed' ? 'green' : b.status === 'failed' ? 'red' : 'orange'}>{BATCH_STATUS[b.status] ?? b.status}</Tag></td>
          <td className="cx-sub">{b.status === 'committed' ? `新增 ${b.summary.created} · 更新 ${b.summary.updated} · 跳过 ${b.summary.skipped} · 失败 ${b.summary.failed}` : `共 ${b.summary.total} 行，${b.summary.errors} 行有错误`}</td>
          <td><button type="button" className="cx-link">{b.status === 'previewed' ? '继续导入' : '查看结果'}</button></td>
        </tr>)}</tbody>
      </table>}
  </Modal>
}
