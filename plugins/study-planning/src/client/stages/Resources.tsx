/**
 * 03 资源计调与成本核算：预算三卡、资源卡片、成本预算表。
 * 金额全部是服务端算好的；没有单价的成本项显示「未核算」，不显示 0。
 */
import { Suggestions } from './Suggestions.tsx'
import { useEffect, useState } from 'react'
import { ChevronDown, ChevronRight, Download, Library, Plus } from 'lucide-react'
import type { BudgetItem, Category, PriceSource, ResourceSelection } from '../api.ts'
import { planningApi } from '../api.ts'
import { exportDraftReason, AVAILABILITY_LABEL, AVAILABILITY_OPTIONS, CATEGORIES, CATEGORY_LABEL, CATEGORY_OPTIONS, PRICE_SOURCE_LABEL, PRICE_SOURCE_OPTIONS, minorToInput, money, quantityText } from '../format.ts'
import { Chip, EditForm, IssueNotes, SectionHead, type FormField } from '../parts.tsx'
import type { StudioCtx } from '../Studio.tsx'
import { hubApi, hubStatusText, isHubUnavailable, todayBeijing, type HubStatusItem } from '../hub.ts'
import { HubPicker } from './HubPicker.tsx'

const RESOURCE_FIELDS: FormField[] = [
  { key: 'name', label: '资源名称', type: 'text', required: true, wide: true },
  { key: 'category', label: '类别', type: 'select', options: CATEGORY_OPTIONS },
  { key: 'availability', label: '档期', type: 'select', options: AVAILABILITY_OPTIONS, hint: '和供应方核实过再选「已确认」' },
  { key: 'provider', label: '供应方', type: 'text' },
  { key: 'capacity', label: '容量', type: 'text', placeholder: '例如 可接待 200 人' },
  { key: 'contact', label: '联系人', type: 'text' },
  { key: 'evidenceRef', label: '依据', type: 'text', placeholder: '信息出自哪里' },
  { key: 'note', label: '备注', type: 'text', wide: true },
]
const BUDGET_FIELDS: FormField[] = [
  { key: 'name', label: '成本项目', type: 'text', required: true },
  { key: 'category', label: '类别', type: 'select', options: CATEGORY_OPTIONS },
  { key: 'quantity', label: '数量', type: 'decimal', required: true },
  { key: 'unit', label: '单位', type: 'text', placeholder: '人 / 辆 / 间夜 / 人餐' },
  { key: 'unitPrice', label: '单价（元）', type: 'decimal', hint: '不知道就留空，会标成「未核算」，不要填 0' },
  { key: 'priceSource', label: '价格来源', type: 'select', options: PRICE_SOURCE_OPTIONS },
  { key: 'validUntil', label: '报价有效期', type: 'date' },
  { key: 'note', label: '备注', type: 'text', placeholder: '价格出自哪里' },
]

const orNull = (text: string | undefined) => (text?.trim() ? text.trim() : null)

