/**
 * 供应商详情抽屉：基本信息、资质核验、服务商品增删改、每项服务的报价线（学生/教师/团队 × 淡旺季）、
 * 追加报价新版本、历史版本、确认报价、报价变更对项目的影响。
 */
import { useState } from 'react'
import { AlertTriangle, CheckCircle2, History, Pencil, Plus, Trash2 } from 'lucide-react'
import { ctxApi, type QuoteInput, type ServiceWithQuotes, type Supplier, type SupplierQuote, type SupplierService } from './api.ts'
import {
  AGE_GROUP, AUDIENCE, BILLING_UNIT, DISCLAIMER, PRICE_SOURCE, PRICE_STATE, QUAL_VERIFIED, QUOTE_STATUS, SEASON, SUPPLIER_STATUS,
  categoryLabel, fmtDate, fmtDateTime, minorToInput, priceText, priceTone, quantityText, signedYuan, validYuan, yuan2,
} from './format.ts'
import { Confirm, Drawer, Empty, ErrorBox, Field, Modal, Skeleton, Tag, orNull, useLoad, useToast } from './parts.tsx'
import { SupplierForm } from './SuppliersTab.tsx'

type Opt = { key: string; label: string }

export function SupplierDrawer({ supplierId, categories, onClose, onChanged, onDeleted }: {
  supplierId: string; categories: Opt[]; onClose: () => void; onChanged: () => void; onDeleted: () => void
}) {
  const detail = useLoad(() => ctxApi.supplier(supplierId), [supplierId])
  const [editing, setEditing] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [serviceForm, setServiceForm] = useState<SupplierService | 'new' | null>(null)
  const [toast, showToast] = useToast()
  const changed = (msg?: string) => { void detail.reload(); onChanged(); if (msg) showToast(msg) }

  const s = detail.data?.supplier
  const services = detail.data?.services ?? []
  return <Drawer
    title={s?.name ?? '供应商详情'}
    sub={s ? `${categoryLabel(s.category)}${s.region ? ` · ${s.region}` : ''} · ${SUPPLIER_STATUS[s.status] ?? s.status}${s.source?.kind === 'import' ? ' · 表格导入' : ''}` : undefined}
    onClose={onClose}
    foot={s && <>
      <button type="button" className="cx-btn danger" onClick={() => setDeleting(true)}><Trash2 size={14} />删除供应商</button>
      <span className="cx-spacer" />
      <button type="button" className="cx-btn primary" onClick={() => setEditing(true)}><Pencil size={14} />编辑信息</button>
    </>}
  >
    {detail.error ? <ErrorBox error={detail.error} onRetry={detail.reload} />
      : !s ? <Skeleton rows={8} />
      : <>
        <dl className="cx-kv">
          <dt>联系人</dt><dd>{s.contact?.person ?? '—'}</dd>
          <dt>电话</dt><dd>{s.contact?.phone ?? '—'}</dd>
          <dt>地址</dt><dd>{s.contact?.address ?? '—'}</dd>
          <dt>服务区域</dt><dd>{s.serviceRegions ?? '—'}</dd>
          <dt>用途</dt><dd>{s.purpose ?? '—'}</dd>
          <dt>税号/信用代码</dt><dd>{s.registry?.taxId ?? '—'}</dd>
          <dt>开户银行</dt><dd>{s.registry?.bankName ?? '—'}</dd>
          <dt>银行账号</dt><dd>{s.registry?.bankAccount ?? '—'}</dd>
          <dt>法定代表人</dt><dd>{s.registry?.legalPerson ?? '—'}</dd>
          <dt>其他编号</dt><dd>{s.registry?.otherCode ?? '—'}</dd>
          <dt>资质</dt><dd>{s.qualifications?.length ? <div className="cx-tags">{s.qualifications.map((q, i) => <Tag key={i} tone={q.verified === 'verified' ? 'green' : q.verified === 'expired' ? 'red' : 'gray'}>
            {q.name} · {QUAL_VERIFIED[q.verified] ?? q.verified}{q.validUntil ? ` · 至 ${q.validUntil}` : ''}</Tag>)}</div> : '未登记'}</dd>
          <dt>付款方式</dt><dd>{s.commercial?.payment ?? '—'}</dd>
          <dt>预付要求</dt><dd>{s.commercial?.prepay ?? '—'}</dd>
          <dt>取消政策</dt><dd>{s.commercial?.cancellation ?? '—'}</dd>
          <dt>优惠政策</dt><dd>{s.discounts ?? '—'}</dd>
          <dt>合作记录</dt><dd>{s.history ?? '—'}</dd>
          <dt>备注</dt><dd>{s.note ?? '—'}</dd>
          <dt>最近更新</dt><dd>{fmtDateTime(s.updatedAt)}</dd>
        </dl>
        <div className="cx-alert info">{DISCLAIMER}</div>
        <div className="cx-section">
          <div className="cx-section-head"><h3>服务与报价</h3><span className="cx-sub">{services.length} 项服务</span><span className="cx-spacer" />
            <button type="button" className="cx-btn small primary" onClick={() => setServiceForm('new')}><Plus size={13} />添加服务</button></div>
          {services.length === 0
            ? <Empty icon={<Plus size={22} />} title="还没有登记服务" text="例如「火箭模型课」「45 座大巴一日包车」「标准间」。添加服务后再为它登记学生价、教师价、团队价。"><button type="button" className="cx-btn primary" onClick={() => setServiceForm('new')}><Plus size={14} />添加第一项服务</button></Empty>
            : services.map(sv => <ServiceCard key={sv.serviceId} sv={sv} onEdit={() => setServiceForm(sv)} onChanged={changed} onRefresh={detail.reload} />)}
        </div>
      </>}
    {editing && s && <SupplierForm supplier={s} categories={categories} onClose={() => setEditing(false)} onRefresh={detail.reload} onSaved={() => { setEditing(false); changed('已保存') }} />}
    {deleting && s && <Confirm title="删除这家供应商？" danger okText="删除" onClose={() => setDeleting(false)} onRefresh={detail.reload}
      text={<>将同时删除「{s.name}」的 {services.length} 项服务和全部报价，无法恢复。已经加入项目预算的价格不受影响（项目里保存的是当时的价格）。</>}
      onOk={async () => { await ctxApi.deleteSupplier(s.supplierId, s.revision); onDeleted() }} />}
    {serviceForm && <ServiceForm supplierId={supplierId} service={serviceForm === 'new' ? undefined : serviceForm} onClose={() => setServiceForm(null)} onRefresh={detail.reload}
      onSaved={() => { setServiceForm(null); changed('服务已保存') }} />}
    {toast}
  </Drawer>
}

