/** Data access for the workspace. Rendering components never fetch by themselves. */
import { useCallback, useEffect, useRef, useState } from 'react'
import { ApiError, ApiUnreachable, request } from '../pages/api.ts'
import { api } from '../ui.tsx'
import type { LoadStatus, MaterialCounts, OverviewState, WorkspaceOverview, WorkspaceStage } from './types.ts'

const OVERVIEW_PATH = '/api/workspace/overview'
const REFRESH_MS = 30_000
const RETRY_MS = 5_000

function messageOf(err: unknown): string {
  if (err instanceof ApiError) {
    // 5xx 的 body 可能是代理层的技术错误（fetch failed 等），不直接展示给运营人员。
    if (err.status >= 500) return '工作台数据服务暂时不可用，请稍后重试。'
    return err.message
  }
  if (err instanceof ApiUnreachable) return '无法连接研学数据服务，请检查网络后重试。'
  return '工作台数据暂时不可用，请稍后重试。'
}

/**
 * Overview polling hook.
 *
 * States: loading → ready | error | forbidden. Once data has been seen, a
 * failed refresh keeps the last data visible as `offline` (network) or `stale`
 * (HTTP failure) and retries, so the page never flashes back to skeletons.
 */
export function useOverview(): OverviewState {
  const [status, setStatus] = useState<LoadStatus>('loading')
  const [data, setData] = useState<WorkspaceOverview | null>(null)
  const [error, setError] = useState('')
  const [lastSuccessAt, setLastSuccessAt] = useState<number | null>(null)
  const dataRef = useRef<WorkspaceOverview | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const alive = useRef(true)
  const requestSeq = useRef(0)

  const clearTimer = () => {
    if (timer.current !== null) { clearTimeout(timer.current); timer.current = null }
  }

  const schedule = useCallback((delay: number) => {
    clearTimer()
    timer.current = setTimeout(() => { void load('refresh') }, delay)
  }, [])

  const load = useCallback(async (kind: 'initial' | 'refresh') => {
    const my = ++requestSeq.current
    if (kind === 'initial' && dataRef.current === null) setStatus('loading')
    try {
      const next = await request<WorkspaceOverview>(OVERVIEW_PATH)
      if (!alive.current || my !== requestSeq.current) return
      dataRef.current = next
      setData(next)
      setLastSuccessAt(Date.now())
      setError('')
      setStatus('ready')
      schedule(REFRESH_MS)
    } catch (err) {
      if (!alive.current || my !== requestSeq.current) return
      const message = messageOf(err)
      setError(message)
      if (err instanceof ApiError && err.status === 401) {
        setStatus('expired')
        schedule(REFRESH_MS)
        return
      }
      if (err instanceof ApiError && err.status === 403) {
        setStatus('forbidden')
        schedule(REFRESH_MS)
        return
      }
      if (dataRef.current === null) {
        setStatus('error')
        schedule(RETRY_MS)
        return
      }
      setStatus(err instanceof ApiUnreachable ? 'offline' : 'stale')
      schedule(RETRY_MS)
    }
  }, [schedule])

  useEffect(() => {
    alive.current = true
    void load('initial')
    const onOnline = () => { void load('refresh') }
    const onVisible = () => { if (document.visibilityState === 'visible') void load('refresh') }
    window.addEventListener('online', onOnline)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      alive.current = false
      clearTimer()
      window.removeEventListener('online', onOnline)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [load])

  const reload = useCallback(() => { void load(dataRef.current === null ? 'initial' : 'refresh') }, [load])
  return { status, data, error, lastSuccessAt, reload }
}

/** Live plugin capability check so quick actions never point at a missing plugin. */
export interface PluginCaps {
  loaded: boolean
  agent: boolean
  templates: boolean
  imagegen: boolean
  manual: boolean
  schedule: boolean
  tools: boolean
}

export function usePluginCaps(): PluginCaps {
  const [names, setNames] = useState<Set<string> | null>(null)
  useEffect(() => {
    let stopped = false
    api<{ plugins: { name: string }[] }>('plugins')
      .then(r => { if (!stopped) setNames(new Set(r.plugins.map(p => p.name))) })
      .catch(() => { if (!stopped) setNames(new Set()) })
    return () => { stopped = true }
  }, [])
  return {
    loaded: names !== null,
    agent: true,
    templates: names === null ? true : names.has('dsh-study-material-design'),
    imagegen: names === null ? true : names.has('dsh-image-gen'),
    manual: names === null ? true : names.has('dsh-study-manual'),
    // 排期还没有插件提供能力；保持明确置灰，不伪装成可用入口。
    schedule: false,
    tools: true,
  }
}

const STAR_KEY = '{{SECRET_v9g4x1lq}}'

function readStars(): string[] {
  try {
    const raw = window.localStorage.getItem(STAR_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw) as unknown
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : []
  } catch {
    return []
  }
}

/** Stars live in this browser only; they are real user state, not seeded data. */
export function useStarredProjects(): { starred: Set<string>; toggle: (projectId: string) => void } {
  const [ids, setIds] = useState<string[]>(() => readStars())
  const toggle = useCallback((projectId: string) => {
    setIds(prev => {
      const next = prev.includes(projectId) ? prev.filter(id => id !== projectId) : [...prev, projectId]
      try { window.localStorage.setItem(STAR_KEY, JSON.stringify(next)) } catch { /* private mode */ }
      return next
    })
  }, [])
  return { starred: new Set(ids), toggle }
}

// ---- formatting helpers -------------------------------------------------------------

export function relTime(at: number): string {
  const diff = Math.max(0, Date.now() - at)
  if (diff < 60_000) return '刚刚'
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`
  if (diff < 7 * 86_400_000) return `${Math.floor(diff / 86_400_000)} 天前`
  const d = new Date(at)
  return `${d.getMonth() + 1} 月 ${d.getDate()} 日`
}

export function shortDate(iso: string | null): string {
  if (!iso) return '日期待定'
  const [y, m, d] = iso.split('-').map(Number)
  if (!y || !m || !d) return iso
  return `${m} 月 ${d} 日`
}

export function dateRange(start: string | null, end: string | null): string {
  if (!start) return '日期待定'
  if (!end || end === start) return shortDate(start)
  return `${shortDate(start)} – ${shortDate(end)}`
}

export const STAGE_LABEL: Record<WorkspaceStage, string> = {
  plan: '方案阶段',
  material: '物料阶段',
  executing: '执行中',
  done: '已完成',
  archived: '已归档',
}

export function progressOf(counts: MaterialCounts): number | null {
  if (!counts.total) return null
  return Math.round((counts.done / counts.total) * 100)
}

export function todayIso(): string {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export function isoOfDate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
