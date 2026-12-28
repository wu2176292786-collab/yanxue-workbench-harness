/** 页面共用的小组件：浮层 / 弹窗 / 菜单 / 下拉 / Toast。样式在 kit.css 里，作用域 data-study-pages。 */
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { Check, Ellipsis } from 'lucide-react'

export function Portal({ children }: { children: ReactNode }) {
  return createPortal(<div data-study-pages="">{children}</div>, document.body)
}

// ---- toast -------------------------------------------------------------------------

export type ToastTone = 'success' | 'error' | 'info'
export interface ToastAction { label: string; run: () => void }
interface ToastItem { id: number; text: string; tone?: ToastTone; action?: ToastAction }
type Listener = (items: ToastItem[]) => void

let items: ToastItem[] = []
let seq = 0
const listeners = new Set<Listener>()
const emit = () => { for (const l of listeners) l(items) }

export function toast(text: string, opts: { tone?: ToastTone; action?: ToastAction } = {}): void {
  const id = ++seq
  items = [...items, { id, text, tone: opts.tone, action: opts.action }]
  emit()
  window.setTimeout(() => { items = items.filter(i => i.id !== id); emit() }, opts.action ? 6000 : 3200)
}

export function ToastHost() {
  const [list, setList] = useState(items)
  useEffect(() => { listeners.add(setList); return () => { listeners.delete(setList) } }, [])
  if (!list.length) return null
  return <Portal>
    <div className="toasts" role="status" aria-live="polite">
      {list.map(t => <div key={t.id} className={`toast${t.tone === 'error' ? ' is-err' : ''}`}>
        <span>{t.text}</span>
        {t.action && <button type="button" className="toast-act" onClick={() => { t.action?.run(); items = items.filter(i => i.id !== t.id); emit() }}>{t.action.label}</button>}
      </div>)}
    </div>
  </Portal>
}

// ---- modal -------------------------------------------------------------------------

const FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]),textarea,select,[tabindex]:not([tabindex="-1"])'

export function Modal({ open, onClose, title, subtitle, children, width = 720 }: {
  open: boolean; onClose: () => void; title?: string; subtitle?: string; children: ReactNode; width?: number
}) {
  const panel = useRef<HTMLDivElement | null>(null)
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  useLayoutEffect(() => {
    if (!open) return
    const first = panel.current?.querySelector<HTMLElement>('[data-autofocus]') ?? panel.current?.querySelector<HTMLElement>(FOCUSABLE)
    first?.focus({ preventScroll: true })
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); closeRef.current() }
      else if (e.key === 'Tab' && panel.current) {
        const els = Array.from(panel.current.querySelectorAll<HTMLElement>(FOCUSABLE))
        if (!els.length) return
        const f = els[0]!, last = els[els.length - 1]!
        if (e.shiftKey && document.activeElement === f) { e.preventDefault(); last.focus() }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); f.focus() }
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [open])
  if (!open) return null
  return <Portal>
    <div className="modal-wrap" onMouseDown={e => { if (e.target === e.currentTarget) onClose() }}>
      <div ref={panel} className="modal" role="dialog" aria-modal="true" aria-label={title} style={{ width }}>
        {title && <div className="modal-h"><div><h3>{title}</h3>{subtitle && <p>{subtitle}</p>}</div>
          <button type="button" className="modal-x" aria-label="关闭" onClick={onClose}>×</button></div>}
        <div className="modal-body">{children}</div>
      </div>
    </div>
  </Portal>
}

// ---- anchored popover --------------------------------------------------------------

function useAnchorBox(anchorRef: RefObject<HTMLElement | null>, open: boolean, align: 'start' | 'end') {
  const [box, setBox] = useState<{ top: number; left: number } | null>(null)
  useLayoutEffect(() => {
    if (!open) { setBox(null); return }
    const update = () => {
      const el = anchorRef.current
      if (!el) return
      const r = el.getBoundingClientRect()
      setBox({ top: r.bottom + 6, left: align === 'end' ? r.right : r.left })
    }
    update()
    window.addEventListener('resize', update)
    window.addEventListener('scroll', update, true)
    return () => { window.removeEventListener('resize', update); window.removeEventListener('scroll', update, true) }
  }, [open, anchorRef, align])
  return box
}

