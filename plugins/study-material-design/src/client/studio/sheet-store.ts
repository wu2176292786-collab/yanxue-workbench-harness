/**
 * 物料清单在界面里的共享状态：左栏的清单和右栏的生成面板看的是同一份，
 * 并记着「当前打开的是清单上的哪一行」。数据以后端为准，这里只缓存最近一次读到的。
 */
import { getSheet, type Fetch, type Sheet, type SheetItem } from './sheet-api.ts'

export interface SheetSnapshot {
  projectId: string | null
  sheet: Sheet | null
  loading: boolean
  error: string | null
  /** 表单当前对应清单上的哪一行；null = 表单内容不属于清单。 */
  activeRowId: string | null
  /** 只在打开表单或当前编辑保存成功时更新，后台刷新不能替换。 */
  openedRevision: number | null
}

export function createSheetStore(fetchImpl?: Fetch) {
  let snapshot: SheetSnapshot = { projectId: null, sheet: null, loading: false, error: null, activeRowId: null, openedRevision: null }
  let reading: AbortController | undefined
  const listeners = new Set<() => void>()
  const set = (patch: Partial<SheetSnapshot>) => { snapshot = { ...snapshot, ...patch }; listeners.forEach(fn => fn()) }

  const load = async (projectId: string | null) => {
    reading?.abort()
    if (!projectId) { set({ projectId: null, sheet: null, loading: false, error: null, activeRowId: null, openedRevision: null }); return }
    const controller = reading = new AbortController()
    const switched = projectId !== snapshot.projectId
    set({ projectId, loading: true, error: null, ...(switched ? { sheet: null, activeRowId: null, openedRevision: null } : {}) })
    try {
      const sheet = await getSheet(projectId, controller.signal, fetchImpl)
      if (controller.signal.aborted) return
      if (sheet.projectId !== projectId) throw Error('清单项目不匹配')
      // 打开的那一行被删了：表单内容不再属于清单。
      const stillThere = snapshot.activeRowId !== null && sheet.items.some(item => item.rowId === snapshot.activeRowId)
      set({ sheet, loading: false, ...(stillThere ? {} : { activeRowId: null, openedRevision: null }) })
    } catch (error) {
      if (controller.signal.aborted) return
      set({ loading: false, error: (error as Error).message })
    }
  }

  /**
   * 静默重读：助手在对话里改了清单，界面几秒内跟上。不显示「正在读取」、读失败不报错（下一轮再试），
   * 内容没变就什么都不动，所以不会闪、不会打断正在进行的操作。
   */
  let refreshing = false
  const refresh = async () => {
    const projectId = snapshot.projectId
    if (!projectId || refreshing || snapshot.loading) return
    refreshing = true
    try {
      const sheet = await getSheet(projectId, undefined, fetchImpl)
      if (snapshot.projectId !== projectId || snapshot.loading || sheet.projectId !== projectId) return
      if (JSON.stringify(sheet) === JSON.stringify(snapshot.sheet)) return
      const stillThere = snapshot.activeRowId !== null && sheet.items.some(item => item.rowId === snapshot.activeRowId)
      set({ sheet, error: null, ...(stillThere ? {} : { activeRowId: null, openedRevision: null }) })
    } catch { /* 下一轮再试 */ } finally { refreshing = false }
  }

  /** 后端刚返回了这一行的最新内容：直接换掉，不用整张重读。 */
  const put = (projectId: string, item: SheetItem, previousRevision?: number) => {
    if (!snapshot.sheet || projectId !== snapshot.projectId) return
    const before = snapshot.sheet.items.find(i => i.rowId === item.rowId)
    if (!before || (before.revision ?? 0) > (item.revision ?? 0)) return
    const isCurrentEdit = snapshot.activeRowId === item.rowId && previousRevision === snapshot.openedRevision
    set({
      sheet: { ...snapshot.sheet, items: snapshot.sheet.items.map(i => i.rowId === item.rowId ? item : i) },
      ...(isCurrentEdit ? { openedRevision: item.revision ?? null } : {}),
    })
  }

  return {
    subscribe: (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn) } },
    getSnapshot: () => snapshot,
    load,
    reload: () => load(snapshot.projectId),
    refresh,
    put,
    replace: (sheet: Sheet) => { if (sheet.projectId === snapshot.projectId) set({ sheet }) },
    open: (rowId: string | null) => set({
      activeRowId: rowId,
      openedRevision: snapshot.sheet?.items.find(i => i.rowId === rowId)?.revision ?? null,
    }),
    active: (): SheetItem | null => snapshot.sheet?.items.find(item => item.rowId === snapshot.activeRowId) ?? null,
  }
}
export type SheetStore = ReturnType<typeof createSheetStore>
