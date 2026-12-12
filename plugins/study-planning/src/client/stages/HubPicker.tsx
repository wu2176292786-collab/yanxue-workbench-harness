/**
 * 资源计调 ·「从企业供应商库选择」弹层。
 * 搜索/按分类筛选供应商 → 看服务和报价线（价格状态、有效期、是否过期、来源）→ 填数量 → 加入成本表。
 * 数量只给建议值，必须由用户填入或点「用建议值」确认；提交走 POST planning/hub-select（带版本号，冲突时就地提示）。
 * 企业库只提供登记过的容量和报价，不代表活动日期有档期，加入后档期仍是「未知」。
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ArrowLeft, Search, X } from 'lucide-react'
import type { Category } from '../api.ts'
import { errText } from '../api.ts'
import { Chip } from '../parts.tsx'
import type { StudioCtx } from '../Studio.tsx'
import {
  AGE_GROUP_LABEL, BILLING_UNIT_LABEL, QUOTE_SOURCE_LABEL, SUPPLIER_STATUS_LABEL, categoryLabel, hubApi, isHubUnavailable, quoteHasPrice,
  quoteLineName, quotePriceText, suggestQuantity, type Categories, type SupplierDetail, type SupplierQuote, type SupplierService, type SupplierSummary,
} from '../hub.ts'

const PAGE = 50
const UNAVAILABLE_TEXT = '企业供应商库暂时用不了。可以先关掉这个窗口，用「添加成本项」手工录入，不影响后面的步骤。'

/** 策划类别 → 企业库内置分类（用于打开弹层时的默认筛选）。 */
const HUB_CATEGORY: Partial<Record<Category, string>> = {
  base: 'base', transport: 'transport', lodging: 'lodging', catering: 'catering', mentor: 'mentor', insurance: 'insurance', materials: 'materials',
}

interface Picked { service: SupplierService; quote: SupplierQuote | null }

const newKey = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `hub-${Date.now()}-${Math.random().toString(36).slice(2)}`)

