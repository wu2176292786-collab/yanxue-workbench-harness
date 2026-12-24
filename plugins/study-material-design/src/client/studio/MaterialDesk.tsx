import { DeskEntry } from '../desk/DeskEntry.tsx'
import { useSyncExternalStore, type ComponentType } from 'react'
import { currentStudySession } from '../session-focus.ts'

const SEAT = 'sidebar.right.pane.tab'
const STUDIO_KEY = 'dsh-image-gen/studio'

interface StudioEntry {
  options: { key?: string }
  component: ComponentType<StudioProps>
  inject?: () => Record<string, unknown>
}
interface StudioSlots {
  entriesOfSlot(name: string): readonly StudioEntry[]
  subscribe(name: string, listener: () => void): () => void
}

// 取原工作台的组件及其依赖，跟随插件加载和卸载，不复制生成流程或跨页面缓存组件。
export function studioSource(slots: StudioSlots) {
  return {
    subscribe: (notify: () => void) => slots.subscribe(SEAT, notify),
    getSnapshot: () => slots.entriesOfSlot(SEAT).find(entry => entry.options.key === STUDIO_KEY),
  }
}

type ListHook = <T>(select: (state: unknown) => T) => T
interface StudioProps {
  sessionId?: string
  useSessions: ListHook
  useWorkspaces?: ListHook
}
interface DeskProps {
  studio: ReturnType<typeof studioSource>
  useSessionList: ListHook
  useWorkspaceList?: ListHook
  select: (panel: string | null) => void
}

export function MaterialDesk({ studio, useSessionList, useWorkspaceList, select }: DeskProps) {
  const entry = useSyncExternalStore(studio.subscribe, studio.getSnapshot)
  if (!entry) return <section className="st-desk-unavailable" role="status">
    <h2>物料设计台暂时无法打开</h2>
    <p>请稍后重试，或返回研学 Agent 继续工作。</p>
    <button type="button" onClick={() => select(null)}>返回研学 Agent</button>
  </section>
  const Studio = entry.component
  return <DeskEntry select={select}><section className="st-material-desk" aria-label="物料设计台">
    <Studio {...entry.inject?.()} sessionId={currentStudySession()} useSessions={useSessionList} useWorkspaces={useWorkspaceList} />
  </section></DeskEntry>
}
