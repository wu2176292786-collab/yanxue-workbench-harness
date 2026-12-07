/** 小组件：雷达图标、命中原因、弹层菜单、轻提示。 */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { AlertCircle, CheckCircle2, MoreHorizontal } from 'lucide-react'
import type { MatchReason } from './api.ts'

export function RadarGlyph({ size = 28 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 32 32" fill="none" aria-hidden>
    <circle cx="16" cy="16" r="12.5" stroke="currentColor" strokeWidth="1.8" opacity=".35" />
    <circle cx="16" cy="16" r="8" stroke="currentColor" strokeWidth="1.8" opacity=".6" />
    <circle cx="16" cy="16" r="3.2" fill="currentColor" />
    <path d="M16 16 25 7" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    <circle cx="22.5" cy="11" r="1.6" fill="currentColor" />
  </svg>
}

/** 只展示规则比对得到的事实；没有 AI 分数。预算/截止未公布时提示待核实。 */
export function ReasonList({ reason, budgetCny }: { reason: Partial<MatchReason> | null; budgetCny: number | null }) {
  const lines: Array<{ text: string; warn?: boolean }> = []
  if (reason?.keywords?.length) lines.push({ text: `命中关键词：${reason.keywords.slice(0, 3).join('、')}` })
  if (reason?.region) lines.push({ text: `服务地区符合：${reason.region}` })
  if (reason?.budget === 'in_range') lines.push({ text: '预算在设定范围内' })
  if (reason?.budget === 'unknown' || (reason?.budget === undefined && budgetCny === null)) lines.push({ text: '预算未公布，待核实', warn: true })
  if (reason?.deadline === 'unknown') lines.push({ text: '截止日期未公布，待核实', warn: true })
  if (lines.length === 0) lines.push({ text: '来自收藏' })
  return <div className="rd-reasons">{lines.slice(0, 3).map(l => <span key={l.text} className={l.warn ? 'warn' : ''}>
    {l.warn ? <AlertCircle size={13} /> : <CheckCircle2 size={13} />}{l.text}</span>)}</div>
}

export function Menu({ items }: { items: Array<{ label: string; onClick: () => void; danger?: boolean; disabled?: boolean } | false> }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const onDown = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false) }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('pointerdown', onDown); document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('pointerdown', onDown); document.removeEventListener('keydown', onKey) }
  }, [open])
  return <div className="rd-menu-wrap" ref={ref}>
    <button type="button" className="rd-iconbtn" aria-label="更多操作" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(o => !o)}><MoreHorizontal size={18} /></button>
    {open && <div className="rd-menu" role="menu">{items.filter(Boolean).map(item => item && <button key={item.label} type="button" role="menuitem" disabled={item.disabled}
      className={item.danger ? 'danger' : ''} onClick={() => { setOpen(false); item.onClick() }}>{item.label}</button>)}</div>}
  </div>
}

let toastTimer: ReturnType<typeof setTimeout> | undefined
export function useToast(): [ReactNode, (text: string) => void] {
  const [text, setText] = useState('')
  const show = (next: string) => {
    setText(next)
    if (toastTimer) clearTimeout(toastTimer)
    toastTimer = setTimeout(() => setText(''), 2600)
  }
  return [text ? <div className="rd-toast" role="status">{text}</div> : null, show]
}
