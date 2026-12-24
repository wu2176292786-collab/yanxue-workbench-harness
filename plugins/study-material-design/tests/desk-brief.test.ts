import assert from 'node:assert/strict'
import { test } from 'node:test'
import { requestDesk, takeDeskTarget, OPEN_DESK } from '../src/client/desk/entry.ts'

test('助手提议只读取项目与清单定位一次，缺少项目时不落到当前项目', () => {
  const rowId = 'pm_123456789012345678'
  requestDesk(new CustomEvent(OPEN_DESK, { detail: {projectId:'p_A',rowId,command:'saveBrief',quantity:5} }))
  assert.deepEqual(takeDeskTarget(), {projectId:'p_A',rowId})
  assert.equal(takeDeskTarget(), undefined)
  requestDesk(new CustomEvent(OPEN_DESK, { detail: {rowId} }))
  assert.equal(takeDeskTarget()?.projectId, '')
})
