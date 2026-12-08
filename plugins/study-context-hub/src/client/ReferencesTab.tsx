/**
 * 研学方案参考库：上传（标题、标签、类型）、列表（建索引状态）、全文搜索（带出处）、详情看分段、
 * 编辑标签并确认分类、删除（二次确认）、下载原文。
 */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { BookOpenText, CheckCircle2, Download, FileText, Pencil, Search, Trash2, Upload, X } from 'lucide-react'
import { ctxApi, type ReferenceDocument, type SearchHit } from './api.ts'
import { DOC_TYPE, INDEX_STATUS, fileSize, fmtDate, fmtDateTime, parseTags } from './format.ts'
import { Confirm, Drawer, Empty, ErrorBox, Field, Modal, Skeleton, Tag, useLoad, useToast } from './parts.tsx'

const PAGE = 30
const MAX_BYTES = 20 * 1024 * 1024
const ACCEPT = '.docx,.pdf,.md,.txt,.ppt,.pptx,.xlsx,.xls,.png,.jpg,.jpeg'

function indexTag(d: ReferenceDocument) {
  if (d.indexStatus === 'indexed') return <Tag tone="green">已建索引 · {d.chunkCount} 段</Tag>
  if (d.indexStatus === 'unsupported') return <Tag tone="gray">已保存，暂不支持搜索此格式</Tag>
  return <Tag tone="red">解析失败</Tag>
}

/** 在片段里高亮搜索词（只做纯文本切分，不插入任何外部内容）。 */
function highlight(text: string, query: string): ReactNode {
  const words = query.split(/\s+/).map(w => w.trim()).filter(w => w.length > 0).slice(0, 6)
  if (words.length === 0) return text
  const escaped = words.map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  const parts = text.split(new RegExp(`(${escaped.join('|')})`, 'gi'))
  return parts.map((p, i) => (i % 2 === 1 ? <mark key={i}>{p}</mark> : p))
}

