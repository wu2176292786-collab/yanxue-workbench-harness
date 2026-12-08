/**
 * 供应商资源库：列表（搜索、分类、状态、过期/缺价徽标）、新建/编辑供应商、详情抽屉、表格导入与导入历史。
 */
import { useEffect, useMemo, useState } from 'react'
import { Download, FileSpreadsheet, History, Plus, Search, Truck, Upload } from 'lucide-react'
import { ctxApi, type Supplier, type SupplierSummary } from './api.ts'
import type { AskAgent } from './ask.ts'
import { BUILTIN_CATEGORIES, QUAL_VERIFIED, SUPPLIER_STATUS, categoryLabel, fmtDate, takePendingImport } from './format.ts'
import { Empty, ErrorBox, Field, Modal, Skeleton, Tag, orNull, useLoad, useToast } from './parts.tsx'
import { SupplierDrawer } from './SupplierDrawer.tsx'
import { ImportHistory, ImportWizard } from './ImportWizard.tsx'

const PAGE = 50

export function SuppliersTab({ onChanged, openImport, onActionDone, askAgent }: { onChanged: () => void; openImport?: boolean; onActionDone?: () => void; askAgent?: AskAgent }) {
  const [input, setInput] = useState('')
  const [q, setQ] = useState('')
  const [category, setCategory] = useState('')
  const [status, setStatus] = useState('')
  const [offset, setOffset] = useState(0)
  const [openId, setOpenId] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const [importing, setImporting] = useState<string | 'new' | null>(null)
  const [history, setHistory] = useState(false)
  const [toast, showToast] = useToast()
  // 项目空间入口卡片「导入供应商」：直接打开导入流程。
  useEffect(() => { if (openImport) { setImporting('new'); onActionDone?.() } }, [openImport, onActionDone])
  // 交给 Agent 分析之后回到企业空间：直接打开那次导入，看 Agent 填回来的建议。
  useEffect(() => {
    const resume = () => { if (importing) return; const pending = takePendingImport(window.sessionStorage); if (pending) setImporting(pending) }
    resume()
    window.addEventListener('focus', resume)
    document.addEventListener('visibilitychange', resume)
    return () => { window.removeEventListener('focus', resume); document.removeEventListener('visibilitychange', resume) }
  }, [importing])

  useEffect(() => { const t = setTimeout(() => { setQ(input.trim()); setOffset(0) }, 300); return () => clearTimeout(t) }, [input])
  const categories = useLoad(() => ctxApi.categories(), [])
  const list = useLoad(() => ctxApi.suppliers({ q, category, status, limit: PAGE, offset }), [q, category, status, offset])
  const refreshAll = () => { void list.reload(); void categories.reload(); onChanged() }

  const categoryOptions = useMemo(() => {
    const builtin = categories.data?.builtin?.length ? categories.data.builtin : BUILTIN_CATEGORIES
    const custom = (categories.data?.custom ?? []).map(name => ({ key: `custom:${name}`, label: name }))
    return [...builtin, ...custom]
  }, [categories.data])

  const filtered = q || category || status
  const items = list.data?.items ?? []
  const total = list.data?.total ?? 0

  return <section className="cx-card">
    <div className="cx-card-head">
      <h2>供应商资源库</h2>
      {list.data && <span className="cx-sub">共 {total} 家</span>}
      <span className="cx-spacer" />
      <a className="cx-btn" href={ctxApi.templateUrl} download="供应商导入模板.xlsx"><Download size={14} />下载导入模板</a>
      <button type="button" className="cx-btn" onClick={() => setHistory(true)}><History size={14} />导入记录</button>
      <button type="button" className="cx-btn" onClick={() => setImporting('new')}><Upload size={14} />导入表格</button>
      <button type="button" className="cx-btn primary" onClick={() => setCreating(true)}><Plus size={14} />新建供应商</button>
    </div>
    <div className="cx-toolbar">
      <label className="cx-search"><Search size={14} /><input value={input} onChange={e => setInput(e.target.value)} placeholder="搜索供应商名称、地区" aria-label="搜索供应商" /></label>
      <select className="cx-select" value={category} onChange={e => { setCategory(e.target.value); setOffset(0) }} aria-label="按类别筛选">
        <option value="">全部类别</option>
        {categoryOptions.map(c => <option key={c.key} value={c.key}>{c.label}</option>)}
      </select>
      <select className="cx-select" value={status} onChange={e => { setStatus(e.target.value); setOffset(0) }} aria-label="按合作状态筛选">
        <option value="">全部状态</option>
        {Object.entries(SUPPLIER_STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
      </select>
    </div>

    {list.error ? <div className="cx-card-body"><ErrorBox error={list.error} onRetry={list.reload} /></div>
      : list.loading && !list.data ? <Skeleton />
      : items.length === 0 ? (filtered
        ? <Empty icon={<Search size={24} />} title="没有符合条件的供应商" text="换个关键词或清空筛选再试试。"><button type="button" className="cx-btn" onClick={() => { setInput(''); setCategory(''); setStatus('') }}>清空筛选</button></Empty>
        : <Empty icon={<Truck size={24} />} title="还没有登记供应商" text="把合作的基地、车队、酒店、餐厅、导师、保险等登记进来，研学 Agent 做计调和预算时会优先用这里的资料和报价。">
          <a className="cx-btn primary" href={ctxApi.templateUrl} download="供应商导入模板.xlsx"><Download size={14} />下载模板开始导入</a>
          <button type="button" className="cx-btn" onClick={() => setImporting('new')}><Upload size={14} />上传已有表格</button>
          <button type="button" className="cx-btn" onClick={() => setCreating(true)}><Plus size={14} />手动新建一家</button>
        </Empty>)
      : <>
        <div className="cx-table-wrap">
          <table className="cx-table clickable">
            <thead><tr><th>供应商</th><th>类别</th><th>所在地</th><th>合作状态</th><th>服务与报价</th><th>价格提醒</th><th>资质</th><th>更新</th></tr></thead>
            <tbody>{items.map(s => <SupplierRow key={s.supplierId} s={s} onOpen={() => setOpenId(s.supplierId)} />)}</tbody>
          </table>
        </div>
        {total > PAGE && <div className="cx-pager">
          <button type="button" className="cx-btn small" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>上一页</button>
          <span>第 {Math.floor(offset / PAGE) + 1} / {Math.ceil(total / PAGE)} 页</span>
          <button type="button" className="cx-btn small" disabled={offset + PAGE >= total} onClick={() => setOffset(offset + PAGE)}>下一页</button>
        </div>}
      </>}

    {openId && <SupplierDrawer supplierId={openId} categories={categoryOptions} onClose={() => setOpenId(null)} onChanged={refreshAll} onDeleted={() => { setOpenId(null); refreshAll(); showToast('供应商已删除') }} />}
    {creating && <SupplierForm categories={categoryOptions} onClose={() => setCreating(false)} onSaved={s => { setCreating(false); refreshAll(); setOpenId(s.supplierId); showToast('供应商已新建，可以继续添加服务和报价') }} />}
    {importing && <ImportWizard batchId={importing === 'new' ? null : importing} onClose={() => setImporting(null)} onCommitted={refreshAll} askAgent={askAgent} />}
    {history && <ImportHistory onClose={() => setHistory(false)} onOpen={batchId => { setHistory(false); setImporting(batchId) }} onNew={() => { setHistory(false); setImporting('new') }} />}
    {toast}
  </section>
}

function SupplierRow({ s, onOpen }: { s: SupplierSummary; onOpen: () => void }) {
  const qual = s.qualifications ?? []
  const verified = qual.filter(x => x.verified === 'verified').length
  const expired = qual.filter(x => x.verified === 'expired').length
  return <tr onClick={onOpen} tabIndex={0} onKeyDown={e => { if (e.key === 'Enter') onOpen() }}>
    <td><div className="cx-name">{s.name}</div>{s.contact?.person && <div className="cx-sub">联系人 {s.contact.person}</div>}</td>
    <td>{categoryLabel(s.category)}</td>
    <td>{s.region ?? <span className="cx-muted">未填</span>}</td>
    <td><Tag tone={s.status === 'active' ? 'green' : s.status === 'paused' ? 'orange' : 'gray'}>{SUPPLIER_STATUS[s.status] ?? s.status}</Tag></td>
    <td>{s.serviceCount} 项服务 · {s.quoteCount} 条报价</td>
    <td><div className="cx-tags">
      {s.expiredQuoteCount > 0 && <Tag tone="red">{s.expiredQuoteCount} 条已过期</Tag>}
      {s.missingPriceCount > 0 && <Tag tone="orange">{s.missingPriceCount} 条缺价</Tag>}
      {!s.expiredQuoteCount && !s.missingPriceCount && <span className="cx-muted">—</span>}
    </div></td>
    <td>{qual.length === 0 ? <span className="cx-muted">未登记</span> : <div className="cx-tags">
      {verified > 0 && <Tag tone="green">{verified} 项已核验</Tag>}
      {expired > 0 && <Tag tone="red">{expired} 项已过期</Tag>}
      {qual.length - verified - expired > 0 && <Tag>{qual.length - verified - expired} 项未核验</Tag>}
    </div>}</td>
    <td className="cx-sub">{fmtDate(s.updatedAt)}</td>
  </tr>
}

type Opt = { key: string; label: string }

/** 新建 / 编辑供应商。编辑时带上版本号，别人先改过会提示刷新。 */
export function SupplierForm({ supplier, categories, onClose, onSaved, onRefresh }: {
  supplier?: Supplier; categories: Opt[]; onClose: () => void; onSaved: (s: Supplier) => void; onRefresh?: () => void
}) {
  const s = supplier
  const knownCategory = !s || categories.some(c => c.key === s.category)
  const [f, setF] = useState({
    name: s?.name ?? '', category: s ? (knownCategory ? s.category : '__custom') : 'base', customCategory: s && !knownCategory ? s.category.replace(/^custom:/, '') : '',
    region: s?.region ?? '', status: s?.status ?? 'active',
    person: s?.contact?.person ?? '', phone: s?.contact?.phone ?? '', address: s?.contact?.address ?? '',
    serviceRegions: s?.serviceRegions ?? '', payment: s?.commercial?.payment ?? '', prepay: s?.commercial?.prepay ?? '', cancellation: s?.commercial?.cancellation ?? '',
    discounts: s?.discounts ?? '', history: s?.history ?? '', note: s?.note ?? '',
  })
  const [quals, setQuals] = useState(s?.qualifications?.map(q => ({ ...q, validUntil: q.validUntil ?? '' })) ?? [])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const [localErr, setLocalErr] = useState('')
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF(prev => ({ ...prev, [k]: e.target.value }))

  const save = async () => {
    setLocalErr(''); setError(null)
    if (!f.name.trim()) return setLocalErr('请填写供应商名称')
    if (f.name.trim().length > 80) return setLocalErr('供应商名称最多 80 个字')
    const category = f.category === '__custom' ? (f.customCategory.trim() ? `custom:${f.customCategory.trim().slice(0, 20)}` : '') : f.category
    if (!category) return setLocalErr('请选择类别，或填写自定义类别名称')
    const body: Record<string, unknown> = {
      name: f.name.trim(), category, region: orNull(f.region), status: f.status,
      contact: { person: orNull(f.person), phone: orNull(f.phone), address: orNull(f.address) },
      serviceRegions: orNull(f.serviceRegions),
      qualifications: quals.filter(q => q.name.trim()).map(q => ({ name: q.name.trim(), validUntil: q.validUntil || null, verified: q.verified })),
      commercial: { payment: orNull(f.payment), prepay: orNull(f.prepay), cancellation: orNull(f.cancellation) },
      discounts: orNull(f.discounts), history: orNull(f.history), note: orNull(f.note),
    }
    setBusy(true)
    try {
      const res = s ? await ctxApi.patchSupplier(s.supplierId, { expectedRevision: s.revision, ...body }) : await ctxApi.createSupplier(body as Partial<Supplier>)
      onSaved(res.supplier)
    } catch (e) { setError(e) } finally { setBusy(false) }
  }

  return <Modal title={s ? `编辑供应商：${s.name}` : '新建供应商'} onClose={onClose} foot={<>
    <button type="button" className="cx-btn" onClick={onClose}>取消</button>
    <button type="button" className="cx-btn primary" disabled={busy} onClick={save}>{busy ? '保存中…' : '保存'}</button>
  </>}>
    <div className="cx-form">
      <div className="cx-grid">
        <Field label="供应商名称" required full><input className="cx-input" value={f.name} onChange={set('name')} maxLength={80} placeholder="例如：北京航天科普教育基地" /></Field>
        <Field label="类别" required>
          <select value={f.category} onChange={set('category')}>
            {categories.map(c => <option key={c.key} value={c.key}>{c.label}</option>)}
            <option value="__custom">自定义类别…</option>
          </select>
        </Field>
        {f.category === '__custom'
          ? <Field label="自定义类别名称" required hint="最多 20 个字"><input className="cx-input" value={f.customCategory} onChange={set('customCategory')} maxLength={20} /></Field>
          : <Field label="合作状态"><select value={f.status} onChange={set('status')}>{Object.entries(SUPPLIER_STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>}
        {f.category === '__custom' && <Field label="合作状态"><select value={f.status} onChange={set('status')}>{Object.entries(SUPPLIER_STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>}
        <Field label="所在地"><input className="cx-input" value={f.region} onChange={set('region')} placeholder="例如：北京市海淀区" /></Field>
        <Field label="服务区域"><input className="cx-input" value={f.serviceRegions} onChange={set('serviceRegions')} placeholder="例如：京津冀" /></Field>
      </div>
      <fieldset className="cx-fieldset"><legend>联系方式（仅企业成员可见，研学 Agent 看不到电话和地址）</legend>
        <div className="cx-grid three">
          <Field label="联系人"><input className="cx-input" value={f.person} onChange={set('person')} /></Field>
          <Field label="电话"><input className="cx-input" value={f.phone} onChange={set('phone')} inputMode="tel" /></Field>
          <Field label="地址"><input className="cx-input" value={f.address} onChange={set('address')} /></Field>
        </div>
      </fieldset>
      <fieldset className="cx-fieldset"><legend>资质</legend>
        {quals.length === 0 && <div className="cx-note">还没有登记资质。</div>}
        {quals.map((q, i) => <div key={i} className="cx-listrow">
          <input className="cx-input" value={q.name} placeholder="资质名称，例如：营业执照" aria-label="资质名称" onChange={e => setQuals(qs => qs.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} />
          <input className="cx-input" type="date" value={q.validUntil} aria-label="资质有效期" onChange={e => setQuals(qs => qs.map((x, j) => (j === i ? { ...x, validUntil: e.target.value } : x)))} />
          <select className="cx-input" value={q.verified} aria-label="核验状态" onChange={e => setQuals(qs => qs.map((x, j) => (j === i ? { ...x, verified: e.target.value as typeof q.verified } : x)))}>
            {Object.entries(QUAL_VERIFIED).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
          <button type="button" className="cx-link danger" onClick={() => setQuals(qs => qs.filter((_, j) => j !== i))}>删除</button>
        </div>)}
        <div><button type="button" className="cx-btn small" onClick={() => setQuals(qs => [...qs, { name: '', validUntil: '', verified: 'unverified' }])}><Plus size={13} />添加资质</button></div>
      </fieldset>
      <div className="cx-grid three">
        <Field label="付款方式"><input className="cx-input" value={f.payment} onChange={set('payment')} placeholder="例如：对公转账" /></Field>
        <Field label="预付要求"><input className="cx-input" value={f.prepay} onChange={set('prepay')} placeholder="例如：预付 30%" /></Field>
        <Field label="取消政策"><input className="cx-input" value={f.cancellation} onChange={set('cancellation')} placeholder="例如：提前 7 天免费取消" /></Field>
      </div>
      <Field label="优惠政策" hint="教师免票、免餐、团体优惠、最低消费等"><textarea className="cx-textarea" value={f.discounts} onChange={set('discounts')} /></Field>
      <Field label="合作记录与服务评价"><textarea className="cx-textarea" value={f.history} onChange={set('history')} /></Field>
      <Field label="备注"><textarea className="cx-textarea" value={f.note} onChange={set('note')} /></Field>
      {localErr && <div className="cx-alert" role="alert">{localErr}</div>}
      <ErrorBox error={error} onRefresh={onRefresh ? () => { onRefresh(); onClose() } : undefined} />
    </div>
  </Modal>
}
