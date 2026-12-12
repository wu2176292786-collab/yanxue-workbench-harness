/**
 * 供应商表格导入：下载模板 → 上传 xlsx/csv → 字段对应（可改）→ 预览（错误/提醒/重复高亮，逐行决定新增/更新/跳过，重复默认跳过）
 * → 确认导入 → 结果与失败明细（可下载失败行）。以及导入记录列表。
 * 系统认不出表头时不拒绝：可以让 Agent 分析（只提建议），也可以自己指定表头行。
 * 缺「类别」列时可以整批指定一个类别；每一行可以展开看全部会导入的列并直接改；多工作表可以切换读哪一张。
 */
import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { CheckCircle2, Download, FileSpreadsheet, History, Info, Sparkles, Upload } from 'lucide-react'
import { ctxApi, type ImportBatch, type ImportRow } from './api.ts'
import { ASK_RESULT_TEXT, type AskAgent, type AskResult } from './ask.ts'
import {
  ADDS_LABEL, DUPLICATE_KIND, IMPORT_FIELDS, OUTCOME, columnLetter, decisionLabel, decisionOptions, effectiveDecision, fileSize, fmtDateTime, importAnalysisPrompt,
  importFieldLabel, missingRequiredMapping, rememberPendingImport, rowPricesText,
} from './format.ts'
import { Empty, ErrorBox, Modal, Skeleton, Tag, useLoad, useToast } from './parts.tsx'

type Decision = 'create' | 'update' | 'skip'
type RowFilter = 'all' | 'error' | 'warning' | 'duplicate'
const MAX_BYTES = 5 * 1024 * 1024

export function ImportWizard({ batchId, onClose, onCommitted, askAgent }: { batchId: string | null; onClose: () => void; onCommitted: () => void; askAgent?: AskAgent }) {
  const [batch, setBatch] = useState<ImportBatch | null>(null)
  // 刚上传的文件留着：多工作表要切换读哪一张时，用同一份文件重新读。
  const [file, setFile] = useState<File | null>(null)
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
      : step === 1 ? <UploadStep onUploaded={(b, f) => { setBatch(b); setFile(f) }} initialError={error} />
      : step === 2 ? <PreviewStep batch={batch!} file={file} onBatch={setBatch} onCommitted={b => { setBatch(b); onCommitted() }} askAgent={askAgent} />
      : <ResultStep batch={batch!} onAgain={() => { setBatch(null); setFile(null) }} onClose={onClose} onChanged={onCommitted} />}
  </Modal>
}

function UploadStep({ onUploaded, initialError }: { onUploaded: (b: ImportBatch, file: File) => void; initialError: unknown }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(initialError)
  const [localErr, setLocalErr] = useState('')
  const [over, setOver] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const upload = async (file: File | undefined) => {
    setLocalErr(''); setError(null)
    if (!file) return
    if (!/\.(xlsx|csv)$/i.test(file.name)) return setLocalErr('只支持 Excel（.xlsx）或 CSV 表格。旧版 .xls 请先在 Excel 里另存为 .xlsx。')
    if (file.size === 0) return setLocalErr('这个文件是空的（0 字节），请确认已经保存后再上传。')
    if (file.size > MAX_BYTES) return setLocalErr('表格不能超过 5 MB，请拆成几份分别导入。')
    setBusy(true)
    try { onUploaded(await ctxApi.uploadImport(file), file) } catch (e) { setError(e) } finally { setBusy(false); if (input.current) input.current.value = '' }
  }
  return <div className="cx-form">
    <div className="cx-alert info"><FileSpreadsheet size={16} /><div className="cx-alert-body">
      建议先<b>下载导入模板</b>，按模板填写：带 * 的列必填；学生价、教师价、团队价写数字（元），明确免费写「免费」，还没问价写「待询价」，不知道就留空。
      模板第 2 行是示例，导入时会自动跳过。表格里的公式只读取保存的结果，超链接和宏会被忽略。
      <br />已有的表格也能直接上传：表头不在第 1 行、列名不常见都没关系，上传后可以让 Agent 分析，或自己指定表头在哪一行。
    </div><a className="cx-btn small" href={ctxApi.templateUrl} download="供应商导入模板.xlsx"><Download size={13} />下载导入模板</a></div>
    <div className={`cx-drop${over ? ' over' : ''}`} onDragOver={e => { e.preventDefault(); setOver(true) }} onDragLeave={() => setOver(false)}
      onDrop={e => { e.preventDefault(); setOver(false); void upload(e.dataTransfer.files?.[0]) }}>
      <Upload size={28} />
      <div>把表格拖到这里，或</div>
      <button type="button" className="cx-btn primary" disabled={busy} onClick={() => input.current?.click()}>{busy ? '正在读取表格…' : '选择表格文件'}</button>
      <small>支持 .xlsx、.csv（CSV 用 UTF-8 或 GBK 编码、逗号或分号分隔都可以），不超过 5 MB、2000 行</small>
      <input ref={input} type="file" accept=".xlsx,.csv" hidden onChange={e => void upload(e.target.files?.[0])} />
    </div>
    {localErr && <div className="cx-alert" role="alert">{localErr}</div>}
    <ErrorBox error={error} />
  </div>
}