export function ReferencesTab({ onChanged, openUpload, onActionDone }: { onChanged: () => void; openUpload?: boolean; onActionDone?: () => void }) {
  const [tag, setTag] = useState('')
  const [offset, setOffset] = useState(0)
  const [input, setInput] = useState('')
  const [query, setQuery] = useState('')
  const [uploading, setUploading] = useState(false)
  const [open, setOpen] = useState<{ id: string; chunkId?: string } | null>(null)
  const [toast, showToast] = useToast()
  useEffect(() => { if (openUpload) { setUploading(true); onActionDone?.() } }, [openUpload, onActionDone])

  const list = useLoad(() => ctxApi.references({ tag, limit: PAGE, offset }), [tag, offset])
  const search = useLoad(() => (query ? ctxApi.search(query, 20) : Promise.resolve(null)), [query])
  const refresh = () => { void list.reload(); if (query) void search.reload(); onChanged() }
  const items = list.data?.items ?? []
  const total = list.data?.total ?? 0

  return <section className="cx-card">
    <div className="cx-card-head">
      <h2>研学方案参考库</h2>
      {list.data && <span className="cx-sub">共 {total} 份</span>}
      <span className="cx-spacer" />
      <button type="button" className="cx-btn primary" onClick={() => setUploading(true)}><Upload size={14} />上传资料</button>
    </div>
    <form className="cx-toolbar" onSubmit={e => { e.preventDefault(); setQuery(input.trim()) }}>
      <label className="cx-search" style={{ minWidth: 320 }}><Search size={14} /><input value={input} onChange={e => setInput(e.target.value)} placeholder="在全部资料的正文里搜索，例如「航天 初中 安全预案」" aria-label="全文搜索" /></label>
      <button type="submit" className="cx-btn" disabled={!input.trim()}>搜索</button>
      {query && <button type="button" className="cx-btn ghost" onClick={() => { setInput(''); setQuery('') }}><X size={14} />清除搜索</button>}
      {tag && <button type="button" className="cx-chip" aria-pressed="true" onClick={() => { setTag(''); setOffset(0) }}>标签：{tag}<X size={12} /></button>}
    </form>

    {query && <div className="cx-card-body">
      <div className="cx-section">
        <div className="cx-section-head"><h3>搜索结果</h3><span className="cx-sub">「{query}」</span></div>
        {search.error ? <ErrorBox error={search.error} onRetry={search.reload} />
          : search.loading ? <Skeleton rows={3} />
          : !search.data?.hits.length ? <div className="cx-note">没有搜到相关内容。只有「已建索引」的资料能被搜索；PPT、表格、图片暂不支持搜索正文。</div>
          : <div className="cx-hits">{search.data.hits.map((h: SearchHit) => <button key={`${h.documentId}-${h.chunkId}`} type="button" className="cx-hit" onClick={() => setOpen({ id: h.documentId, chunkId: h.chunkId })}>
            <b>《{h.title}》{h.version ? <span className="cx-sub">（{h.version}）</span> : null}</b>
            <span className="cx-sub">出处：{h.title} · {h.locator}</span>
            <p>{highlight(h.snippet, query)}</p>
          </button>)}</div>}
      </div>
    </div>}

    {list.error ? <div className="cx-card-body"><ErrorBox error={list.error} onRetry={list.reload} /></div>
      : list.loading && !list.data ? <Skeleton />
      : items.length === 0 ? (tag
        ? <Empty icon={<Search size={24} />} title={`没有标签为「${tag}」的资料`}><button type="button" className="cx-btn" onClick={() => setTag('')}>查看全部</button></Empty>
        : <Empty icon={<BookOpenText size={24} />} title="还没有上传参考资料" text="把往期研学方案、课程设计、手册、预算表、投标文件上传进来。Word、PDF、Markdown、纯文本可以全文搜索，研学 Agent 写方案时会引用并注明出处。">
          <button type="button" className="cx-btn primary" onClick={() => setUploading(true)}><Upload size={14} />上传第一份资料</button>
        </Empty>)
      : <>
        <div className="cx-table-wrap">
          <table className="cx-table clickable">
            <thead><tr><th>资料</th><th>类型</th><th>标签</th><th>能否搜索</th><th>分类核对</th><th>上传时间</th></tr></thead>
            <tbody>{items.map(d => <tr key={d.documentId} tabIndex={0} onClick={() => setOpen({ id: d.documentId })} onKeyDown={e => { if (e.key === 'Enter') setOpen({ id: d.documentId }) }}>
              <td><div className="cx-name">{d.title}</div><div className="cx-sub">{d.fileName} · {fileSize(d.fileSize)}</div></td>
              <td>{d.docType ? DOC_TYPE[d.docType] : <span className="cx-muted">未分类</span>}</td>
              <td><div className="cx-tags">{d.tags.length ? d.tags.slice(0, 4).map(t => <button key={t} type="button" className="cx-chip" onClick={e => { e.stopPropagation(); setTag(t); setOffset(0) }}>{t}</button>) : <span className="cx-muted">—</span>}{d.tags.length > 4 && <span className="cx-sub">+{d.tags.length - 4}</span>}</div></td>
              <td>{indexTag(d)}{d.indexStatus === 'failed' && d.indexError && <div className="cx-sub">{d.indexError}</div>}</td>
              <td>{d.confirmed ? <Tag tone="green">已确认</Tag> : <Tag tone="orange">待确认</Tag>}</td>
              <td className="cx-sub">{fmtDate(d.createdAt)}</td>
            </tr>)}</tbody>
          </table>
        </div>
        {total > PAGE && <div className="cx-pager">
          <button type="button" className="cx-btn small" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>上一页</button>
          <span>第 {Math.floor(offset / PAGE) + 1} / {Math.ceil(total / PAGE)} 页</span>
          <button type="button" className="cx-btn small" disabled={offset + PAGE >= total} onClick={() => setOffset(offset + PAGE)}>下一页</button>
        </div>}
      </>}

    {uploading && <UploadReference onClose={() => setUploading(false)} onUploaded={d => {
      setUploading(false); refresh(); setOpen({ id: d.documentId })
      showToast(d.indexStatus === 'indexed' ? '上传成功，已建好索引' : d.indexStatus === 'unsupported' ? '已保存，暂不支持搜索这种格式' : '已保存，但正文解析失败')
    }} />}
    {open && <ReferenceDrawer documentId={open.id} focusChunk={open.chunkId} onClose={() => setOpen(null)} onChanged={refresh} onDeleted={() => { setOpen(null); refresh(); showToast('资料已删除') }} />}
    {toast}
  </section>
}

