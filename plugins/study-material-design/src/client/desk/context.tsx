import { createContext, useContext } from 'react'
import type { DeskDoc } from './api.ts'

export type DeskIntent = 'home' | 'overview' | 'add' | 'brief' | 'single' | 'recent' | 'delivery' | 'assistant'
export interface DeskContextValue {
  proposalRowId?: string
  doc: DeskDoc
  run(command: string, payload: Record<string, unknown>, revision?: number): Promise<DeskDoc>
  reload(): Promise<void>
  openStudio(): void
  pickedFormat?: string
  intent: DeskIntent
  setIntent(intent: DeskIntent): void
}
export const DeskContext = createContext<DeskContextValue | null>(null)
export function useDesk() {
  const value = useContext(DeskContext)
  if (!value) throw Error('请先打开项目')
  return value
}