function PreviewStep({ batch, file, onBatch, onCommitted, askAgent }: { batch: ImportBatch; file: File | null; onBatch: (b: ImportBatch) => void; onCommitted: (b: ImportBatch) => void; askAgent?: AskAgent }) {
  const [mapping, setMapping] = useState<Record<string, string | null>>(batch.mapping)
  const [decisions, setDecisions] = useState<Record<string, Decision>>({})
  const [filter, setFilter] = useState<RowFilter>('all')
  const [busy, setBusy] = useState<'' | 'mapping' | 'commit' | 'header' | 'category' | 'row' | 'sheet'>('')
  const [error, setError] = useState<unknown>(null)
  const [headerRow, setHeaderRow] = useState('')
  const [asked, setAsked] = useState<'' | 'sending' | AskResult>('')
  const [expanded, setExpanded] = useState<number | null>(null)
  const [edits, setEdits] = useState<Record<string, string>>({})
  const [toast, showToast] = useToast()
  const cats = useLoad(() => ctxApi.categories(), [])
  const rows = batch.rows ?? []
  /** 原表还在：表头还没定，或必填列没对应全，或疑似两级表头。 */
  const pending = batch.sheet !== undefined
  const noHeader = batch.columns.length === 0
  const proposal = batch.proposal
  const proposalAt = proposal?.proposedAt
  const mappingDirty = JSON.stringify(mapping) !== JSON.stringify(batch.mapping)
  const missing = missingRequiredMapping(mapping, batch.defaultCategory)
  const missingBatch = missingRequiredMapping(batch.mapping, batch.defaultCategory)
  /** 这一行实际会导入的列（对应到字段的列），展开行时逐列显示。 */
  const mappedColumns = batch.columns.filter(c => batch.mapping[c])
  const categoryMapped = Object.values(batch.mapping).includes('category')
  const defaultCategory = batch.defaultCategory ?? ''
  const categoryOptions = [...(cats.data?.builtin ?? []).map(c => ({ value: c.key, label: c.label })), ...(cats.data?.custom ?? []).map(c => ({ value: `custom:${c}`, label: `${c}（自定义）` }))]
  const notices = batch.notices ?? []
  const sheets = batch.sheets ?? []
  const decisionOf = (r: ImportRow): Decision => effectiveDecision(r, decisions[String(r.rowNo)] ?? r.decision)
  const counts = useMemo(() => ({
    error: rows.filter(r => r.issues.some(i => i.level === 'error')).length,
    warning: rows.filter(r => r.issues.some(i => i.level === 'warning')).length,
    duplicate: rows.filter(r => r.duplicate).length,
  }), [rows])
  const shown = rows.filter(r => filter === 'all' ? true : filter === 'duplicate' ? r.duplicate : r.issues.some(i => i.level === filter))
  const plan = rows.reduce((acc, r) => { acc[decisionOf(r)]++; return acc }, { create: 0, update: 0, skip: 0 } as Record<Decision, number>)

  // Agent 把建议填回来之后自动刷新：窗口开着时每 4 秒看一次；窗口关过再打开会直接读到最新结果。
  useEffect(() => {
    if (!pending) return
    let alive = true
    const timer = setInterval(() => {
      ctxApi.importBatch(batch.batchId).then(next => {
        if (!alive || next.proposal?.proposedAt === proposalAt) return
        setMapping(next.mapping); setDecisions({}); setAsked(''); setExpanded(null); onBatch(next)
        showToast(next.proposal?.by === 'agent' ? 'Agent 的建议已填好，请核对' : '表头已重新识别')
      }).catch(() => { /* 轮询失败不打扰用户 */ })
    }, 4000)
    return () => { alive = false; clearInterval(timer) }
  }, [batch.batchId, pending, proposalAt, onBatch, showToast])

  const ask = async () => {
    if (!askAgent) return
    setAsked('sending')
    rememberPendingImport(window.sessionStorage, batch.batchId)
    try { setAsked(await askAgent(importAnalysisPrompt(batch))) } catch { setAsked('failed') }
  }
  /** 重新核对之后统一收尾：对应关系、逐行选择、展开的行都以最新一批为准。 */
  const apply = (next: ImportBatch) => { setMapping(next.mapping); setDecisions({}); setExpanded(null); onBatch(next) }
  const applyHeaderRow = async (rowNo = Number(headerRow)) => {
    if (!Number.isInteger(rowNo) || rowNo < 1) { setError(new Error('请填写表头所在的行号（表格左侧的行号，从 1 开始）')); return }
    setBusy('header'); setError(null)
    try { apply(await ctxApi.proposeImport(batch.batchId, { headerRow: rowNo })) } catch (e) { setError(e) } finally { setBusy('') }
  }
  const applyMapping = async () => {
    setBusy('mapping'); setError(null)
    try { apply(await ctxApi.patchImport(batch.batchId, { mapping })) } catch (e) { setError(e) } finally { setBusy('') }
  }
  /** 表里没有类别列（或有些行没填）时，整批指定一个类别。 */
  const applyDefaultCategory = async (value: string) => {
    setBusy('category'); setError(null)
    try { apply(await ctxApi.patchImport(batch.batchId, { defaultCategory: value || null })) } catch (e) { setError(e) } finally { setBusy('') }
  }
  /** 多工作表：换一张表读（用同一份文件重新读取，会生成一条新的导入记录）。 */
  const switchSheet = async (name: string | null, index: number) => {
    if (!file) return
    setBusy('sheet'); setError(null)
    try { apply(await ctxApi.uploadImport(file, { name, index })) } catch (e) { setError(e) } finally { setBusy('') }
  }
  const toggleRow = (r: ImportRow) => {
    if (expanded === r.rowNo) { setExpanded(null); return }
    setExpanded(r.rowNo)
    setEdits(Object.fromEntries(mappedColumns.map(c => [c, r.raw[c] ?? ''])))
  }
  const saveRow = async (r: ImportRow) => {
    const changed = Object.fromEntries(Object.entries(edits).filter(([c, v]) => v !== (r.raw[c] ?? '')))
    if (Object.keys(changed).length === 0) { setExpanded(null); return }
    setBusy('row'); setError(null)
    try { apply(await ctxApi.patchImport(batch.batchId, { rowEdits: { [r.rowNo]: changed } })); showToast(`第 ${r.rowNo} 行已重新核对`) } catch (e) { setError(e) } finally { setBusy('') }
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
    {proposal && <div className={`cx-alert ${proposal.by === 'agent' ? 'info' : 'ok'}`}><Sparkles size={16} /><div className="cx-alert-body">
      <b>{proposal.by === 'agent' ? 'Agent 的建议' : '你指定的表头'}</b>：表头在第 {proposal.headerRow} 行。{proposal.by === 'agent' ? '请核对下面的对应关系和每一行，确认无误后再点「确认导入」。' : ''}
      {proposal.notes.length > 0 && <ul className="cx-notes">{proposal.notes.map((n, i) => <li key={i}>{n}</li>)}</ul>}
    </div></div>}
    {notices.length > 0 && <div className="cx-alert info"><Info size={16} /><div className="cx-alert-body">
      <b>请留意</b>
      <ul className="cx-notes">{notices.map((n, i) => <li key={i}>{n}</li>)}</ul>
      {batch.twoLevel && <div className="cx-fix">
        <button type="button" className="cx-btn primary small" disabled={busy !== ''} onClick={() => void applyHeaderRow(batch.twoLevel!.subRow)}>{busy === 'header' ? '重新识别中…' : `改用第 ${batch.twoLevel.subRow} 行作表头`}</button>
        <span className="cx-sub">不对的话，也可以让 Agent 分析或自己指定表头行。</span>
      </div>}
    </div></div>}
    {sheets.length > 1 && <div className="cx-section">
      <div className="cx-section-head"><h3>这个文件有 {sheets.length} 张工作表</h3><span className="cx-sub">当前读取的是「{batch.sheetName ?? '第一张'}」；点别的表可以改成读那一张（会重新读取这份文件，生成一条新的导入记录）</span></div>
      <div className="cx-toolbar" style={{ padding: 0 }}>{sheets.map((sh, i) =>
        <button key={i} type="button" className="cx-chip" aria-pressed={sh.name === batch.sheetName} disabled={busy !== '' || !file} onClick={() => void switchSheet(sh.name, i + 1)}>{sh.name ?? `第 ${i + 1} 张`}<em>{sh.rows} 行</em></button>)}</div>
      {!file && <div className="cx-note">要换一张表，请重新上传这个文件。</div>}
    </div>}
    {pending && (noHeader || missingBatch.length > 0) && <div className="cx-alert warn"><FileSpreadsheet size={16} /><div className="cx-alert-body">
      {noHeader
        ? <><b>系统没能认出这份表格的表头。</b>可能是第一行是标题，或者列名不常见。可以让 Agent 分析，也可以自己指定表头在哪一行。</>
        : <><b>系统没认出「{missing.join('、')}」这一列。</b>可以自己在下面选对应的列，也可以让 Agent 帮忙看。</>}
      <div className="cx-fix">
        {askAgent
          ? <button type="button" className="cx-btn primary small" disabled={asked === 'sending'} onClick={() => void ask()}>{asked === 'sending' ? '正在交给 Agent…' : '让 Agent 分析这份表格'}</button>
          : <span className="cx-sub">这里打不开对话，请到对话里说「帮我分析导入批次 {batch.batchId}」</span>}
        <span className="cx-sub">Agent 只提建议，导入仍由你确认。也可以自己到对话里说「帮我分析导入批次 {batch.batchId}」</span>
      </div>
      {asked && asked !== 'sending' && <div className="cx-note">{ASK_RESULT_TEXT[asked]}</div>}
      <div className="cx-fix">
        <span>表头不在第 1 行？自己指定：表头在第</span>
        <input className="cx-input sm" style={{ width: 72 }} type="number" min={1} inputMode="numeric" value={headerRow} onChange={e => setHeaderRow(e.target.value)} aria-label="表头所在的行号" />
        <span>行</span>
        <button type="button" className="cx-btn small" disabled={busy !== '' || headerRow.trim() === ''} onClick={() => void applyHeaderRow()}>{busy === 'header' ? '重新识别中…' : '按这一行重新识别'}</button>
      </div>
    </div></div>}
    {pending && <SheetPeek rows={batch.sheet!.rows} />}

    {!noHeader && <>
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
      {!noHeader && (!categoryMapped || rows.some(r => !r.parsed?.category)) && <div className="cx-alert warn"><div className="cx-alert-body">
        <b>{categoryMapped ? '有些行没填类别。' : '表里没有「类别」列。'}</b>{categoryMapped ? '没填的行按哪个类别导入？' : '这批供应商属于哪个类别？'}
        <div className="cx-fix">
          <select className="cx-input sm" value={defaultCategory} disabled={busy !== ''} aria-label="整批导入的类别" onChange={e => void applyDefaultCategory(e.target.value)}>
            <option value="">请选择…</option>
            {defaultCategory && !categoryOptions.some(o => o.value === defaultCategory) && <option value={defaultCategory}>{defaultCategory.replace(/^custom:/, '')}（自定义）</option>}
            {categoryOptions.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
          {busy === 'category' && <span className="cx-sub">正在重新核对…</span>}
        </div>
        <div className="cx-note">选了之后，这些行都按这个类别导入；库里已有同名供应商的会被认出来，不会重复建。</div>
      </div></div>}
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
            const open = expanded === r.rowNo
            return <Fragment key={r.rowNo}>
              <tr className={hasError ? 'row-error' : r.duplicate ? 'row-dup' : hasWarn ? 'row-warn' : ''}>
                <td><div>第 {r.rowNo} 行</div><button type="button" className="cx-link" aria-expanded={open} onClick={() => toggleRow(r)}>{open ? '收起' : '查看全部列'}</button></td>
                <td><div className="cx-name">{r.parsed?.supplierName ?? Object.values(r.raw)[0] ?? '—'}</div></td>
                <td>{r.parsed?.serviceName ?? <span className="cx-muted">—</span>}</td>
                <td>{rowPricesText(r.parsed?.prices)}</td>
                <td>{r.issues.length === 0 ? <Tag tone="green">没有问题</Tag> : <div className="cx-issues">{r.issues.map((i, k) => <span key={k} className={i.level}>{i.level === 'error' ? '错误' : '提醒'}：{IMPORT_FIELDS.some(f => f.key === i.field) ? `${importFieldLabel(i.field)}，` : ''}{i.message}</span>)}</div>}</td>
                <td>{r.duplicate ? <><Tag tone="violet">{DUPLICATE_KIND[r.duplicate.kind] ?? '已存在'}</Tag>
                  {r.duplicate.categoryDiffers && <div className="cx-sub">库里已有同名供应商，但类别不同</div>}
                  {r.duplicate.confirmed && <div className="cx-sub">原价格已确认，更新会保留原价为历史版本，新价格待确认</div>}
                  {r.adds && <div className="cx-sub">这行会{ADDS_LABEL[r.adds]}，不改已有内容</div>}
                </> : <span className="cx-muted">新资料</span>}</td>
                <td><select value={decisionOf(r)} disabled={options.length === 1} aria-label={`第 ${r.rowNo} 行处理方式`}
                  onChange={e => setDecisions(d => ({ ...d, [String(r.rowNo)]: e.target.value as Decision }))}>
                  {options.map(o => <option key={o} value={o}>{decisionLabel(o, r)}</option>)}
                </select>{hasError && <div className="cx-sub">有错误，只能跳过</div>}</td>
              </tr>
              {open && <tr>
                <td colSpan={7} style={{ background: 'var(--cx-bg-soft, #f8fafc)' }}>
                  <div className="cx-sub" style={{ marginBottom: 8 }}>这一行会导入的每一列。改完点「保存这一行的修改」，这一行会重新核对；不需要的列可以在上面「表头对应」里改成「不导入」。</div>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: '8px 16px' }}>
                    {mappedColumns.map(col => <label key={col} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                      <span className="cx-sub">{importFieldLabel(batch.mapping[col])}（表格列：{col}）</span>
                      <input className="cx-input sm" value={edits[col] ?? ''} onChange={e => setEdits(prev => ({ ...prev, [col]: e.target.value }))} />
                    </label>)}
                  </div>
                  <div className="cx-fix" style={{ marginTop: 10 }}>
                    <button type="button" className="cx-btn primary small" disabled={busy !== ''} onClick={() => void saveRow(r)}>{busy === 'row' ? '正在核对…' : '保存这一行的修改'}</button>
                    <button type="button" className="cx-btn small" disabled={busy !== ''} onClick={() => setExpanded(null)}>取消</button>
                  </div>
                </td>
              </tr>}
            </Fragment>
          })}</tbody>
        </table>
      </div>}
    </>}

    <ErrorBox error={error} />
    <div className="cx-pane-foot" style={{ margin: '0 -20px -20px' }}>
      <span className="cx-sub">{noHeader ? '表头确认之后才能预览和导入。' : `将新增 ${plan.create} 行、更新 ${plan.update} 行、跳过 ${plan.skip} 行。更新会给已有供应商补上表里填了的字段，并给报价追加新版本；不会改写已有价格。`}</span>
      <span className="cx-spacer" />
      <button type="button" className="cx-btn primary" disabled={busy !== '' || mappingDirty || missing.length > 0 || plan.create + plan.update === 0} onClick={commit}>
        {busy === 'commit' ? '正在导入…' : '确认导入'}</button>
    </div>
    {toast}
  </div>
}