function ServiceCard({ sv, onEdit, onChanged, onRefresh }: { sv: ServiceWithQuotes; onEdit: () => void; onChanged: (msg?: string) => void; onRefresh: () => void }) {
  const [quoteForm, setQuoteForm] = useState<SupplierQuote | 'new' | null>(null)
  const [historyOf, setHistoryOf] = useState<SupplierQuote | null>(null)
  const [impactOf, setImpactOf] = useState<SupplierQuote | null>(null)
  const [confirming, setConfirming] = useState<SupplierQuote | null>(null)
  const [deleting, setDeleting] = useState(false)
  const used = sv.quotes.map(q => `${q.audience}|${q.season}`)
  return <div className="cx-service">
    <div className="cx-service-head">
      <div>
        <b>{sv.name}</b>
        <div className="cx-service-meta">
          <span>{BILLING_UNIT[sv.billingUnit] ?? sv.billingUnit}</span>
          <span>{sv.capacity ? `接待上限 ${sv.capacity} 人` : '接待上限未登记'}{sv.capacityNote ? `（${sv.capacityNote}）` : ''}</span>
          {sv.durationMinutes ? <span>约 {sv.durationMinutes} 分钟</span> : null}
          <span>{sv.ageGroups?.length ? sv.ageGroups.map(a => AGE_GROUP[a] ?? a).join('、') : '学段未登记'}</span>
        </div>
        {sv.note && <div className="cx-sub">{sv.note}</div>}
      </div>
      <span className="cx-spacer" />
      <button type="button" className="cx-link" onClick={onEdit}><Pencil size={13} />编辑</button>
      <button type="button" className="cx-link danger" onClick={() => setDeleting(true)}><Trash2 size={13} />删除</button>
    </div>
    {sv.quotes.length === 0
      ? <div className="cx-alert warn"><AlertTriangle size={15} /><div className="cx-alert-body">还没有报价。没有报价的服务加入项目后，预算里是「未核算」。</div></div>
      : <div className="cx-table-wrap" style={{ padding: 0 }}>
        <table className="cx-table compact">
          <thead><tr><th>价格类型</th><th>价格</th><th>来源</th><th>有效期</th><th>状态</th><th>操作</th></tr></thead>
          <tbody>{sv.quotes.map(q => <tr key={q.quoteId}>
            <td>{AUDIENCE[q.audience] ?? q.audience} · {SEASON[q.season] ?? q.season}</td>
            <td><span className="cx-money">{priceText(q.current)}</span>{q.current.priceState !== 'priced' && <div><Tag tone={priceTone(q.current.priceState)}>{PRICE_STATE[q.current.priceState]}</Tag></div>}</td>
            <td>{PRICE_SOURCE[q.current.priceSource] ?? q.current.priceSource}{q.current.inquiredAt && <div className="cx-sub">询价 {q.current.inquiredAt}</div>}</td>
            <td>{q.current.validFrom || q.current.validUntil ? `${q.current.validFrom ?? '不限'} 至 ${q.current.validUntil ?? '不限'}` : <span className="cx-muted">未登记</span>}
              {q.expired && <div><Tag tone="red">已过期</Tag></div>}</td>
            <td><Tag tone={q.current.status === 'confirmed' ? 'green' : 'gray'}>{QUOTE_STATUS[q.current.status]}</Tag><div className="cx-sub">第 {q.current.revision} 版</div></td>
            <td><div className="cx-quote-ops">
              <button type="button" className="cx-link" onClick={() => setQuoteForm(q)}>改价（新版本）</button>
              {q.current.status !== 'confirmed' && <button type="button" className="cx-link" onClick={() => setConfirming(q)}>确认</button>}
              <button type="button" className="cx-link" onClick={() => setHistoryOf(q)}><History size={12} />历史{q.revisions.length > 1 ? `（${q.revisions.length}）` : ''}</button>
              <button type="button" className="cx-link" onClick={() => setImpactOf(q)}>影响哪些项目</button>
            </div></td>
          </tr>)}</tbody>
        </table>
      </div>}
    <div><button type="button" className="cx-btn small" onClick={() => setQuoteForm('new')} disabled={used.length >= 12}><Plus size={13} />添加报价</button></div>
    {quoteForm && <QuoteForm serviceId={sv.serviceId} quote={quoteForm === 'new' ? undefined : quoteForm} used={used} onClose={() => setQuoteForm(null)} onRefresh={onRefresh}
      onSaved={() => { setQuoteForm(null); onChanged(quoteForm === 'new' ? '报价已添加' : '已追加新版本，原价格保留在历史里') }} />}
    {historyOf && <QuoteHistory quote={historyOf} onClose={() => setHistoryOf(null)} />}
    {impactOf && <QuoteImpactModal quote={impactOf} onClose={() => setImpactOf(null)} />}
    {confirming && <Confirm title="确认这条报价？" okText="确认报价" onClose={() => setConfirming(null)} onRefresh={onRefresh}
      text={<>把「{sv.name} · {AUDIENCE[confirming.audience]} · {SEASON[confirming.season]}」第 {confirming.current.revision} 版（{priceText(confirming.current)}）标记为企业已确认。确认表示企业内部核对过这条价格，不代表供应商已接单或有档期。</>}
      onOk={async () => { await ctxApi.confirmQuote(confirming.quoteId, confirming.current.revision); onChanged('报价已确认') }} />}
    {deleting && <Confirm title="删除这项服务？" danger okText="删除" onClose={() => setDeleting(false)} onRefresh={onRefresh}
      text={<>将同时删除「{sv.name}」的 {sv.quotes.length} 条报价，无法恢复。已经加入项目预算的价格不受影响。</>}
      onOk={async () => { await ctxApi.deleteService(sv.serviceId, sv.revision); onChanged('服务已删除') }} />}
  </div>
}

