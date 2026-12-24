/** 02 课程规划：按天的时间轴，课程卡片可编辑。时间冲突、超出天数由服务端确定性检查并标在条目上。 */
import { useState } from 'react'
import { Clock, MapPin, Plus, Sparkles } from 'lucide-react'
import type { ItineraryItem } from '../api.ts'
import { KIND_LABEL, KIND_OPTIONS } from '../format.ts'
import { Chip, EditForm, Empty, IssueNotes, SectionHead, type FormField } from '../parts.tsx'
import type { StudioCtx } from '../Studio.tsx'

const FIELDS: FormField[] = [
  { key: 'title', label: '名称', type: 'text', required: true, wide: true },
  { key: 'startAt', label: '开始', type: 'time', required: true },
  { key: 'endAt', label: '结束', type: 'time', required: true },
  { key: 'kind', label: '类型', type: 'select', options: KIND_OPTIONS },
  { key: 'location', label: '地点', type: 'text' },
  { key: 'objective', label: '学习目标', type: 'textarea', wide: true },
  { key: 'activity', label: '教学活动', type: 'textarea', wide: true },
  { key: 'assessment', label: '学习评价', type: 'textarea', wide: true },
  { key: 'resourceNeeds', label: '所需资源', type: 'text', wide: true },
  { key: 'risk', label: '风险提示', type: 'text', wide: true, hint: '场馆开放时间等外部信息没有核实前，请写明「待核实」' },
]
const TEXT_KEYS = ['title', 'startAt', 'endAt', 'kind', 'location', 'objective', 'activity', 'assessment', 'resourceNeeds', 'risk'] as const

const dayLabel = (startDate: unknown, day: number): string => {
  if (typeof startDate !== 'string') return ''
  const date = new Date(Date.parse(`${startDate}T00:00:00Z`) + (day - 1) * 86_400_000)
  return `${date.getUTCMonth() + 1}月${date.getUTCDate()}日 周${'日一二三四五六'[date.getUTCDay()]}`
}

export function CurriculumStage({ ctx }: { ctx: StudioCtx }) {
  const { snap } = ctx
  /** 正在编辑的条目编号，或 `new:<天>`。 */
  const [editing, setEditing] = useState<string | null>(null)
  const days = Math.max(snap.tripDays ?? 0, ...snap.itinerary.map(i => i.day), 1)
  const startDate = snap.requirements.startDate?.value
  const save = (day: number, itemId?: string) => (values: Record<string, string>) => ctx.patch({
    itinerary: { upsert: [{ ...(itemId ? { itemId } : {}), day, ...Object.fromEntries(TEXT_KEYS.map(key => [key, values[key]?.trim() ? values[key]!.trim() : null])) }] },
  })
  const ask = () => ctx.askAgent(`请按策划工作台里项目 ${snap.projectId} 已有的需求，起草一份${snap.tripDays ? ` ${snap.tripDays} 天的` : ''}课程行程填进策划工作台：按天按时段安排课程、交通和用餐，每门课程写学习目标、教学活动和学习评价。场馆开放时间等没有核实的信息请在风险提示里写明待核实。`)
  const general = snap.quality.issues.filter(i => i.stage === 'curriculum' && i.ref === null)

  return <section>
    <SectionHead title="课程规划" sub={snap.tripDays ? `活动共 ${snap.tripDays} 天。时间重叠和排到活动天数之外的条目会被标出来。` : '还没有起止日期，先按天排；补上日期后会核对天数。'}
      right={<button type="button" className="sp-btn" onClick={ask}><Sparkles size={14} />请 Agent 起草行程</button>} />
    {general.map(i => <div key={i.id} className={`sp-callout ${i.severity === 'blocker' ? 'warn' : ''}`}>{i.message}</div>)}
    {Array.from({ length: days }, (_, index) => index + 1).map(day => {
      const items = snap.itinerary.filter(i => i.day === day)
      const over = snap.tripDays !== null && day > snap.tripDays
      return <div key={day} className={`sp-card sp-day${over ? ' over' : ''}`}>
        <div className="sp-day-head">
          <h4>第 {day} 天 <small>{over ? '超出活动天数' : dayLabel(startDate, day)}</small></h4>
          <button type="button" className="sp-btn small" onClick={() => setEditing(`new:${day}`)}><Plus size={13} />添加</button>
        </div>
        {items.length === 0 && editing !== `new:${day}` && <p className="sp-muted">这一天还没有安排。</p>}
        <ol className="sp-timeline">
          {items.map(item => editing === item.itemId
            ? <li key={item.itemId}><EditForm title={`编辑「${item.title}」`} fields={FIELDS} busy={ctx.busy} initial={toForm(item)}
                onSave={save(day, item.itemId)} onCancel={() => setEditing(null)} onDelete={() => ctx.patch({ itinerary: { remove: [item.itemId] } })} /></li>
            : <li key={item.itemId}><ItemCard item={item} ctx={ctx} onEdit={() => setEditing(item.itemId)} /></li>)}
        </ol>
        {editing === `new:${day}` && <EditForm title={`第 ${day} 天新增安排`} fields={FIELDS} busy={ctx.busy}
          initial={{ title: '', startAt: nextStart(items), endAt: '', kind: 'course' }} onSave={save(day)} onCancel={() => setEditing(null)} />}
      </div>
    })}
    {snap.itinerary.length === 0 && editing === null && <Empty
      title={snap.stages.find(s => s.key === 'requirements')?.status === 'done' ? '需求已确认存好，这一步排每天的课程' : '还没有课程行程'}>
      {snap.stages.find(s => s.key === 'requirements')?.status === 'done'
        ? '你确认过的需求都在「需求采集」里存着，随时点上面的阶段标签回去看。这里点某一天的「添加」手动排，或者请研学 Agent 按需求起草一版，再在这里调整。'
        : '点某一天的「添加」手动排，或者请研学 Agent 按需求起草一版，再在这里调整。'}
    </Empty>}
  </section>
}

