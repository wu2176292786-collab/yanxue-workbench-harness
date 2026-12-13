import test from 'node:test'
import assert from 'node:assert/strict'
import { hideSessionPanel } from '../src/client/session-panel.ts'

for (const [hidden, pinned] of [['1', 'true'], ['1', 'false'], [null, 'true'], [null, null]]) {
  test(`会话面板隐藏 hidden=${hidden} pinned=${pinned}，重复执行不影响其他偏好`, () => {
    const state = new Map([['projectPanel', 'closed']])
    if (hidden) state.set('study.sessionPanel.hidden', hidden)
    if (pinned) state.set('dsh.sessionPanel.pinned', pinned)
    const storage = {
      getItem: (key: string) => state.get(key) ?? null,
      setItem: (key: string, value: string) => { state.set(key, value) },
      removeItem: (key: string) => { state.delete(key) },
    }
    hideSessionPanel(storage)
    hideSessionPanel(storage)
    assert.deepEqual(Object.fromEntries(state), {
      projectPanel: 'closed', 'dsh.sessionPanel.pinned': 'false',
    })
  })
}
