/** 通用小组件：加载、错误（含版本冲突刷新）、空状态、弹窗、抽屉、二次确认、轻提示、表单字段。 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { AlertCircle, RefreshCw, X } from 'lucide-react'
import { CtxError, errText, isConflict } from './api.ts'

export function useLoad<T>(load: () => Promise<T>, deps: unknown[]) {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState<unknown>(null)
  const [loading, setLoading] = useState(true)
  const seq = useRef(0)
  const reload = useCallback(async () => {
    const id = ++seq.current
    setLoading(true)
    try {
      const next = await load()
      if (id === seq.current) { setData(next); setError(null) }
    } catch (e) {
      if (id === seq.current) setError(e)
    } finally {
      if (id === seq.current) setLoading(false)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps)
  useEffect(() => { void reload() }, [reload])
  return { data, error, loading, reload, setData }
}

/** 失败提示：显示后端的说明；版本冲突时给「刷新」；权限不足时说明找管理员。 */
export function ErrorBox({ error, onRetry, onRefresh }: { error: unknown; onRetry?: () => void; onRefresh?: () => void }) {
  if (!error) return null
  const conflict = isConflict(error)
  const forbidden = error instanceof CtxError && error.status === 403
  return <div className={`cx-alert${conflict ? ' warn' : ''}`} role="alert">
    <AlertCircle size={16} />
    <div className="cx-alert-body">
      {errText(error)}
      {forbidden && <div className="cx-sub">企业空间的资料只有本企业有权限的成员可以修改。</div>}
    </div>
    {conflict && onRefresh && <button type="button" className="cx-btn small" onClick={onRefresh}><RefreshCw size={13} />刷新</button>}
    {!conflict && onRetry && <button type="button" className="cx-btn small" onClick={onRetry}><RefreshCw size={13} />重试</button>}
  </div>
}

export function Skeleton({ rows = 5 }: { rows?: number }) {
  return <div className="cx-skeletons" aria-busy="true" aria-label="正在加载">
    {Array.from({ length: rows }, (_, i) => <div key={i} className="cx-skeleton" style={{ width: `${92 - (i % 3) * 14}%` }} />)}
  </div>
}

export function Empty({ icon, title, text, children }: { icon: ReactNode; title: string; text?: ReactNode; children?: ReactNode }) {
  return <div className="cx-empty">
    <div className="cx-empty-ic">{icon}</div>
    <h3>{title}</h3>
    {text && <p>{text}</p>}
    {children && <div className="cx-empty-actions">{children}</div>}
  </div>
}

function useEscape(onClose: () => void) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])
}

/** 遮罩一律 portal 到 body：研学外壳的容器带 backdrop-filter/container-type，
 *  就地渲染的 fixed 遮罩会被祖先层叠上下文俘获，外壳顶栏（z-index:30）穿透遮罩。 */
function layer(children: ReactNode) {
  return createPortal(children, document.body)
}

export function Modal({ title, sub, size, onClose, foot, children }: { title: ReactNode; sub?: ReactNode; size?: 'wide' | 'narrow'; onClose: () => void; foot?: ReactNode; children: ReactNode }) {
  useEscape(onClose)
  return layer(<div className="cx-layer center" onMouseDown={e => { if (e.target === e.currentTarget) onClose() }}>
    <div className={`cx-modal${size ? ` ${size}` : ''}`} role="dialog" aria-modal="true" aria-label={typeof title === 'string' ? title : undefined}>
      <div className="cx-pane-head">
        <div><h2>{title}</h2>{sub && <div className="cx-sub">{sub}</div>}</div>
        <span className="cx-spacer" />
        <button type="button" className="cx-iconbtn" aria-label="关闭" onClick={onClose}><X size={18} /></button>
      </div>
      <div className="cx-pane-body">{children}</div>
      {foot && <div className="cx-pane-foot">{foot}</div>}
    </div>
  </div>)
}

export function Drawer({ title, sub, onClose, foot, children }: { title: ReactNode; sub?: ReactNode; onClose: () => void; foot?: ReactNode; children: ReactNode }) {
  useEscape(onClose)
  return layer(<div className="cx-layer" onMouseDown={e => { if (e.target === e.currentTarget) onClose() }}>
    <aside className="cx-drawer" role="dialog" aria-modal="true" aria-label={typeof title === 'string' ? title : undefined}>
      <div className="cx-pane-head">
        <div><h2>{title}</h2>{sub && <div className="cx-sub">{sub}</div>}</div>
        <span className="cx-spacer" />
        <button type="button" className="cx-iconbtn" aria-label="关闭" onClick={onClose}><X size={18} /></button>
      </div>
      <div className="cx-pane-body">{children}</div>
      {foot && <div className="cx-pane-foot">{foot}</div>}
    </aside>
  </div>)
}

/** 二次确认：确认按钮执行异步操作，失败时就地显示原因。 */
export function Confirm({ title, text, okText = '确认', danger, onOk, onClose, onRefresh }: {
  title: string; text: ReactNode; okText?: string; danger?: boolean; onOk: () => Promise<void>; onClose: () => void; onRefresh?: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const run = async () => {
    setBusy(true); setError(null)
    try { await onOk(); onClose() } catch (e) { setError(e) } finally { setBusy(false) }
  }
  return <Modal title={title} size="narrow" onClose={onClose} foot={<>
    <button type="button" className="cx-btn" onClick={onClose}>取消</button>
    <button type="button" className={`cx-btn ${danger ? 'danger' : 'primary'}`} disabled={busy} onClick={run}>{busy ? '处理中…' : okText}</button>
  </>}>
    <div className="cx-note" style={{ fontSize: 13.5 }}>{text}</div>
    <ErrorBox error={error} onRefresh={onRefresh ? () => { onRefresh(); onClose() } : undefined} />
  </Modal>
}

let toastTimer: ReturnType<typeof setTimeout> | undefined
export function useToast(): [ReactNode, (text: string) => void] {
  const [text, setText] = useState('')
  const show = useCallback((next: string) => {
    setText(next)
    if (toastTimer) clearTimeout(toastTimer)
    toastTimer = setTimeout(() => setText(''), 2600)
  }, [])
  return [text ? <div className="cx-toast" role="status">{text}</div> : null, show]
}

export function Field({ label, required, hint, full, children }: { label: string; required?: boolean; hint?: ReactNode; full?: boolean; children: ReactNode }) {
  return <div className={`cx-field${full ? ' full' : ''}`}>
    <label>{label}{required && <i>*</i>}</label>
    {children}
    {hint && <small>{hint}</small>}
  </div>
}

export function Tag({ tone = 'gray', children }: { tone?: 'red' | 'blue' | 'violet' | 'orange' | 'green' | 'gray'; children: ReactNode }) {
  return <span className={`cx-tag ${tone}`}>{children}</span>
}

/** 文本输入：空字符串在提交时转成 null。 */
export const orNull = (text: string): string | null => (text.trim() ? text.trim() : null)
