/** Loading / empty / error / forbidden / stale / offline surfaces. */
import type { ReactNode } from 'react'
import { AlertTriangle, CloudOff, Loader2, Lock, RefreshCw } from 'lucide-react'
import type { LoadStatus } from './types.ts'

export function Skeleton({ width, height = 14, radius = 8, className = '' }: {
  width?: number | string
  height?: number
  radius?: number
  className?: string
}) {
  return <span className={`ws-skel ${className}`} style={{ width: width ?? '100%', height, borderRadius: radius }} aria-hidden />
}

export function CardsSkeleton({ count = 4 }: { count?: number }) {
  return <div className="ws-ov-grid" aria-hidden>
    {Array.from({ length: count }, (_, i) => <div className="ws-ov-card ws-ov-skel" key={i}>
      <Skeleton width={44} height={44} radius={14} />
      <div className="ws-ov-text"><Skeleton width="56%" height={12} /><Skeleton width="38%" height={26} radius={9} /></div>
    </div>)}
  </div>
}

export function ListSkeleton({ rows = 3 }: { rows?: number }) {
  return <div className="ws-skel-list" aria-hidden>
    {Array.from({ length: rows }, (_, i) => <div className="ws-skel-row" key={i}>
      <Skeleton width={54} height={44} radius={12} />
      <div className="ws-skel-lines"><Skeleton width="62%" /><Skeleton width="40%" height={11} /></div>
      <Skeleton width={78} height={32} radius={999} />
    </div>)}
  </div>
}

export function EmptyState({ icon, title, description, action }: {
  icon?: ReactNode
  title: string
  description?: string
  action?: ReactNode
}) {
  return <div className="ws-empty" role="status">
    <span className="ws-empty-ic" aria-hidden>{icon ?? <Loader2 size={18} />}</span>
    <b>{title}</b>
    {description && <span>{description}</span>}
    {action && <div className="ws-empty-act">{action}</div>}
  </div>
}

/** Covers the hard failure states. Offline/stale keep data and use StaleBanner. */
export function DataFailure({ status, message, onRetry, subject = '工作台' }: {
  status: LoadStatus
  message: string
  onRetry: () => void
  /** 被读取的对象，用于文案，例如「工作台」「团队协作」。 */
  subject?: string
}) {
  const forbidden = status === 'forbidden'
  const expired = status === 'expired'
  const locked = forbidden || expired
  const title = expired ? '登录状态已过期' : forbidden ? `没有权限查看${subject}数据` : `${subject}数据暂时不可用`
  const body = expired
    ? `当前登录已失效，请重新登录后再查看${subject}数据。`
    : forbidden ? `当前登录状态没有访问${subject}的权限，请确认登录账号或空间。` : message || '请求失败，请稍后重试。'
  return <div className={`ws-fail${locked ? ' is-locked' : ''}`} role="alert">
    <span className="ws-fail-ic" aria-hidden>{locked ? <Lock size={18} /> : <AlertTriangle size={18} />}</span>
    <div>
      <b>{title}</b>
      <p>{body}</p>
    </div>
    <button
      type="button"
      className="ws-btn ws-btn-ghost"
      onClick={expired ? () => window.location.reload() : onRetry}
      disabled={forbidden}
    >
      <RefreshCw size={14} aria-hidden />{expired ? '重新登录' : '重试'}
    </button>
  </div>
}

/**
 * Non-blocking banner shown above still-visible data when a refresh fails.
 * `offline` retries automatically; `stale` marks the data as older than the
 * last successful refresh.
 */
export function StaleBanner({ status, lastSuccessAt, onRetry }: {
  status: LoadStatus
  lastSuccessAt: number | null
  onRetry: () => void
}) {
  if (status !== 'offline' && status !== 'stale') return null
  const offline = status === 'offline'
  const age = lastSuccessAt === null ? '' : Math.max(0, Math.round((Date.now() - lastSuccessAt) / 60_000))
  return <div className={`ws-banner${offline ? ' is-offline' : ''}`} role="status">
    <span className="ws-banner-ic" aria-hidden>{offline ? <CloudOff size={15} /> : <AlertTriangle size={15} />}</span>
    <span>
      {offline
        ? '与研学数据服务的连接已断开，正在自动重连；下面是上次成功读取的数据。'
        : `数据刷新失败${age ? `，显示的是约 ${age} 分钟前的数据` : '，显示的是上次成功读取的数据'}。`}
    </span>
    <button type="button" className="ws-banner-act" onClick={onRetry}>立即重试</button>
  </div>
}
