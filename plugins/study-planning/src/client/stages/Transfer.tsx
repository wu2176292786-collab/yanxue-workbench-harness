import { useState } from 'react'
import type { ItineraryItem, TransferView } from '../api.ts'
import { Chip, EditForm, type FormField } from '../parts.tsx'
import type { StudioCtx } from '../Studio.tsx'

const fields: FormField[] = [
  { key: 'minutes', label: '所需分钟', type: 'decimal', required: true },
  { key: 'validUntil', label: '有效至', type: 'date', required: true },
  { key: 'basis', label: '核实依据', type: 'text', required: true, wide: true, hint: '填写实走时间、现场核实或车队确认记录，请勿填写联系方式。' },
  { key: 'status', label: '核实状态', type: 'select', options: [{ value: 'estimate', label: '仅为估算' }, { value: 'verified', label: '已人工核实' }] },
]

export function TransferCard({ leg, ctx, disabled }: { leg: TransferView; ctx: StudioCtx; disabled: boolean }) {
  const [basis, setBasis] = useState<number | null>(null)
  const { fromId, toId, available, evidence, reason } = leg
  const local = leg.localBuffered === true
  const pending = !local && (!!reason || !evidence)
  const short = !pending && !local && evidence !== undefined && evidence.minutes > available
  return <div className="sp-callout">
    <Chip tone={pending ? 'orange' : short ? 'red' : 'green'}>{local ? '场内步行 · 已留缓冲' : pending ? '转场待核实' : short ? '转场阻断' : '转场时间充足'}</Chip>
    {local
      ? <p>{leg.origin} → {leg.destination} · 同场地内步行，已预留 {available} 分钟，无需车队证明</p>
      : <>
          <p>{leg.origin} → {leg.destination} · 可用 {available} 分钟（含交通段）</p>
          {evidence && <p>{evidence.minutes} 分钟 · {evidence.basis} · 有效至 {evidence.validUntil}</p>}
          {reason && <p>{reason}，请核实后再正式交付。</p>}
        </>}
    {!local && (basis === null
      ? <button type="button" className="sp-btn small" disabled={disabled} onClick={() => setBasis(ctx.snap.revision)}>{leg.byVehicle === false ? '核对转场' : '核对车程'}</button>
      : <EditForm title="转场依据" busy={disabled} fields={fields} onCancel={() => setBasis(null)}
        initial={{ minutes: String(evidence?.minutes ?? ''), status: 'estimate',
          validUntil: evidence?.validUntil ?? '', basis: evidence?.basis ?? '' }}
        onSave={values => ctx.patch({ expectedRevision: basis,
          transferEvidence: { ...values, fromId, toId, minutes: Number(values.minutes) } })} />)}
  </div>
}

export function GroupEditor({ item, ctx, disabled }: { item: ItineraryItem; ctx: StudioCtx; disabled: boolean }) {
  const [basis, setBasis] = useState<number | null>(null)
  if (basis === null) return <button type="button" className="sp-btn small" disabled={disabled} onClick={() => setBasis(ctx.snap.revision)}>
    {item.groupId ? item.groupId + (item.groupSize ? ` · ${item.groupSize} 人` : '') + (item.groupEvidence ? ' · 已核实分组' : ' · 缺少分组依据') : '设置分组'}
  </button>
  return <EditForm title="核对分组" busy={disabled} onCancel={() => setBasis(null)}
    fields={[{ key: 'groupId', label: '组别', type: 'text' },
      { key: 'groupSize', label: '分组人数', type: 'decimal', hint: '填写本组实际入场总人数，含随行教师。' },
      { key: 'groupEvidence', label: '分组依据', type: 'text', hint: '同时填写组别和轮转依据后才允许不同组并行。' }]}
    initial={{ groupSize: String(item.groupSize ?? ''), groupId: item.groupId ?? '', groupEvidence: item.groupEvidence ?? '' }}
    onSave={values => ctx.patch({ expectedRevision: basis, itinerary: { upsert: [{ itemId: item.itemId, ...values, groupSize: values.groupSize?.trim() ? Number(values.groupSize) : null }] } })} />
}