export function ResourcesStage({ ctx }: { ctx: StudioCtx }) {
  const { snap } = ctx
  const b = snap.budget
  const draftReason = exportDraftReason(snap)
  const [open, setOpen] = useState<Category | null>(null)
  const [editing, setEditing] = useState<string | null>(null)
  const hub = useHub(ctx)
  const [picker, setPicker] = useState<{ category: Category | null } | null>(null)
  const [added, setAdded] = useState('')
  const hubButton = (category: Category | null) => hub.installed
    ? <button type="button" className="sp-btn small" onClick={() => { setAdded(''); setPicker({ category }) }}><Library size={13} />从企业供应商库选择</button>
    : null

  const saveResource = (resourceId?: string) => (v: Record<string, string>) => ctx.patch({ resources: { upsert: [{
    ...(resourceId ? { resourceId } : {}), name: v.name, category: v.category, availability: v.availability,
    provider: orNull(v.provider), capacity: orNull(v.capacity), contact: orNull(v.contact), evidenceRef: orNull(v.evidenceRef), note: orNull(v.note),
  }] } })
  const saveBudget = (itemId?: string) => (v: Record<string, string>) => ctx.patch({ budget: { upsert: [{
    ...(itemId ? { itemId } : {}), name: v.name, category: v.category, quantity: (v.quantity ?? '').trim().replace(/,/g, ''), unit: orNull(v.unit) ?? '项',
    unitPrice: orNull(v.unitPrice)?.replace(/,/g, '') ?? null, priceSource: v.priceSource, validUntil: orNull(v.validUntil), note: orNull(v.note),
  }] } })

  return <section>
    <SectionHead title="资源匹配与计调" sub="根据课程规划配置资源。没有核实的档期和报价会单独标出来，不会当成已确认。" />

    <Suggestions ctx={ctx} kind="quote" />
    <div className="sp-stats">
      <Stat label="项目预算" value={b.budgetMinor === null ? '未能计算' : money(b.budgetMinor)}
        sub={b.budgetMinor === null ? `缺：${b.missing.join('、')}` : `人均 ${money(snap.requirements.budgetPerHead?.value as number)} × ${b.chargedHeadcount} 人`}
        action={b.budgetMinor === null ? <button type="button" className="sp-link" onClick={() => ctx.goto('requirements')}>去需求里补</button> : undefined} />
      <Stat label={b.complete ? '测算成本' : '已核算成本'} value={snap.budgetItems.length ? money(b.costMinor) : '—'}
        sub={b.unpricedCount ? `另有 ${b.unpricedCount} 项未核算，不是完整成本` : b.costPerStudentMinor !== null ? `每名学生分摊 ${money(b.costPerStudentMinor)}` : snap.budgetItems.length ? '学生人数未填，算不出每名学生分摊' : '还没有成本项'} tone={b.unpricedCount ? 'warn' : undefined} />
      <Stat label={b.complete ? '剩余预算' : '暂时剩余'} value={b.remainingMinor === null || !snap.budgetItems.length ? '—' : money(b.remainingMinor)}
        sub={b.remainingMinor !== null && b.remainingMinor < 0 ? '成本已超过项目预算' : b.unconfirmedCount ? `${b.unconfirmedCount} 项价格未确认` : '价格均已确认'} tone={b.remainingMinor !== null && b.remainingMinor < 0 ? 'bad' : undefined} />
    </div>

    <div className="sp-rescards">
      {CATEGORIES.map(category => {
        const list = snap.resources.filter(r => r.category === category)
        const unsettled = list.filter(r => r.availability === 'unknown' || r.availability === 'pending').length
        const bad = list.filter(r => r.availability === 'unavailable').length
        const summary = list.length === 0 ? '未配置' : `${list.length} 个${bad ? ` · ${bad} 个档期不可用` : unsettled ? ` · ${unsettled} 个档期待确认` : ' · 档期已确认'}`
        return <button key={category} type="button" className={`sp-rescard${open === category ? ' open' : ''}${bad ? ' bad' : ''}`} aria-expanded={open === category} onClick={() => { setOpen(open === category ? null : category); setEditing(null) }}>
          <span><b>{CATEGORY_LABEL[category]}</b><small>{summary}</small></span>
          {open === category ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
        </button>
      })}
    </div>
    {open && <div className="sp-card">
      <div className="sp-day-head">
        <h4>{CATEGORY_LABEL[open]}</h4>
        <div className="sp-row-actions">
          {hubButton(open)}
          <button type="button" className="sp-btn small" onClick={() => setEditing('new-resource')}><Plus size={13} />添加资源</button>
        </div>
      </div>
      {snap.resources.filter(r => r.category === open).map(r => editing === r.resourceId
        ? <EditForm key={r.resourceId} title={`编辑「${r.name}」`} fields={RESOURCE_FIELDS} busy={ctx.busy} initial={resourceForm(r)} onSave={saveResource(r.resourceId)}
            onCancel={() => setEditing(null)} onDelete={() => ctx.patch({ resources: { remove: [r.resourceId] } })} />
        : <ResourceRow key={r.resourceId} resource={r} ctx={ctx} onEdit={() => setEditing(r.resourceId)} />)}
      {snap.resources.filter(r => r.category === open).length === 0 && editing !== 'new-resource' && <p className="sp-muted">还没有配置{CATEGORY_LABEL[open]}。这里只记录你或供应方确认过的信息，系统不会自动生成供应商。</p>}
      {editing === 'new-resource' && <EditForm title={`添加${CATEGORY_LABEL[open]}`} fields={RESOURCE_FIELDS} busy={ctx.busy}
        initial={{ name: '', category: open, availability: 'unknown' }} onSave={saveResource()} onCancel={() => setEditing(null)} />}
    </div>}

    <div className="sp-card">
      <div className="sp-day-head">
        <h4>成本预算表 <small>金额由系统计算 · 点一行可以修改</small></h4>
        <div className="sp-row-actions">
          {snap.budgetItems.length > 0 && <a className="sp-btn small" href={planningApi.budgetCsvUrl(snap.projectId)} download title={draftReason || '导出 CSV'}><Download size={13} />导出 CSV{draftReason && ' 草案'}</a>}
          {hubButton(open)}
          <button type="button" className="sp-btn small" onClick={() => setEditing('new-budget')}><Plus size={13} />添加成本项</button>
        </div>
      </div>
      {added && <p className="sp-hub-added" role="status">已从企业库加入「{added}」。档期还是「未知」，请和供应商核实后在资源里标记。</p>}
      {hub.statusNote && <p className="sp-muted sp-hub-note">{hub.statusNote}</p>}
      <div className="sp-table-wrap">
        <table className="sp-table">
          <thead><tr><th>成本项目</th><th className="num">数量</th><th className="num">单价（元）</th><th className="num">金额（元）</th><th>来源</th></tr></thead>
          <tbody>
            {snap.budgetItems.map(item => editing === item.itemId
              ? <tr key={item.itemId} className="sp-edit-row"><td colSpan={5}><EditForm title={`编辑「${item.name}」`} fields={BUDGET_FIELDS} busy={ctx.busy} initial={budgetForm(item)}
                  onSave={saveBudget(item.itemId)} onCancel={() => setEditing(null)} onDelete={() => ctx.patch({ budget: { remove: [item.itemId] } })} /></td></tr>
              : <BudgetRow key={item.itemId} item={item} ctx={ctx} status={hub.status.get(item.itemId)} onEdit={() => setEditing(item.itemId)} />)}
            {snap.budgetItems.length === 0 && editing !== 'new-budget' && <tr><td colSpan={5} className="sp-muted" style={{ textAlign: 'center', padding: 18 }}>还没有成本项。添加后系统会自动算小计、合计和剩余预算。</td></tr>}
          </tbody>
          {snap.budgetItems.length > 0 && <tfoot><tr>
            <td colSpan={3}>{b.complete ? '成本合计' : `已核算合计（另有 ${b.unpricedCount} 项未核算）`}</td>
            <td className="num"><b>{money(b.costMinor).slice(1)}</b></td><td />
          </tr></tfoot>}
        </table>
      </div>
      {editing === 'new-budget' && <EditForm title="添加成本项" fields={BUDGET_FIELDS} busy={ctx.busy}
        initial={{ name: '', category: open ?? 'base', quantity: '', unit: '', unitPrice: '', priceSource: 'estimate' }} onSave={saveBudget()} onCancel={() => setEditing(null)} />}
      <p className="sp-muted sp-foot-note">这是成本测算，不是对外报价。估算和参考价在签约前需要换成供应商报价。</p>
    </div>
    {picker && <HubPicker ctx={ctx} initialCategory={picker.category} onClose={() => setPicker(null)} onAdded={name => setAdded(name)} />}
  </section>
}

function Stat({ label, value, sub, tone, action }: { label: string; value: string; sub: string; tone?: 'warn' | 'bad'; action?: React.ReactNode }) {
  return <div className={`sp-stat${tone ? ` ${tone}` : ''}`}><span>{label}</span><strong>{value}</strong><small>{sub} {action}</small></div>
}

const resourceForm = (r: ResourceSelection): Record<string, string> => ({
  name: r.name, category: r.category, availability: r.availability, provider: r.provider ?? '', capacity: r.capacity ?? '', contact: r.contact ?? '', evidenceRef: r.evidenceRef ?? '', note: r.note ?? '',
})
const budgetForm = (i: BudgetItem): Record<string, string> => ({
  name: i.name, category: i.category, quantity: quantityText(i.quantityMilli), unit: i.unit, unitPrice: minorToInput(i.unitPriceMinor), priceSource: i.priceSource, validUntil: i.validUntil ?? '', note: i.note ?? '',
})

function ResourceRow({ resource, ctx, onEdit }: { resource: ResourceSelection; ctx: StudioCtx; onEdit: () => void }) {
  const tone = resource.availability === 'confirmed' ? 'green' : resource.availability === 'unavailable' ? 'red' : 'orange'
  return <div className="sp-resrow">
    <div>
      <b>{resource.name}</b> <Chip tone={tone}>{AVAILABILITY_LABEL[resource.availability]}</Chip>
      <p className="sp-muted">{[resource.provider, resource.capacity, resource.contact, resource.evidenceRef && `依据：${resource.evidenceRef}`, resource.note].filter(Boolean).join(' · ') || '还没有补充信息'}</p>
      <IssueNotes issues={ctx.issuesFor(resource.resourceId)} />
    </div>
    <button type="button" className="sp-btn small" onClick={onEdit}>编辑</button>
  </div>
}

const FIRM: PriceSource[] = ['confirmed', 'contract', 'actual']

/**
 * 企业库状态：是否装了企业库插件（决定入口按钮），以及成本表里企业库项和最新报价的比对（hub-status）。
 * 没装、接口不存在或暂时连不上时，入口隐藏 / 只给一句说明，手工录入不受影响。
 */
function useHub(ctx: StudioCtx) {
  const { snap } = ctx
  const [installed, setInstalled] = useState(false)
  const [status, setStatus] = useState<Map<string, HubStatusItem>>(new Map())
  const [statusNote, setStatusNote] = useState('')
  const hubItems = snap.budgetItems.filter(item => item.hubRef).length

  useEffect(() => {
    let alive = true
    hubApi.installed().then(v => { if (alive) setInstalled(v) }, () => { if (alive) setInstalled(false) })
    return () => { alive = false }
  }, [])

  useEffect(() => {
    if (!hubItems) { setStatus(new Map()); setStatusNote(''); return }
    const ac = new AbortController()
    hubApi.status(snap.projectId, ac.signal).then(r => {
      setStatus(new Map((r.items ?? []).map(item => [item.itemId, item])))
      setStatusNote('')
    }, error => {
      if ((error as Error)?.name === 'AbortError') return
      setStatus(new Map())
      setStatusNote(isHubUnavailable(error) ? '暂时查不到企业库的最新报价，下面显示的是加入时的价格。' : `企业库报价比对没有完成：${(error as Error).message}`)
    })
    return () => ac.abort()
  }, [snap.projectId, snap.revision, hubItems])

  return { installed, status, statusNote }
}

function unpricedLabel(item: BudgetItem): string {
  const state = item.hubRef?.snapshot.priceState
  if (state === 'pending_inquiry') return '待询价'
  if (state === 'zero_unverified') return '写的是 0，未核算'
  return '待询价 · 未核算'
}

function HubLine({ item, status, ctx }: { item: BudgetItem; status: HubStatusItem | undefined; ctx: StudioCtx }) {
  const ref = item.hubRef!
  const snapshot = ref.snapshot
  const takenAt = new Date(snapshot.takenAt).toLocaleDateString('zh-CN', { year: 'numeric', month: 'numeric', day: 'numeric' })
  const sourceLabel = snapshot.priceSource ? PRICE_SOURCE_LABEL[snapshot.priceSource as PriceSource] ?? snapshot.priceSource : '没有报价'
  const note = status ? hubStatusText(status) : null
  // 状态接口取不到时，用快照自己的有效期判断过期，至少把过期标出来。
  const expiredBySnapshot = !status && snapshot.validUntil !== null && snapshot.validUntil < todayBeijing()
  const locked = status ? status.locked : FIRM.includes(item.priceSource)
  const canRefresh = status !== undefined && status.changed && !status.removed && !status.locked
  return <div className="sp-hub-line" onClick={e => e.stopPropagation()} onKeyDown={e => e.stopPropagation()}>
    <span className="sp-hub-line-meta">
      <Chip tone="blue">来自企业库</Chip>
      <small>{snapshot.supplierName} · 报价来源：{sourceLabel} · 取价于 {takenAt}</small>
    </span>
    {note && <span className={`sp-hub-alert ${note.tone}`}>{note.text}</span>}
    {expiredBySnapshot && <span className="sp-hub-alert orange">报价已过期（有效期至 {snapshot.validUntil}），签约前请重新询价</span>}
    {canRefresh && <button type="button" className="sp-btn small" disabled={ctx.busy} onClick={() => void ctx.post('hub-refresh', { itemId: item.itemId, idempotencyKey: `${item.itemId}:${status!.currentRevision ?? 'x'}` })}>采用新报价</button>}
    {locked && (status?.changed || status?.expired || expiredBySnapshot) && <span className="sp-hub-alert gray">已确认，不会自动改价</span>}
  </div>
}

function BudgetRow({ item, ctx, status, onEdit }: { item: BudgetItem; ctx: StudioCtx; status: HubStatusItem | undefined; onEdit: () => void }) {
  const sub = ctx.snap.budget.subtotals[item.itemId]
  const firm = FIRM.includes(item.priceSource)
  const issues = ctx.issuesFor(item.itemId)
  const unpriced = item.unitPriceMinor === null
  return <tr className={`sp-click${unpriced ? ' sp-unpriced' : ''}`} tabIndex={0} onClick={onEdit} onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onEdit() } }}>
    <td><b>{item.name}</b><small>{CATEGORY_LABEL[item.category]}{item.note ? ` · ${item.note}` : ''}</small>{item.hubRef && <HubLine item={item} status={status} ctx={ctx} />}<IssueNotes issues={issues} /></td>
    <td className="num">{quantityText(item.quantityMilli)} <small>{item.unit}</small></td>
    <td className="num">{unpriced ? <Chip tone="orange">{unpricedLabel(item)}</Chip> : money(item.unitPriceMinor).slice(1)}</td>
    <td className="num">{sub === null || sub === undefined ? <span className="sp-unpriced-text">未核算</span> : money(sub).slice(1)}</td>
    <td><Chip tone={firm ? 'green' : item.priceSource === 'quote' ? 'blue' : 'gray'}>{PRICE_SOURCE_LABEL[item.priceSource]}</Chip></td>
  </tr>
}