function ServiceForm({ supplierId, service, onClose, onSaved, onRefresh }: { supplierId: string; service?: SupplierService; onClose: () => void; onSaved: () => void; onRefresh: () => void }) {
  const [f, setF] = useState({
    name: service?.name ?? '', billingUnit: service?.billingUnit ?? 'per_person', capacity: service?.capacity ? String(service.capacity) : '',
    capacityNote: service?.capacityNote ?? '', duration: service?.durationMinutes ? String(service.durationMinutes) : '', note: service?.note ?? '',
  })
  const [ages, setAges] = useState<string[]>(service?.ageGroups ?? [])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const [localErr, setLocalErr] = useState('')
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF(prev => ({ ...prev, [k]: e.target.value }))
  const save = async () => {
    setLocalErr(''); setError(null)
    if (!f.name.trim()) return setLocalErr('请填写服务名称')
    const capacity = f.capacity.trim() ? Number(f.capacity) : null
    const duration = f.duration.trim() ? Number(f.duration) : null
    if (capacity !== null && (!Number.isInteger(capacity) || capacity <= 0)) return setLocalErr('接待上限需要是正整数（人）')
    if (duration !== null && (!Number.isInteger(duration) || duration <= 0)) return setLocalErr('时长需要是正整数（分钟）')
    const body = { name: f.name.trim(), billingUnit: f.billingUnit, capacity, capacityNote: orNull(f.capacityNote), durationMinutes: duration, ageGroups: ages, note: orNull(f.note) }
    setBusy(true)
    try {
      if (service) await ctxApi.patchService(service.serviceId, { expectedRevision: service.revision, ...body })
      else await ctxApi.createService(supplierId, body as Partial<SupplierService>)
      onSaved()
    } catch (e) { setError(e) } finally { setBusy(false) }
  }
  return <Modal title={service ? `编辑服务：${service.name}` : '添加服务'} onClose={onClose} foot={<>
    <button type="button" className="cx-btn" onClick={onClose}>取消</button>
    <button type="button" className="cx-btn primary" disabled={busy} onClick={save}>{busy ? '保存中…' : '保存'}</button>
  </>}>
    <div className="cx-form">
      <div className="cx-grid">
        <Field label="服务名称" required full><input className="cx-input" value={f.name} onChange={set('name')} placeholder="例如：火箭模型制作课" /></Field>
        <Field label="计价单位" required><select value={f.billingUnit} onChange={set('billingUnit')}>{Object.entries(BILLING_UNIT).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
        <Field label="时长（分钟）"><input className="cx-input" value={f.duration} onChange={set('duration')} inputMode="numeric" /></Field>
        <Field label="接待上限（人）" hint="不填表示没登记，不是不限"><input className="cx-input" value={f.capacity} onChange={set('capacity')} inputMode="numeric" /></Field>
        <Field label="容量说明"><input className="cx-input" value={f.capacityNote} onChange={set('capacityNote')} placeholder="例如：100 人/场，每天 2 场" /></Field>
        <Field label="适用学段" full><div className="cx-checks">{Object.entries(AGE_GROUP).map(([k, v]) => <label key={k} className="cx-check">
          <input type="checkbox" checked={ages.includes(k)} onChange={e => setAges(a => (e.target.checked ? [...a, k] : a.filter(x => x !== k)))} />{v}</label>)}</div></Field>
        <Field label="备注" full><textarea className="cx-textarea" value={f.note} onChange={set('note')} /></Field>
      </div>
      {localErr && <div className="cx-alert" role="alert">{localErr}</div>}
      <ErrorBox error={error} onRefresh={() => { onRefresh(); onClose() }} />
    </div>
  </Modal>
}

const PRICE_CHOICES: { key: 'priced' | 'free' | 'pending_inquiry' | 'missing'; label: string }[] = [
  { key: 'priced', label: '有价格' }, { key: 'free', label: '明确免费' }, { key: 'pending_inquiry', label: '待询价' }, { key: 'missing', label: '暂时没有' },
]

/** 新建报价线，或给已有报价追加一个新版本（旧版本保留）。 */
function QuoteForm({ serviceId, quote, used, onClose, onSaved, onRefresh }: { serviceId: string; quote?: SupplierQuote; used: string[]; onClose: () => void; onSaved: () => void; onRefresh: () => void }) {
  const cur = quote?.current
  const firstFree = (['student', 'teacher', 'group', 'any'] as const).flatMap(a => (['any', 'peak', 'off'] as const).map(s => [a, s] as const)).find(([a, s]) => !used.includes(`${a}|${s}`)) ?? ['student', 'any']
  const [f, setF] = useState({
    audience: quote?.audience ?? firstFree[0], season: quote?.season ?? firstFree[1],
    priceState: (cur && cur.priceState !== 'zero_unverified' ? cur.priceState : 'priced') as typeof PRICE_CHOICES[number]['key'],
    amount: cur?.priceState === 'priced' ? minorToInput(cur.amountMinor) : '',
    priceSource: cur?.priceSource ?? 'quote', inquiredAt: cur?.inquiredAt ?? '', validFrom: cur?.validFrom ?? '', validUntil: cur?.validUntil ?? '', note: '',
  })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const [localErr, setLocalErr] = useState('')
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF(prev => ({ ...prev, [k]: e.target.value }))
  const taken = !quote && used.includes(`${f.audience}|${f.season}`)
  const save = async () => {
    setLocalErr(''); setError(null)
    if (taken) return setLocalErr('这种价格类型已经有报价了，请在列表里用「改价」追加新版本')
    if (f.priceState === 'priced') {
      if (!validYuan(f.amount)) return setLocalErr('请填写金额（元），最多两位小数，例如 120 或 88.50')
      if (Number(f.amount.replace(/[,，]/g, '')) <= 0) return setLocalErr('金额为 0 时请选择「明确免费」')
    }
    if (f.validFrom && f.validUntil && f.validFrom > f.validUntil) return setLocalErr('有效期开始日期不能晚于结束日期')
    const body: QuoteInput = {
      priceState: f.priceState, ...(f.priceState === 'priced' ? { amount: f.amount.trim().replace(/[,，]/g, '') } : {}),
      priceSource: f.priceSource as QuoteInput['priceSource'], inquiredAt: f.inquiredAt || null, validFrom: f.validFrom || null, validUntil: f.validUntil || null, note: orNull(f.note),
    }
    setBusy(true)
    try {
      if (quote) await ctxApi.reviseQuote(quote.quoteId, { ...body, expectedRevision: quote.current.revision })
      else await ctxApi.createQuote(serviceId, { ...body, audience: f.audience, season: f.season })
      onSaved()
    } catch (e) { setError(e) } finally { setBusy(false) }
  }
  return <Modal title={quote ? `改价：${AUDIENCE[quote.audience]} · ${SEASON[quote.season]}` : '添加报价'} sub={quote ? `当前第 ${quote.current.revision} 版 ${priceText(quote.current)}；保存后生成新版本，原价格保留在历史里，新价格需要重新确认。` : undefined}
    onClose={onClose} foot={<>
      <button type="button" className="cx-btn" onClick={onClose}>取消</button>
      <button type="button" className="cx-btn primary" disabled={busy || taken} onClick={save}>{busy ? '保存中…' : quote ? '保存为新版本' : '保存'}</button>
    </>}>
    <div className="cx-form">
      {!quote && <div className="cx-grid">
        <Field label="适用对象"><select value={f.audience} onChange={set('audience')}>{Object.entries(AUDIENCE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
        <Field label="淡旺季"><select value={f.season} onChange={set('season')}>{Object.entries(SEASON).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
      </div>}
      {taken && <div className="cx-alert warn">这种价格类型已经有报价了，请在列表里用「改价」追加新版本。</div>}
      <Field label="价格"><div className="cx-checks">{PRICE_CHOICES.map(c => <label key={c.key} className="cx-check">
        <input type="radio" name="priceState" checked={f.priceState === c.key} onChange={() => setF(p => ({ ...p, priceState: c.key }))} />{c.label}</label>)}</div></Field>
      {f.priceState === 'priced' && <Field label="金额（元）" required hint="按服务的计价单位填写单价"><input className="cx-input" value={f.amount} onChange={set('amount')} inputMode="decimal" placeholder="例如 120 或 88.50" /></Field>}
      {f.priceState !== 'priced' && f.priceState !== 'free' && <div className="cx-note">没有价格的报价在项目预算里按「未核算」处理，不会当成 0 元。</div>}
      <div className="cx-grid">
        <Field label="价格来源"><select value={f.priceSource} onChange={set('priceSource')}>{(['quote', 'reference', 'estimate', 'confirmed', 'contract'] as const).map(k => <option key={k} value={k}>{PRICE_SOURCE[k]}</option>)}</select></Field>
        <Field label="询价日期"><input className="cx-input" type="date" value={f.inquiredAt} onChange={set('inquiredAt')} /></Field>
        <Field label="有效期开始"><input className="cx-input" type="date" value={f.validFrom} onChange={set('validFrom')} /></Field>
        <Field label="有效期至"><input className="cx-input" type="date" value={f.validUntil} onChange={set('validUntil')} /></Field>
        <Field label="备注" full><input className="cx-input" value={f.note} onChange={set('note')} placeholder="例如：含讲解，不含午餐" /></Field>
      </div>
      {localErr && <div className="cx-alert" role="alert">{localErr}</div>}
      <ErrorBox error={error} onRefresh={() => { onRefresh(); onClose() }} />
    </div>
  </Modal>
}

function QuoteHistory({ quote, onClose }: { quote: SupplierQuote; onClose: () => void }) {
  const revs = [...quote.revisions].sort((a, b) => b.revision - a.revision)
  return <Modal title={`报价历史：${AUDIENCE[quote.audience]} · ${SEASON[quote.season]}`} sub="旧版本永远保留，不会被改写" onClose={onClose}>
    <div className="cx-table-wrap" style={{ padding: 0 }}>
      <table className="cx-table compact">
        <thead><tr><th>版本</th><th>价格</th><th>来源</th><th>有效期</th><th>状态</th><th>登记</th></tr></thead>
        <tbody>{revs.map(r => <tr key={r.revision}>
          <td>第 {r.revision} 版{r.revision === quote.current.revision && <div><Tag tone="blue">当前</Tag></div>}</td>
          <td className="cx-money">{priceText(r)}</td>
          <td>{PRICE_SOURCE[r.priceSource] ?? r.priceSource}{r.inquiredAt && <div className="cx-sub">询价 {r.inquiredAt}</div>}</td>
          <td>{r.validFrom || r.validUntil ? `${r.validFrom ?? '不限'} 至 ${r.validUntil ?? '不限'}` : '未登记'}</td>
          <td><Tag tone={r.status === 'confirmed' ? 'green' : 'gray'}>{QUOTE_STATUS[r.status]}</Tag></td>
          <td className="cx-sub">{fmtDateTime(r.createdAt)}<br />{r.createdBy === 'import' ? '表格导入' : '手动登记'}{r.note ? ` · ${r.note}` : ''}</td>
        </tr>)}</tbody>
      </table>
    </div>
  </Modal>
}

function QuoteImpactModal({ quote, onClose }: { quote: SupplierQuote; onClose: () => void }) {
  const impact = useLoad(() => ctxApi.quoteImpact(quote.quoteId), [quote.quoteId])
  const projects = impact.data?.projects ?? []
  return <Modal size="wide" title={`报价变更影响：${AUDIENCE[quote.audience]} · ${SEASON[quote.season]}`} sub={`当前第 ${quote.current.revision} 版 ${priceText(quote.current)}`} onClose={onClose}>
    {impact.error ? <ErrorBox error={impact.error} onRetry={impact.reload} />
      : impact.loading ? <Skeleton rows={3} />
      : projects.length === 0 ? <Empty icon={<CheckCircle2 size={22} />} title="目前没有项目用到这条报价" text="以后在策划工作台把这条报价加入项目预算后，这里会列出受影响的项目。" />
      : <>
        <div className="cx-note">项目里保存的是加入时的价格。企业库改价后，<b>不会自动改动项目预算</b>；未确认的项目可在策划工作台里手动更新到新价，已确认的不会自动改价。</div>
        <div className="cx-table-wrap" style={{ padding: 0 }}>
          <table className="cx-table compact">
            <thead><tr><th>项目</th><th>成本项</th><th>项目里的价格</th><th>企业库当前价格</th><th>单价差</th><th>数量</th><th>合计差</th><th>状态</th></tr></thead>
            <tbody>{projects.map(p => <tr key={`${p.projectId}-${p.itemId}`}>
              <td className="cx-name">{p.projectName}</td>
              <td>{p.itemName}<div className="cx-sub">按第 {p.snapshotRevision} 版加入</div></td>
              <td className="cx-money">{yuan2(p.snapshotAmountMinor) ?? '未核算'}</td>
              <td className="cx-money">{yuan2(p.currentAmountMinor) ?? '未核算'}</td>
              <td className="cx-money">{signedYuan(p.deltaMinor) ?? <span className="cx-muted">无法计算</span>}</td>
              <td>{quantityText(p.quantityMilli)}</td>
              <td className="cx-money">{signedYuan(p.deltaTotalMinor) ?? <span className="cx-muted">无法计算</span>}</td>
              <td>{p.locked ? <Tag tone="green">已确认，不会自动改价</Tag> : <Tag tone="orange">可在策划工作台更新</Tag>}</td>
            </tr>)}</tbody>
          </table>
        </div>
        <div className="cx-sub">查询时间 {fmtDate(Date.now())}</div>
      </>}
  </Modal>
}