export function HubPicker({ ctx, initialCategory, onClose, onAdded }: {
  ctx: StudioCtx
  initialCategory: Category | null
  onClose: () => void
  onAdded: (name: string) => void
}) {
  const [categories, setCategories] = useState<Categories | null>(null)
  const [q, setQ] = useState('')
  const [category, setCategory] = useState<string>(initialCategory ? HUB_CATEGORY[initialCategory] ?? '' : '')
  const [list, setList] = useState<{ items: SupplierSummary[]; total: number } | null>(null)
  const [listError, setListError] = useState('')
  const [detail, setDetail] = useState<SupplierDetail | null>(null)
  const [detailError, setDetailError] = useState('')
  const [openId, setOpenId] = useState<string | null>(null)
  const [picked, setPicked] = useState<Picked | null>(null)
  const [quantity, setQuantity] = useState('')
  const [formError, setFormError] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const idem = useRef(newKey())
  const dialog = useRef<HTMLDivElement>(null)

  useEffect(() => {
    hubApi.categories().then(setCategories, () => { /* 分类读不到时只显示「全部」，列表照常可用 */ })
  }, [])

  // 搜索 / 分类变化：停 250ms 再查，旧请求作废。
  useEffect(() => {
    const ac = new AbortController()
    const timer = window.setTimeout(() => {
      hubApi.suppliers({ q, category, limit: PAGE }, ac.signal).then(r => { setList(r); setListError('') }, error => {
        if ((error as Error)?.name === 'AbortError') return
        setListError(isHubUnavailable(error) ? UNAVAILABLE_TEXT : errText(error))
      })
    }, q ? 250 : 0)
    return () => { ac.abort(); window.clearTimeout(timer) }
  }, [q, category])

  useEffect(() => {
    if (!openId) { setDetail(null); return }
    const ac = new AbortController()
    setDetail(null); setDetailError(''); setPicked(null); setQuantity(''); setFormError('')
    hubApi.supplier(openId, ac.signal).then(setDetail, error => {
      if ((error as Error)?.name === 'AbortError') return
      setDetailError(error && (error as { status?: number }).status === 404 ? '这家供应商在企业库里找不到了，可能刚被删除。' : isHubUnavailable(error) ? UNAVAILABLE_TEXT : errText(error))
    })
    return () => ac.abort()
  }, [openId])

  // Esc 关闭；打开时把焦点放进弹层。
  useEffect(() => {
    dialog.current?.focus()
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose() } }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const facts = useMemo(() => {
    const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null)
    return { students: num(ctx.snap.requirements.students?.value), teachers: num(ctx.snap.requirements.teachers?.value), tripDays: num(ctx.snap.tripDays) }
  }, [ctx.snap])
  const suggestion = picked ? suggestQuantity(picked.service.billingUnit, picked.quote?.audience ?? null, facts, picked.service.capacity) : null

  const pick = (service: SupplierService, quote: SupplierQuote | null) => {
    setPicked({ service, quote }); setQuantity(''); setFormError(''); idem.current = newKey()
  }

  const submit = async () => {
    if (!picked) return
    const text = quantity.trim().replace(/,/g, '')
    if (!/^\d+(\.\d{1,3})?$/.test(text) || Number(text) <= 0) { setFormError('请填写数量（大于 0 的数字，最多三位小数）'); return }
    setSubmitting(true); setFormError('')
    const ok = await ctx.post('hub-select', { serviceId: picked.service.serviceId, quoteId: picked.quote?.quoteId ?? null, quantity: text, idempotencyKey: idem.current })
    setSubmitting(false)
    if (ok) { onAdded(picked.service.name); onClose(); return }
    const failure = ctx.lastFailure()
    idem.current = newKey()
    if (!failure) setFormError('上一次修改还在保存，稍等一下再点「加入成本表」。')
    else if (failure.code === 'revision_conflict') setFormError('策划数据刚被更新过（研学 Agent 或另一个窗口），这次没有加入。已载入最新数据，核对数量后再点一次「加入成本表」。')
    else if (failure.code === 'network') setFormError('网络中断，这次没有加入。恢复后再点一次。')
    else setFormError(failure.message)
  }

  const supplier = detail?.supplier
  // 遮罩 portal 到 body：研学外壳满是 backdrop-filter 玻璃容器，就地渲染会被
  // 祖先层叠上下文/包含块俘获，顶栏（z-index:30）会穿透遮罩（外壳顶栏不遮暗）。
  return createPortal(<div className="sp-hub-overlay" role="presentation" onMouseDown={e => { if (e.target === e.currentTarget) onClose() }}>
    <div className="sp-hub" role="dialog" aria-modal="true" aria-labelledby="sp-hub-title" tabIndex={-1} ref={dialog}>
      <header className="sp-hub-head">
        {openId && <button type="button" className="sp-icon-btn" aria-label="返回供应商列表" onClick={() => setOpenId(null)}><ArrowLeft size={16} /></button>}
        <h3 id="sp-hub-title">{openId ? supplier?.name ?? '供应商详情' : '从企业供应商库选择'}</h3>
        <button type="button" className="sp-icon-btn" aria-label="关闭" onClick={onClose}><X size={16} /></button>
      </header>

      {!openId && <div className="sp-hub-body">
        <div className="sp-hub-filters">
          <label className="sp-hub-search"><Search size={14} aria-hidden="true" />
            <input className="sp-input" type="search" value={q} placeholder="搜索供应商名称、地区" aria-label="搜索供应商" onChange={e => setQ(e.target.value)} />
          </label>
          <select className="sp-input" value={category} aria-label="按分类筛选" onChange={e => setCategory(e.target.value)}>
            <option value="">全部分类</option>
            {categories?.builtin.map(c => <option key={c.key} value={c.key}>{c.label}</option>)}
            {categories?.custom.map(name => <option key={name} value={`custom:${name}`}>{name}</option>)}
            {category && !categories && <option value={category}>{category}</option>}
          </select>
        </div>
        {listError ? <p className="sp-hub-msg warn" role="alert">{listError}</p>
          : list === null ? <p className="sp-hub-msg">正在读取企业供应商库…</p>
          : list.items.length === 0 ? <p className="sp-hub-msg">{q || category ? '没有找到符合条件的供应商，换个关键词或分类试试。' : '企业供应商库里还没有供应商。可以到左侧「企业空间」导入，或先用「添加成本项」手工录入。'}</p>
          : <>
              <ul className="sp-hub-list">
                {list.items.map(s => <li key={s.supplierId}>
                  <button type="button" className="sp-hub-supplier" onClick={() => setOpenId(s.supplierId)}>
                    <span className="sp-hub-supplier-main">
                      <b>{s.name}</b>
                      <small>{[categoryLabel(s.category, categories), s.region, `${s.serviceCount} 项服务`, `${s.quoteCount} 条报价`].filter(Boolean).join(' · ')}</small>
                    </span>
                    <span className="sp-hub-flags">
                      {s.status !== 'active' && <Chip tone={s.status === 'blocked' ? 'red' : 'orange'}>{SUPPLIER_STATUS_LABEL[s.status]}</Chip>}
                      {s.expiredQuoteCount > 0 && <Chip tone="orange">{s.expiredQuoteCount} 条过期</Chip>}
                      {s.missingPriceCount > 0 && <Chip tone="orange">{s.missingPriceCount} 项待询价</Chip>}
                    </span>
                  </button>
                </li>)}
              </ul>
              {list.total > list.items.length && <p className="sp-hub-msg">共 {list.total} 家，这里显示前 {list.items.length} 家。用搜索或分类缩小范围。</p>}
            </>}
      </div>}

      {openId && <div className="sp-hub-body">
        {detailError ? <p className="sp-hub-msg warn" role="alert">{detailError}</p>
          : !detail || !supplier ? <p className="sp-hub-msg">正在读取供应商详情…</p>
          : <>
              <div className="sp-hub-info">
                <p>{[categoryLabel(supplier.category, categories), supplier.region, SUPPLIER_STATUS_LABEL[supplier.status]].filter(Boolean).join(' · ')}</p>
                {(supplier.contact.person || supplier.contact.phone) && <p className="sp-muted">联系人：{[supplier.contact.person, supplier.contact.phone].filter(Boolean).join(' ')}</p>}
                {supplier.discounts && <p className="sp-muted">优惠政策：{supplier.discounts}</p>}
                {supplier.status === 'blocked' && <p className="sp-hub-msg warn">这家供应商在企业库里已停用，不能加入。</p>}
                {supplier.status === 'paused' && <p className="sp-hub-msg warn">这家供应商目前暂停合作，加入前请先和负责同事确认。</p>}
              </div>
              {detail.services.length === 0 && <p className="sp-hub-msg">这家供应商还没有登记服务项目，可以到「企业空间」补充。</p>}
              {detail.services.map(service => <section key={service.serviceId} className="sp-hub-service">
                <div className="sp-hub-service-head">
                  <b>{service.name}</b>
                  <small>{[BILLING_UNIT_LABEL[service.billingUnit], service.capacityNote ?? (service.capacity !== null ? `接待上限 ${service.capacity} 人` : '接待上限未登记'),
                    service.durationMinutes ? `约 ${service.durationMinutes} 分钟` : null, service.ageGroups.length ? service.ageGroups.map(a => AGE_GROUP_LABEL[a] ?? a).join('/') : null].filter(Boolean).join(' · ')}</small>
                </div>
                <div className="sp-hub-quotes" role="radiogroup" aria-label={`${service.name}的报价`}>
                  {service.quotes.map(quote => {
                    const rev = quote.current
                    const selected = picked?.quote?.quoteId === quote.quoteId
                    return <label key={quote.quoteId} className={`sp-hub-quote${selected ? ' on' : ''}${supplier.status === 'blocked' ? ' disabled' : ''}`}>
                      <input type="radio" name="sp-hub-quote" checked={selected} disabled={supplier.status === 'blocked'} onChange={() => pick(service, quote)} />
                      <span className="sp-hub-quote-main">
                        <span><b>{quoteLineName(quote)}</b> <span className={quoteHasPrice(rev) ? 'sp-hub-price' : 'sp-hub-price none'}>{quotePriceText(rev, service.billingUnit)}</span></span>
                        <small>{[QUOTE_SOURCE_LABEL[rev.priceSource] ?? rev.priceSource, rev.validUntil ? `有效期至 ${rev.validUntil}` : '没有写有效期', rev.inquiredAt ? `询价 ${rev.inquiredAt}` : null].filter(Boolean).join(' · ')}</small>
                      </span>
                      <span className="sp-hub-flags">
                        {quote.expired && <Chip tone="red">已过期</Chip>}
                        <Chip tone={rev.status === 'confirmed' ? 'green' : 'gray'}>{rev.status === 'confirmed' ? '企业已确认' : '待确认'}</Chip>
                      </span>
                    </label>
                  })}
                  <label className={`sp-hub-quote${picked && picked.service.serviceId === service.serviceId && picked.quote === null ? ' on' : ''}${supplier.status === 'blocked' ? ' disabled' : ''}`}>
                    <input type="radio" name="sp-hub-quote" checked={picked !== null && picked.service.serviceId === service.serviceId && picked.quote === null} disabled={supplier.status === 'blocked'} onChange={() => pick(service, null)} />
                    <span className="sp-hub-quote-main"><span><b>{service.quotes.length ? '不用这些报价' : '还没有报价'}</b></span><small>加入后单价是「未核算」，询到价再补</small></span>
                  </label>
                </div>
              </section>)}
            </>}
      </div>}

      {openId && picked && <form className="sp-hub-form" onSubmit={e => { e.preventDefault(); void submit() }}>
        <div className="sp-hub-form-row">
          <label className="sp-form-field">
            <span>数量（{BILLING_UNIT_LABEL[picked.service.billingUnit]}）<em aria-hidden="true"> *</em></span>
            <input className="sp-input" inputMode="decimal" value={quantity} aria-invalid={formError ? true : undefined} placeholder="填写数量" onChange={e => setQuantity(e.target.value)} />
          </label>
          {suggestion
            ? <button type="button" className="sp-btn small" onClick={() => setQuantity(suggestion.value)} title="按需求里的人数和天数算出来的，请核对后再加入">用建议值 {suggestion.value}<small>（{suggestion.basis}）</small></button>
            : <small className="sp-muted">{BILLING_UNIT_LABEL[picked.service.billingUnit]}的数量要看实际安排，请按需要填写。</small>}
        </div>
        {picked.quote?.expired && <p className="sp-hub-msg warn">这条报价已过期，加入后会标出来，签约前请重新询价。</p>}
        {picked.quote && !quoteHasPrice(picked.quote.current) && <p className="sp-hub-msg warn">这条报价{quotePriceText(picked.quote.current)}，加入后单价是「未核算」，不计入成本合计。</p>}
        {formError && <div className="sp-form-error" role="alert">{formError}</div>}
        <div className="sp-form-actions">
          <small className="sp-muted">企业库登记的容量和报价不代表活动日期有档期，加入后档期是「未知」，需要和供应商核实。</small>
          <span className="sp-grow" />
          <button type="button" className="sp-btn" onClick={onClose}>取消</button>
          <button type="submit" className="sp-btn primary" disabled={submitting || ctx.busy}>{submitting ? '加入中…' : '加入成本表'}</button>
        </div>
      </form>}
    </div>
  </div>, document.body)
}