const toForm = (item: ItineraryItem): Record<string, string> => Object.fromEntries(TEXT_KEYS.map(key => [key, item[key] ?? '']))
/** 新增时默认接在当天最后一项之后。 */
const nextStart = (items: ItineraryItem[]) => items.length ? items[items.length - 1]!.endAt : '09:00'

const protectedFields = [{ key: 'day', label: '活动日' }, ...FIELDS.filter(f => f.key !== 'kind')]

function CourseProtection({ item }: { item: ItineraryItem }) {
  const manual = protectedFields.filter(f => item.fieldSources?.[f.key] === 'user')
  const unknown = protectedFields.filter(f => !item.fieldSources?.[f.key])
  return <details className="sp-muted">
    <summary>专家修改前需确认{manual.length ? ` · 人工修改 ${manual.length} 项` : ''}{unknown.length ? ` · 来源不明 ${unknown.length} 项` : ''}</summary>
    {manual.length > 0 && <p>人工修改过的字段有{manual.map(f => f.label).join('、')}。</p>}
    {unknown.length > 0 && <p>来源不明的字段有{unknown.map(f => f.label).join('、')}。</p>}
    <p>调整活动日、起止时间、时长、地点、所需资源、名称或风险提示，都需先由你确认。</p>
  </details>
}

function ItemCard({ item, ctx, onEdit }: { item: ItineraryItem; ctx: StudioCtx; onEdit: () => void }) {
  const issues = ctx.issuesFor(item.itemId)
  return <article className={`sp-item${issues.some(i => i.severity === 'blocker') ? ' bad' : ''}`}>
    <div className="sp-item-time"><Clock size={12} />{item.startAt}–{item.endAt}</div>
    <div className="sp-item-main">
      <div className="sp-item-title">
        <Chip tone={item.kind === 'course' ? 'blue' : 'gray'}>{KIND_LABEL[item.kind]}</Chip>
        <b>{item.title}</b>
        {item.source === 'agent' && <Chip tone="gray" title="由研学 Agent 起草">Agent 起草</Chip>}
      </div>
      {item.location && <p className="sp-muted"><MapPin size={12} />{item.location}</p>}
      {item.objective && <p><span className="sp-k">目标</span>{item.objective}</p>}
      {item.activity && <p><span className="sp-k">活动</span>{item.activity}</p>}
      {item.assessment && <p><span className="sp-k">评价</span>{item.assessment}</p>}
      {item.resourceNeeds && <p><span className="sp-k">资源</span>{item.resourceNeeds}</p>}
      {item.risk && <p><span className="sp-k">风险</span>{item.risk}</p>}
      {item.kind === 'course' && <CourseProtection item={item} />}
      <IssueNotes issues={issues} />
    </div>
    <button type="button" className="sp-btn small" onClick={onEdit}>编辑</button>
  </article>
}
