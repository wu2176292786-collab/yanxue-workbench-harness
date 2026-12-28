import test from 'node:test'
import assert from 'node:assert/strict'
import {progressOf} from '../src/client/progress.ts'
import type {ExecutionState,CallStatus} from '../src/shared/types.ts'
test('latest task never inherits results from the last expert or upgrades failures into delivery',()=>{
  const task=(status:CallStatus)=>progressOf({turns:[{turn:2,status:'completed'}],calls:[{turn:1,status:'succeeded'},{turn:2,status}]} as ExecutionState)
  assert.equal(progressOf(null).state,'等待发送任务')
  assert.equal(task('awaiting_approval').state,'等待批准')
  assert.equal(task('succeeded').calls.length,1)
  assert.equal(task('succeeded').state,'本轮结束')
  for(const status of ['failed','denied','interrupted'] as const)assert.match(task(status).state,/异常/)
})
