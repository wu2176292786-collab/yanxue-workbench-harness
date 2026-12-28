import {inkEnabled} from '../ink.ts'
import { useEffect, useMemo, useState } from 'react'
import { AlertTriangle, CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react'
import { isoOfDate, todayIso } from './data.ts'
import { EmptyState, Skeleton } from './States.tsx'
import type { LoadStatus, ScheduleRow } from './types.ts'

interface Props {
  status: LoadStatus
  items: ScheduleRow[] | null
  onOpenProject: (projectId: string, name: string) => void
}

const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日']

function startOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate())
}

function addDays(date: Date, days: number): Date {
  const next = new Date(date.getFullYear(), date.getMonth(), date.getDate() + days)
  return next
}

function startOfWeek(date: Date): Date {
  const day = (date.getDay() + 6) % 7
  return addDays(date, -day)
}

function eventsOn(items: ScheduleRow[], iso: string): ScheduleRow[] {
  return items.filter(item => item.start <= iso && iso <= item.end)
}

function eventsBetween(items: ScheduleRow[], from: string, to: string): ScheduleRow[] {
  return items.filter(item => item.start <= to && item.end >= from)
}

function monthLabel(date: Date): string {
  return `${date.getFullYear()} 年 ${date.getMonth() + 1} 月`
}

function dayLabel(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number)
  const date = new Date(y!, m! - 1, d!)
  return `${m} 月 ${d} 日 周${WEEKDAYS[(date.getDay() + 6) % 7]}`
}

