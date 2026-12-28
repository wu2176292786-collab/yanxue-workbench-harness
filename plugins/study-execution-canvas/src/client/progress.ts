import type {ExecutionState} from '../shared/types.ts'
export function progressOf(exec:ExecutionState|null|undefined){
  const turn=exec?.turns.at(-1)
  const calls=exec?.calls.filter(c=>c.turn===turn?.turn)??[]
  const waiting=calls.some(c=>c.status==='awaiting_approval')
  const errors=calls.filter(c=>['denied','failed','interrupted'].includes(c.status)).length
  const state=waiting?'等待批准':!turn?'等待发送任务':turn.status==='running'?'执行中':
    turn.status==='failed'?'本轮失败':turn.status==='interrupted'?'本轮中断':errors?'本轮结束，有异常记录':'本轮结束'
  return {turn,calls,state}
}
