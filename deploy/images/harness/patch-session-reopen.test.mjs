import assert from 'node:assert/strict'
import test from 'node:test'
import { patchSessionReopen } from './patch-session-reopen.mjs'

// 迷你骨架：复刻 alpha.3 压缩产物里 doOpen 的关键片段
const source = `async doOpen(generation){this.openState=\`loading\`;this.openError=null;this.notifier.markDirty();const events=new SessionEventStream(this.remote,this.sessionAddress(),{});this.events=events;try{await events.open(HISTORY_PAGE_OPTIONS);if(generation!==this.openGeneration||this.events!==events)return;this.openState=\`open\`}catch(error){if(generation!==this.openGeneration||this.events!==events)return;if(!(0,_deepseek_ai_dsh_api_gateway_client.isRemoteFailure)(error))throw error;this.events=void 0;this.openState=\`error\`;this.openError=error}finally{if(generation===this.openGeneration)this.notifier.markDirty()}}acceptEventChange(change){switch(change.type){case\`replace\`:return}}`

test('补丁把重试调度挂进失败分支、成功后清零、并定义 scheduleOpenRetry', () => {
  const patched = patchSessionReopen(source)
  assert.equal(patched.split('this.scheduleOpenRetry(generation)').length - 1, 2) // 两个失败分支各一个调用点
  assert.match(patched, /this\.openState=`open`;this\.openRetries=0\}catch/)
  assert.match(patched, /\}scheduleOpenRetry\(generation\)\{const count=/) // 方法定义
  // 非 RemoteFailure 仍然 rethrow（不吞错），但先排了重试
  assert.match(patched, /if\(!isRemote\)throw error/)
  // RemoteFailure 路径保持原来的 error 状态语义
  assert.match(patched, /this\.events=void 0;this\.openState=`error`;this\.openError=error;this\.scheduleOpenRetry\(generation\)/)
})

function makeRetryHarness(patched) {
  const body = patched.split('scheduleOpenRetry(generation){')[1]?.split('}acceptEventChange')[0]
  assert.ok(body, 'method extractable')
  const fn = new Function('generation', body)
  const timeouts = []
  const realSetTimeout = globalThis.setTimeout
  globalThis.setTimeout = (cb, delay) => { timeouts.push({ cb, delay }); return timeouts.length }
  const opened = []
  const session = {
    openRetries: 0, openGeneration: 7, openState: 'error',
    open: () => { opened.push(1); return Promise.resolve() },
  }
  const fire = () => timeouts.splice(0).forEach(t => t.cb())
  const restore = () => { globalThis.setTimeout = realSetTimeout }
  return { fn, session, timeouts, opened, fire, restore }
}

test('error 状态且代次一致时按指数退避重试 open()，最多 6 次', () => {
  const patched = patchSessionReopen(source)
  const { fn, session, timeouts, opened, fire, restore } = makeRetryHarness(patched)
  try {
    const delays = []
    for (let i = 0; i < 8; i++) {
      const before = timeouts.length
      fn.call(session, 7)
      if (timeouts.length > before) delays.push(timeouts.at(-1).delay)
    }
    assert.deepEqual(delays, [1000, 2000, 4000, 8000, 16000, 32000])
    assert.equal(session.openRetries, 6)
    assert.equal(timeouts.length, 6)
    // 最后一个到期的定时器在 error 状态下触发一次 open()
    timeouts.splice(0, 5)
    fire()
    assert.equal(opened.length, 1)
  } finally { restore() }
})

test('重试定时器在代次过期或状态已恢复时不动作', () => {
  const patched = patchSessionReopen(source)
  const { fn, session, opened, fire, restore } = makeRetryHarness(patched)
  try {
    fn.call(session, 7)
    session.openGeneration = 8 // resync 使旧定时器作废
    fire()
    assert.equal(opened.length, 0)
    session.openGeneration = 7
    fn.call(session, 7)
    session.openState = 'open' // 已通过别的路径恢复
    fire()
    assert.equal(opened.length, 0)
  } finally { restore() }
})

test('补丁重复运行结果一致，锚点缺失或重复时报错', () => {
  const patched = patchSessionReopen(source)
  assert.equal(patchSessionReopen(patched), patched)
  assert.throws(() => patchSessionReopen(source.replace('isRemoteFailure', 'isUpstreamFailure')), /不匹配/)
  assert.throws(() => patchSessionReopen(source + source), /不匹配/)
})