export function ProjectCalendar({ status, items, onOpenProject }: Props) {
  const today = todayIso()
  const [view, setView] = useState<'month' | 'week'>('month')
  const [cursor, setCursor] = useState<Date>(() => startOfDay(new Date()))
  const [selected, setSelected] = useState<string>(today)
  const [picked, setPicked] = useState(false)

  const list = items ?? []

  // 首次收到日程时，若有本月未结束的安排，就选中最近的一条，让示例有内容；
  // 用户点过任意日期后不再自动改选择。
  useEffect(() => {
    if (picked || list.length === 0) return
    const month = isoOfDate(cursor).slice(0, 7)
    const inMonth = list
      .filter(item => item.end >= today && item.start.slice(0, 7) <= month && item.end.slice(0, 7) >= month)
      .sort((a, b) => a.start.localeCompare(b.start))
    const next = inMonth[0]
    if (!next) return
    setSelected(next.start < today ? today : next.start)
  }, [list, picked, cursor, today])
  const loading = items === null && status !== 'error' && status !== 'forbidden' && status !== 'expired'
  const failed = items === null && (status === 'error' || status === 'forbidden' || status === 'expired')

  const monthCells = useMemo(() => {
    const first = new Date(cursor.getFullYear(), cursor.getMonth(), 1)
    const gridStart = startOfWeek(first)
    const leading = (first.getDay() + 6) % 7
    const daysInMonth = new Date(cursor.getFullYear(), cursor.getMonth() + 1, 0).getDate()
    const weeks = Math.ceil((leading + daysInMonth) / 7)
    return Array.from({ length: weeks * 7 }, (_, i) => addDays(gridStart, i))
  }, [cursor])

  const weekDays = useMemo(() => Array.from({ length: 7 }, (_, i) => addDays(startOfWeek(cursor), i)), [cursor])

  const agenda = useMemo(() => {
    if (view === 'month') return { from: selected, to: selected, events: eventsOn(list, selected) }
    const from = isoOfDate(weekDays[0]!)
    const to = isoOfDate(weekDays[6]!)
    return { from, to, events: eventsBetween(list, from, to) }
  }, [view, selected, list, weekDays])

  /** 切换视图时以当前选中日期为准，避免周视图与选中日不在同一周。 */
  const showView = (next: 'month' | 'week') => {
    const [y, m, d] = selected.split('-').map(Number)
    setCursor(next === 'week' ? new Date(y!, m! - 1, d!) : new Date(y!, m! - 1, 1))
    setView(next)
  }

  const move = (delta: number) => {
    setCursor(current => view === 'month'
      ? new Date(current.getFullYear(), current.getMonth() + delta, 1)
      : addDays(current, delta * 7))
  }

  const reset = () => {
    const now = startOfDay(new Date())
    setPicked(true)
    setCursor(now)
    setSelected(isoOfDate(now))
  }

  const agendaTitle = view === 'month'
    ? dayLabel(selected)
    : `${dayLabel(agenda.from).replace(/ 周.$/, '')} – ${dayLabel(agenda.to).replace(/ 周.$/, '')}`
  const monthMoving = view === 'month' ? monthLabel(cursor) : `${monthLabel(weekDays[0]!)}`

  return <section className="ws-card ws-panel ws-cal" aria-labelledby="ws-cal-title">
    <header className="ws-panel-head ws-cal-head">
      <span className="ws-panel-ic tone-blue" aria-hidden><CalendarDays size={17} /></span>
      <h2 id="ws-cal-title">{inkEnabled?'项目日历':'项目日程'}</h2>
      <div className="ws-cal-nav">
        <button type="button" className="ws-icon-btn" aria-label="上一段" onClick={() => move(-1)}><ChevronLeft size={15} /></button>
        <button type="button" className="ws-cal-today" onClick={reset}>今天</button>
        <button type="button" className="ws-icon-btn" aria-label="下一段" onClick={() => move(1)}><ChevronRight size={15} /></button>
      </div>
      <div className="ws-seg" role="tablist" aria-label="日历视图">
        <button type="button" role="tab" aria-selected={view === 'month'} className={view === 'month' ? 'on' : ''} onClick={() => showView('month')}>月</button>
        <button type="button" role="tab" aria-selected={view === 'week'} className={view === 'week' ? 'on' : ''} onClick={() => showView('week')}>周</button>
      </div>
    </header>
    <div className="ws-cal-month">{monthMoving}</div>

    {loading && <div className="ws-cal-loading" aria-hidden>
      <Skeleton height={14} /><Skeleton height={130} radius={14} /><Skeleton height={14} /><Skeleton height={14} />
    </div>}

    {failed && <EmptyState
      icon={<AlertTriangle size={18} aria-hidden />}
      title="日程暂时读不到"
      description="工作台数据服务当前不可用，恢复连接后会自动刷新。"
    />}

    {!loading && !failed && <>
      {view === 'month'
        ? <div className="ws-cal-grid" role="grid" aria-label={`${monthMoving} 日历`}>
          <div className="ws-cal-week" role="row">
            {WEEKDAYS.map((day, i) => <span key={day} className={`ws-cal-wd${i >= 5 ? ' is-weekend' : ''}`} role="columnheader">{day}</span>)}
          </div>
          <div className="ws-cal-days" role="rowgroup">
            {monthCells.map(day => {
              const iso = isoOfDate(day)
              const count = eventsOn(list, iso).length
              const outside = day.getMonth() !== cursor.getMonth()
              return <button
                key={iso}
                type="button"
                role="gridcell"
                aria-selected={iso === selected}
                aria-label={`${day.getMonth() + 1} 月 ${day.getDate()} 日${count ? `，${count} 个安排` : ''}`}
                className={`ws-cal-day${outside ? ' is-out' : ''}${iso === today ? ' is-today' : ''}${iso === selected ? ' is-sel' : ''}${count ? ' has-ev' : ''}`}
                onClick={() => { setPicked(true); setSelected(iso) }}
              >
                <span>{day.getDate()}</span>
                {count > 0 && <i className="ws-cal-dot" aria-hidden />}
              </button>
            })}
          </div>
        </div>
        : <div className="ws-cal-weekgrid" role="list" aria-label="本周日程">
          {weekDays.map(day => {
            const iso = isoOfDate(day)
            const events = eventsOn(list, iso)
            return <button
              key={iso}
              type="button"
              className={`ws-cal-wday${iso === today ? ' is-today' : ''}${iso === selected ? ' is-sel' : ''}`}
              onClick={() => { setPicked(true); setSelected(iso) }}
              aria-label={`${day.getMonth() + 1} 月 ${day.getDate()} 日，${events.length} 个安排`}
            >
              <span className="ws-cal-wd-label">周{WEEKDAYS[(day.getDay() + 6) % 7]}</span>
              <b>{day.getDate()}</b>
              <span className={`ws-cal-wcount${events.length ? ' has-ev' : ''}`}>{events.length ? `${events.length} 项` : '—'}</span>
            </button>
          })}
        </div>}

      {list.length === 0 && <p className="ws-cal-none">项目里还没有填写活动日期，日历暂无安排。</p>}

      <div className="ws-agenda">
        <div className="ws-agenda-head">
          <b>{agendaTitle}</b>
          <span>{agenda.events.length ? `${agenda.events.length} 个安排` : '没有安排'}</span>
        </div>
        {agenda.events.length === 0
          ? <p className="ws-agenda-empty">{view === 'month' ? '这一天没有安排。' : '这一周没有安排。'}</p>
          : <ul>
            {agenda.events.map(item => <li key={`${item.projectId}-${item.start}`}>
              <button type="button" className="ws-agenda-row" onClick={() => onOpenProject(item.projectId, item.projectName)}>
                <i className="ws-agenda-dot" aria-hidden />
                <span className="ws-agenda-main">
                  <b>{item.projectName}</b>
                  <small>{item.start === item.end ? '全天活动' : `${item.start.slice(5).replace('-', ' / ')} – ${item.end.slice(5).replace('-', ' / ')}`}{item.assumedYear ? ' · 年份未注明' : ''}</small>
                </span>
                <ChevronRight size={14} aria-hidden />
              </button>
            </li>)}
          </ul>}
      </div>
    </>}

    <p className="ws-panel-note">仅显示项目活动日期；审核/交付期限暂无数据来源。</p>
  </section>
}