/** 原表前几行（只读）：让用户自己看出表头在哪一行。左边的数字是 Excel 行号，表头是 A、B、C… 列。 */
function SheetPeek({ rows }: { rows: { rowNo: number; cells: string[] }[] }) {
  const shown = rows.filter(r => r.cells.some(c => c.trim() !== '')).slice(0, 8)
  const width = Math.min(shown.reduce((n, r) => Math.max(n, r.cells.length), 0), 12)
  if (shown.length === 0) return null
  return <div className="cx-section">
    <div className="cx-section-head"><h3>表格前几行</h3><span className="cx-sub">有列名的那一行就是表头；完整内容可以横向滚动查看</span></div>
    <div className="cx-table-wrap cx-peek" style={{ padding: 0, overflowX: 'auto' }}>
      <table className="cx-table compact">
        <thead><tr><th>行号</th>{Array.from({ length: width }, (_, i) => <th key={i}>{columnLetter(i)}</th>)}</tr></thead>
        <tbody>{shown.map(r => <tr key={r.rowNo}>
          <td>第 {r.rowNo} 行</td>
          {Array.from({ length: width }, (_, i) => <td key={i} title={r.cells[i] ?? ''}>{r.cells[i] ?? ''}</td>)}
        </tr>)}</tbody>
      </table>
    </div>
  </div>
}

