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

/** 页头插画：卫星接收站（纯 SVG，无外部资源）。 */
export function SatelliteDish() {
  return <svg width="190" height="150" viewBox="0 0 190 150" fill="none" aria-hidden className="rd-hero-art">
    <defs>
      <linearGradient id="sd-dish" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stopColor="#EAF3FF" /><stop offset="1" stopColor="#9CC2F2" />
      </linearGradient>
      <linearGradient id="sd-mast" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stopColor="#C9DEF8" /><stop offset="1" stopColor="#7EA9E4" />
      </linearGradient>
      <radialGradient id="sd-glow" cx=".5" cy=".5" r=".5">
        <stop offset="0" stopColor="#BFE0FF" stopOpacity=".85" /><stop offset="1" stopColor="#BFE0FF" stopOpacity="0" />
      </radialGradient>
    </defs>
    <circle cx="112" cy="62" r="58" fill="url(#sd-glow)" />
    {/* 信号波 */}
    <path d="M112 34a28 28 0 0 1 28 28" stroke="#D6E9FF" strokeWidth="3.5" strokeLinecap="round" opacity=".9" />
    <path d="M112 20a42 42 0 0 1 42 42" stroke="#C2DEFF" strokeWidth="3.5" strokeLinecap="round" opacity=".6" />
    <path d="M112 6a56 56 0 0 1 56 56" stroke="#AFD4FF" strokeWidth="3.5" strokeLinecap="round" opacity=".38" />
    {/* 支柱与底座 */}
    <rect x="66" y="92" width="10" height="34" rx="4" fill="url(#sd-mast)" />
    <rect x="44" y="122" width="54" height="10" rx="5" fill="#8FB4E8" />
    {/* 碟面（旋转的椭圆） */}
    <g transform="rotate(-32 84 66)">
      <ellipse cx="84" cy="66" rx="40" ry="26" fill="url(#sd-dish)" />
      <ellipse cx="84" cy="66" rx="40" ry="26" stroke="#FFFFFF" strokeWidth="2" opacity=".7" />
      <ellipse cx="84" cy="66" rx="26" ry="15" stroke="#FFFFFF" strokeWidth="1.6" opacity=".45" fill="none" />
    </g>
    {/* 馈源杆与馈源头 */}
    <line x1="88" y1="62" x2="112" y2="40" stroke="#C9DEF8" strokeWidth="4" strokeLinecap="round" />
    <circle cx="112" cy="40" r="6" fill="#EAF3FF" stroke="#9CC2F2" strokeWidth="2" />
    <circle cx="112" cy="40" r="2.4" fill="#6A9BE0" />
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
