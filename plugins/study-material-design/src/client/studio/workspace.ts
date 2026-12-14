/**
 * 左栏、画布和右栏共用同一份项目快照。切换时先废弃旧作用域，再取项目：
 * 迟到的接口返回、旧组件回调、延时保存都不能操作新项目。
 */
import { loadState, projectStorage, saveState, type StorageLike, type StudioState } from './store.ts'

export interface ProjectScope {
  epoch: number
  projectId: string | null
  facts: Record<string, unknown> | null
  storage: StorageLike | undefined
  signal: AbortSignal
}
interface Snapshot {
  state: StudioState
  scope: ProjectScope | null
  failed: boolean
}

export function createWorkspaceStore(known: ReadonlySet<string>) {
  const empty = (): Snapshot => ({ state: loadState(undefined, known), scope: null, failed: false })
  let snapshot = empty()
  let epoch = 0
  let active: AbortController | undefined
  let reading: AbortController | undefined
  let saveTimer: ReturnType<typeof setTimeout> | undefined
  const listeners = new Set<() => void>()
  const emit = () => listeners.forEach(fn => fn())
  const flush = () => {
    if (!saveTimer) return
    clearTimeout(saveTimer)
    saveTimer = undefined
    saveState(snapshot.scope?.storage, snapshot.state)
  }
  const reset = () => {
    flush()
    active?.abort()
    snapshot = empty()
  }
  const reload = async (background = false) => {
    if (background && (reading || !snapshot.scope)) return
    reading?.abort()
    const controller = reading = new AbortController()
    if (!background) { reset(); emit() }
    try {
      const r = await fetch('/study/api/workspace', { cache: 'no-store', credentials: 'same-origin', signal: controller.signal })
      if (!r.ok) throw new Error('项目读取失败')
      const data = await r.json()
      if (controller.signal.aborted) return
      const projectId = data?.projectId
      if (projectId !== null && (typeof projectId !== 'string' || !projectId.trim())) throw new Error('项目编号无效')
      if (projectId && data.facts?.projectId && projectId !== data.facts.projectId) throw new Error('项目资料不一致')
      if (background && snapshot.scope?.projectId === projectId) return
      if (background) reset()
      let storage: StorageLike | undefined
      try { storage = projectStorage(window.localStorage, projectId) } catch { /* 浏览器禁用本地存储 */ }
      active = new AbortController()
      const scope = { projectId, facts: projectId ? data.facts ?? null : null, storage, epoch: ++epoch, signal: active.signal }
      snapshot = { state: loadState(storage, known), scope, failed: false }
      emit()
    } catch {
      if (controller.signal.aborted) return
      if (background) reset()
      snapshot = { ...snapshot, failed: true }
      emit()
    } finally {
      if (reading === controller) reading = undefined
    }
  }
  const change = () => { void reload() }
  const check = () => { void reload(true) }
  const subscribe = (fn: () => void) => {
    listeners.add(fn)
    if (listeners.size === 1) {
      window.addEventListener('study:workspace-changed', change)
      window.addEventListener('focus', check)
      window.addEventListener('pagehide', flush)
      change()
    }
    return () => {
      listeners.delete(fn)
      if (!listeners.size) {
        window.removeEventListener('study:workspace-changed', change)
        window.removeEventListener('focus', check)
        window.removeEventListener('pagehide', flush)
        reading?.abort()
        reset()
      }
    }
  }
  const update = (patch: Partial<StudioState>, scope = snapshot.scope) => {
    if (!scope || scope !== snapshot.scope || scope.signal.aborted) return
    snapshot = { ...snapshot, state: { ...snapshot.state, ...patch } }
    clearTimeout(saveTimer)
    saveTimer = setTimeout(flush, 300)
    emit()
  }
  return { subscribe, getSnapshot: () => snapshot, update, retry: change }
}
