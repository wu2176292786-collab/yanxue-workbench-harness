import test from 'node:test'
import assert from 'node:assert/strict'
import { restoreSessionPanel } from '../src/client/session-panel.ts'

for (const [hidden, pinned] of [['1', 'false'], ['1', 'true'], [null, 'false'], [null, null]]) {
  test(`会话面板迁移 hidden=${hidden} pinned=${pinned}，重复执行不影响其他偏好`, () => {
    const state = new Map([['projectPanel', 'closed']])
    if (hidden) state.set('study.sessionPanel.hidden', hidden)
    if (pinned) state.set('dsh.sessionPanel.pinned', pinned)
    const storage = {
      getItem: (key: string) => state.get(key) ?? null,
      setItem: (key: string, value: string) => { state.set(key, value) },
      removeItem: (key: string) => { state.delete(key) },
    }
    restoreSessionPanel(storage)
    restoreSessionPanel(storage)
    assert.deepEqual(Object.fromEntries(state), {
      projectPanel: 'closed', ...(pinned ? { 'dsh.sessionPanel.pinned': 'true' } : {}),
    })
  })
}