function UploadReference({ onClose, onUploaded }: { onClose: () => void; onUploaded: (d: ReferenceDocument) => void }) {
  const [file, setFile] = useState<File | null>(null)
  const [title, setTitle] = useState('')
  const [tags, setTags] = useState('')
  const [docType, setDocType] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const [localErr, setLocalErr] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const pick = (f: File | undefined) => {
    setLocalErr('')
    if (!f) return
    if (f.size > MAX_BYTES) { setLocalErr('文件不能超过 20 MB'); return }
    setFile(f)
    if (!title) setTitle(f.name.replace(/\.[^.]+$/, ''))
  }
  const save = async () => {
    setError(null); setLocalErr('')
    if (!file) return setLocalErr('请先选择文件')
    setBusy(true)
    try {
      const res = await ctxApi.uploadReference(file, { title: title.trim() || undefined, tags: parseTags(tags).join(','), docType: docType || undefined })
      onUploaded(res.document)
    } catch (e) { setError(e) } finally { setBusy(false) }
  }
  const searchable = file ? /\.(docx|pdf|md|txt)$/i.test(file.name) : true
  return <Modal title="上传参考资料" onClose={onClose} foot={<>
    <button type="button" className="cx-btn" onClick={onClose}>取消</button>
    <button type="button" className="cx-btn primary" disabled={busy || !file} onClick={save}>{busy ? '正在上传并建立索引…' : '上传'}</button>
  </>}>
    <div className="cx-form">
      <div className="cx-drop">
        <FileText size={26} />
        {file ? <div><b>{file.name}</b> · {fileSize(file.size)}</div> : <div>Word（.docx）、PDF、Markdown、纯文本可以全文搜索；PPT、表格、图片只保存不搜索。不超过 20 MB。</div>}
        <button type="button" className="cx-btn" onClick={() => input.current?.click()}>{file ? '换一个文件' : '选择文件'}</button>
        <input ref={input} type="file" accept={ACCEPT} hidden onChange={e => pick(e.target.files?.[0])} />
      </div>
      {!searchable && <div className="cx-alert warn">这种格式会保存原文，但暂时不支持搜索正文。</div>}
      <div className="cx-grid">
        <Field label="标题" full><input className="cx-input" value={title} onChange={e => setTitle(e.target.value)} maxLength={120} placeholder="例如：2025 春季航天主题研学方案" /></Field>
        <Field label="资料类型"><select value={docType} onChange={e => setDocType(e.target.value)}><option value="">暂不分类</option>{Object.entries(DOC_TYPE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
        <Field label="标签" hint="用逗号或空格分隔，最多 20 个"><input className="cx-input" value={tags} onChange={e => setTags(e.target.value)} placeholder="航天, 初中, 北京" /></Field>
      </div>
      {localErr && <div className="cx-alert" role="alert">{localErr}</div>}
      <ErrorBox error={error} />
    </div>
  </Modal>
}

function ReferenceDrawer({ documentId, focusChunk, onClose, onChanged, onDeleted }: { documentId: string; focusChunk?: string; onClose: () => void; onChanged: () => void; onDeleted: () => void }) {
  const detail = useLoad(() => ctxApi.reference(documentId), [documentId])
  const [editing, setEditing] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const [toast, showToast] = useToast()
  const d = detail.data?.document
  const chunks = detail.data?.chunks ?? []
  useEffect(() => {
    if (!focusChunk || !chunks.length) return
    const el = document.getElementById(`cx-chunk-${focusChunk}`)
    el?.scrollIntoView({ block: 'center' })
  }, [focusChunk, chunks.length])
  const confirm = async () => {
    if (!d) return
    setBusy(true); setError(null)
    try { await ctxApi.patchReference(d.documentId, { expectedRevision: d.revision, confirmed: true }); await detail.reload(); onChanged(); showToast('分类已确认') } catch (e) { setError(e) } finally { setBusy(false) }
  }
  const meta = d?.meta ?? {}
  return <Drawer title={d?.title ?? '参考资料'} sub={d ? `${d.fileName} · ${fileSize(d.fileSize)} · 上传于 ${fmtDateTime(d.createdAt)}` : undefined} onClose={onClose}
    foot={d && <>
      <button type="button" className="cx-btn danger" onClick={() => setDeleting(true)}><Trash2 size={14} />删除</button>
      <a className="cx-btn" href={ctxApi.referenceFileUrl(d.documentId)} download={d.fileName}><Download size={14} />下载原文</a>
      <span className="cx-spacer" />
      <button type="button" className="cx-btn" onClick={() => setEditing(true)}><Pencil size={14} />编辑分类与标签</button>
      {!d.confirmed && <button type="button" className="cx-btn primary" disabled={busy} onClick={confirm}><CheckCircle2 size={14} />确认分类</button>}
    </>}>
    {detail.error ? <ErrorBox error={detail.error} onRetry={detail.reload} />
      : !d ? <Skeleton rows={8} />
      : <>
        <dl className="cx-kv">
          <dt>资料类型</dt><dd>{d.docType ? DOC_TYPE[d.docType] : '未分类'}</dd>
          <dt>标签</dt><dd>{d.tags.length ? <div className="cx-tags">{d.tags.map(t => <Tag key={t} tone="blue">{t}</Tag>)}</div> : '—'}</dd>
          <dt>分类核对</dt><dd>{d.confirmed ? <Tag tone="green">已确认</Tag> : <Tag tone="orange">待确认（核对类型和标签后点「确认分类」）</Tag>}</dd>
          <dt>能否搜索</dt><dd>{indexTag(d)} {d.indexStatus !== 'indexed' && <span className="cx-sub">{INDEX_STATUS[d.indexStatus]}{d.indexError ? `：${d.indexError}` : ''}</span>}</dd>
          {(meta.stage || meta.region || meta.days || meta.scale || meta.courseType || meta.version) && <><dt>项目信息</dt><dd>{[meta.stage && `学段 ${meta.stage}`, meta.region && `地区 ${meta.region}`, meta.days && `${meta.days} 天`, meta.scale && `${meta.scale} 人`, meta.courseType && `课程类型 ${meta.courseType}`, meta.version && `版本 ${meta.version}`].filter(Boolean).join(' · ')}</dd></>}
        </dl>
        <ErrorBox error={error} onRefresh={() => void detail.reload()} />
        <div className="cx-section">
          <div className="cx-section-head"><h3>正文分段</h3><span className="cx-sub">{chunks.length} 段，研学 Agent 引用时会注明「文档名 + 位置」</span></div>
          {d.indexStatus !== 'indexed' ? <div className="cx-note">{d.indexStatus === 'unsupported' ? '这种格式已保存原文，暂不支持读取正文。可以下载原文查看。' : `正文解析失败${d.indexError ? `：${d.indexError}` : ''}。可以下载原文检查，或另存为 Word / PDF 后重新上传。`}</div>
            : chunks.length === 0 ? <div className="cx-note">没有读到正文。</div>
            : chunks.map(c => <div key={c.chunkId} id={`cx-chunk-${c.chunkId}`} className={`cx-chunk${c.chunkId === focusChunk ? ' hit' : ''}`}><small>{c.locator}</small><p>{c.text}</p></div>)}
        </div>
      </>}
    {editing && d && <EditReference doc={d} onClose={() => setEditing(false)} onRefresh={() => void detail.reload()} onSaved={() => { setEditing(false); void detail.reload(); onChanged(); showToast('已保存') }} />}
    {deleting && d && <Confirm title="删除这份资料？" danger okText="删除" onClose={() => setDeleting(false)} onRefresh={() => void detail.reload()}
      text={<>将同时删除「{d.title}」的原文文件和搜索索引，无法恢复。</>}
      onOk={async () => { await ctxApi.deleteReference(d.documentId, d.revision); onDeleted() }} />}
    {toast}
  </Drawer>
}

function EditReference({ doc, onClose, onSaved, onRefresh }: { doc: ReferenceDocument; onClose: () => void; onSaved: () => void; onRefresh: () => void }) {
  const [title, setTitle] = useState(doc.title)
  const [docType, setDocType] = useState(doc.docType ?? '')
  const [tags, setTags] = useState(doc.tags.join('，'))
  const [meta, setMeta] = useState({ stage: doc.meta?.stage ?? '', region: doc.meta?.region ?? '', days: doc.meta?.days ? String(doc.meta.days) : '', scale: doc.meta?.scale ? String(doc.meta.scale) : '', courseType: doc.meta?.courseType ?? '', version: doc.meta?.version ?? '' })
  const [confirmed, setConfirmed] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const [localErr, setLocalErr] = useState('')
  const save = async () => {
    setError(null); setLocalErr('')
    if (!title.trim()) return setLocalErr('请填写标题')
    const days = meta.days.trim() ? Number(meta.days) : undefined
    const scale = meta.scale.trim() ? Number(meta.scale) : undefined
    if (days !== undefined && (!Number.isInteger(days) || days <= 0)) return setLocalErr('天数需要是正整数')
    if (scale !== undefined && (!Number.isInteger(scale) || scale <= 0)) return setLocalErr('人数需要是正整数')
    const m: Record<string, unknown> = {}
    for (const k of ['stage', 'region', 'courseType', 'version'] as const) if (meta[k].trim()) m[k] = meta[k].trim()
    if (days) m.days = days
    if (scale) m.scale = scale
    setBusy(true)
    try {
      await ctxApi.patchReference(doc.documentId, { expectedRevision: doc.revision, title: title.trim(), docType: docType || null, tags: parseTags(tags), meta: m, confirmed })
      onSaved()
    } catch (e) { setError(e) } finally { setBusy(false) }
  }
  const sm = (k: keyof typeof meta) => (e: { target: { value: string } }) => setMeta(p => ({ ...p, [k]: e.target.value }))
  return <Modal title="编辑分类与标签" onClose={onClose} foot={<>
    <label className="cx-check" style={{ marginRight: 'auto' }}><input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} />保存时标记为「分类已确认」</label>
    <button type="button" className="cx-btn" onClick={onClose}>取消</button>
    <button type="button" className="cx-btn primary" disabled={busy} onClick={save}>{busy ? '保存中…' : '保存'}</button>
  </>}>
    <div className="cx-form">
      <div className="cx-grid">
        <Field label="标题" required full><input className="cx-input" value={title} onChange={e => setTitle(e.target.value)} maxLength={120} /></Field>
        <Field label="资料类型"><select value={docType} onChange={e => setDocType(e.target.value)}><option value="">暂不分类</option>{Object.entries(DOC_TYPE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
        <Field label="标签" hint="用逗号或空格分隔，最多 20 个，每个不超过 20 字"><input className="cx-input" value={tags} onChange={e => setTags(e.target.value)} /></Field>
      </div>
      <fieldset className="cx-fieldset"><legend>项目信息（选填，方便以后查找）</legend>
        <div className="cx-grid three">
          <Field label="学段"><input className="cx-input" value={meta.stage} onChange={sm('stage')} placeholder="例如：初中" /></Field>
          <Field label="地区"><input className="cx-input" value={meta.region} onChange={sm('region')} /></Field>
          <Field label="课程类型"><input className="cx-input" value={meta.courseType} onChange={sm('courseType')} placeholder="例如：科技探究" /></Field>
          <Field label="天数"><input className="cx-input" value={meta.days} onChange={sm('days')} inputMode="numeric" /></Field>
          <Field label="人数"><input className="cx-input" value={meta.scale} onChange={sm('scale')} inputMode="numeric" /></Field>
          <Field label="版本"><input className="cx-input" value={meta.version} onChange={sm('version')} placeholder="例如：终稿" /></Field>
        </div>
      </fieldset>
      {localErr && <div className="cx-alert" role="alert">{localErr}</div>}
      <ErrorBox error={error} onRefresh={() => { onRefresh(); onClose() }} />
    </div>
  </Modal>
}
