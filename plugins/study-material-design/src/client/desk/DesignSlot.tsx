import type { DeskDoc } from './api.ts'
import { useDesk } from './context.tsx'

export function hasRecent(_doc: DeskDoc) { return false }

export function DesignSlot() {
  const { intent, openStudio } = useDesk()
  if (intent === 'single') return <button type="button" onClick={openStudio}>去图像工作台试做单件</button>
  return intent === 'overview' && <p>尚无物料</p>
}
