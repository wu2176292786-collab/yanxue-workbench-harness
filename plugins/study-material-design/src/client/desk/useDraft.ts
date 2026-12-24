import { useState } from 'react'
import { useDesk } from './context.tsx'
import { current, editable, findAsset, type Design, type DeskItem } from './items.ts'

interface Change { version: number; design: Design }

export function useDraft(item?: DeskItem) {
  const {doc, run} = useDesk()
  const [changes, setChanges] = useState<Record<string, Change>>({})
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const local = item && changes[item.id]
  const version = item && current(item)
  const unavailable = version?.blocked || (local?.design.background && !findAsset(doc, local.design.background))
  const design = unavailable ? undefined : local?.design ?? version?.design
  const disabled = !item || !editable(item) || !doc.access.canWrite || saving || !design
  const update = (next: Design) => {
    if (disabled) return
    setError('')
    setChanges(prev => ({ ...prev, [item.id]: { version: prev[item.id]?.version ?? current(item).version, design: next }}))
  }
  const save = async () => {
    if (disabled) return
    setSaving(true)
    setError('')
    try {
      await run('saveDraft', {itemId:item.id, version:local?.version ?? current(item).version, design})
      setChanges(prev => {
        const copy = {...prev}
        delete copy[item.id]
        return copy
      })
    } catch (err) {
      setError('保存失败，输入仍在本页。' + (err instanceof Error ? err.message : '请重试'))
    } finally {
      setSaving(false)
    }
  }
  return {design, disabled, update, save, saving, error, dirty: !!local, changes, clearError: () => setError('')}
}
export type Draft = ReturnType<typeof useDraft>