function ResultStep({ batch, onAgain, onClose, onChanged }: { batch: ImportBatch; onAgain: () => void; onClose: () => void; onChanged: () => void }) {
  const rows = batch.rows ?? []
  const failed = rows.filter(r => r.result?.outcome === 'failed')
  const notes = rows.filter(r => r.result?.message && r.result.outcome !== 'failed')
  // 这批真正写入的报价（新建的，或追加了新版本的）。
  const quoteCount = rows.reduce((n, r) => n + (r.result?.quoteIds?.length ?? 0), 0)
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const [done, setDone] = useState<{ confirmed: number; already: number; moved: number } | null>(null)
  const confirmQuotes = async () => {
    setBusy(true); setError(null)
    try { setDone(await ctxApi.confirmImportedQuotes(batch.batchId)); setConfirming(false); onChanged() } catch (e) { setError(e) } finally { setBusy(false) }
  }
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
    {batch.status === 'committed' && quoteCount > 0 && <div className="cx-section">
      <div className="cx-section-head"><h3>导入的报价</h3><span className="cx-sub">这批一共写入 {quoteCount} 条报价。导入的报价一律是「待确认」，核对过才能当确认价用。</span></div>
      {done
        ? <div className="cx-alert ok"><CheckCircle2 size={16} /><div className="cx-alert-body">已标为「已确认」{done.confirmed} 条{done.already ? `，另有 ${done.already} 条之前已经确认过` : ''}{done.moved ? `，${done.moved} 条导入之后又改过价，没有动` : ''}。</div></div>
        : confirming
          ? <div className="cx-alert warn"><div className="cx-alert-body">确认后这些价格会显示为「已确认」，可以用于正式报价。供应商的资质仍要逐家核验。
            <div className="cx-fix">
              <button type="button" className="cx-btn primary small" disabled={busy} onClick={() => void confirmQuotes()}>{busy ? '正在确认…' : `确认把这 ${quoteCount} 条标为已确认`}</button>
              <button type="button" className="cx-btn small" disabled={busy} onClick={() => setConfirming(false)}>先不确认</button>
            </div></div></div>
          : <button type="button" className="cx-btn small" onClick={() => setConfirming(true)}>把这批导入的 {quoteCount} 条报价标为已确认</button>}
      <ErrorBox error={error} />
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
  const [deleting, setDeleting] = useState<string | null>(null)
  const [busyId, setBusyId] = useState('')
  const [error, setError] = useState<unknown>(null)
  const remove = async (batchId: string) => {
    setBusyId(batchId); setError(null)
    try { await ctxApi.deleteImport(batchId); setDeleting(null); await list.reload() } catch (e) { setError(e) } finally { setBusyId('') }
  }
  return <Modal size="wide" title="导入记录" sub="最近 20 次" onClose={onClose}>
    {list.error ? <ErrorBox error={list.error} onRetry={list.reload} />
      : list.loading ? <Skeleton rows={4} />
      : items.length === 0 ? <Empty icon={<History size={22} />} title="还没有导入过表格" text="下载模板填好后上传，就能一次登记很多家供应商和报价。">
        <a className="cx-btn" href={ctxApi.templateUrl} download="供应商导入模板.xlsx"><Download size={14} />下载模板开始导入</a>
        <button type="button" className="cx-btn primary" onClick={onNew}><Upload size={14} />上传表格</button>
      </Empty>
      : <>
        <table className="cx-table compact clickable">
          <thead><tr><th>文件</th><th>上传时间</th><th>状态</th><th>结果</th><th /></tr></thead>
          <tbody>{items.map(b => <tr key={b.batchId} onClick={() => onOpen(b.batchId)}>
            <td><div className="cx-name">{b.fileName}</div><div className="cx-sub">{fileSize(b.fileSize)}{b.sheetName ? ` · 工作表「${b.sheetName}」` : ''}</div></td>
            <td>{fmtDateTime(b.createdAt)}</td>
            <td><Tag tone={b.status === 'committed' ? 'green' : b.status === 'failed' ? 'red' : 'orange'}>{BATCH_STATUS[b.status] ?? b.status}</Tag></td>
            <td className="cx-sub">{b.status === 'committed' ? `新增 ${b.summary.created} · 更新 ${b.summary.updated} · 跳过 ${b.summary.skipped} · 失败 ${b.summary.failed}`
              : (b.sheetPending ?? b.sheet !== undefined) ? '表头还没确认，等 Agent 分析或自己指定' : `共 ${b.summary.total} 行，${b.summary.errors} 行有错误`}</td>
            <td onClick={e => e.stopPropagation()}>
              {deleting === b.batchId
                ? <div className="cx-fix">
                  <span className="cx-sub">只删这条记录，已导入的供应商和报价不动。</span>
                  <button type="button" className="cx-btn small" disabled={busyId !== ''} onClick={() => void remove(b.batchId)}>{busyId === b.batchId ? '正在删除…' : '删除'}</button>
                  <button type="button" className="cx-btn small" disabled={busyId !== ''} onClick={() => setDeleting(null)}>取消</button>
                </div>
                : <><button type="button" className="cx-link" onClick={() => onOpen(b.batchId)}>{b.status === 'previewed' ? '继续导入' : '查看结果'}</button>
                  <button type="button" className="cx-link" style={{ marginLeft: 12 }} onClick={() => setDeleting(b.batchId)}>删除</button></>}
            </td>
          </tr>)}</tbody>
        </table>
        <ErrorBox error={error} />
      </>}
  </Modal>
}