function Dismiss({ anchorRef, onClose }: { anchorRef: RefObject<HTMLElement | null>; onClose: () => void }) {
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement
      // 点锚点自身交给它的 onClick 切换，避免“关掉又立刻打开”。
      if (anchorRef.current?.contains(target)) return
      if (!target.closest('.pop-over')) onClose()
    }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey) }
  }, [onClose])
  return null
}

export function Dropdown({ anchorRef, open, onClose, label, options, value, onSelect }: {
  anchorRef: RefObject<HTMLElement | null>; open: boolean; onClose: () => void; label: string
  options: { value: string; label: string; hint?: string }[]; value: string | null; onSelect: (value: string) => void
}) {
  const box = useAnchorBox(anchorRef, open, 'end')
  if (!open || !box) return null
  return <Portal>
    <Dismiss anchorRef={anchorRef} onClose={onClose} />
    <div className="pop-over dd-pop" style={{ top: box.top, left: box.left, transform: 'translateX(-100%)' }}>
      <div className="pop-title">{label}</div>
      <div role="listbox" aria-label={label} className="dd-list">
        {options.map(o => <div key={o.value} role="option" tabIndex={0} aria-selected={o.value === value} className="dd-opt"
          onClick={() => onSelect(o.value)}
          onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(o.value) } }}>
          <span className="dd-lb">{o.label}</span>
          {o.value === value && <Check size={14} aria-hidden />}
        </div>)}
      </div>
    </div>
  </Portal>
}

export interface MenuItem { key: string; label: string; icon?: ReactNode; danger?: boolean; onSelect: () => void; divider?: boolean }

export function Menu({ anchorRef, open, onClose, items, label }: {
  anchorRef: RefObject<HTMLElement | null>; open: boolean; onClose: () => void; items: MenuItem[]; label: string
}) {
  const box = useAnchorBox(anchorRef, open, 'end')
  if (!open || !box) return null
  return <Portal>
    <Dismiss anchorRef={anchorRef} onClose={onClose} />
    <div className="pop-over menu-pop" style={{ top: box.top, left: box.left, transform: 'translateX(-100%)' }} role="menu" aria-label={label}>
      {items.map(it => <div key={it.key}>
        {it.divider && <div className="menu-div" role="separator" />}
        <button type="button" role="menuitem" className={`menu-item${it.danger ? ' danger' : ''}`}
          onClick={() => { onClose(); it.onSelect() }}>
          {it.icon && <span className="menu-ic" aria-hidden>{it.icon}</span>}{it.label}
        </button>
      </div>)}
    </div>
  </Portal>
}

export const IconDots = () => <Ellipsis width={16} height={16} strokeWidth={2.2} aria-hidden />

/** 页面外壳：白色底 + 可滚动 + 统一内边距。 */
import {GuildBand,guildIds} from '../GuildBand.tsx'
import {inkEnabled} from '../ink.ts'
export function PageFrame({ id, children, select }: { id: string; children: ReactNode; select?:(id:string|null)=>void }) {
  const scene=inkEnabled?guildIds.indexOf(id):-1
  const enter=(i:number)=>i===4?window.dispatchEvent(new CustomEvent('study:ink-guild',{detail:'study-context'})):select?.('study-'+guildIds[i])
  return <div className={scene<0?"study-page-host":"study-page-host guild27 school"+scene} data-study-pages="" data-study-page={id}>
    <div className="study-page-inner">{scene>=0&&<GuildBand key={id} index={scene} go={enter}/>}{children}</div>
    <ToastHost />
  </div>
}
