import { createContext, useContext } from 'react'
import type { DeskDoc } from './api.ts'

export type DeskIntent = 'workspace' | 'overview' | 'brief' | 'single' | 'recent' | 'review' | 'delivery'
export interface DeskContextValue {
  proposalRowId?: string
  focus: boolean
  head: React.ReactNode
  doc: DeskDoc
  run(command: string, payload: Record<string, unknown>, revision?: number): Promise<DeskDoc>
  reload(): Promise<void>
  openStudio(): void
  intent: DeskIntent
  setIntent(intent: DeskIntent): void
}
export const DeskContext = createContext<DeskContextValue | null>(null)
export function useDesk() {
  const value = useContext(DeskContext)
  if (!value) throw Error('请先打开项目')
  return value
}
