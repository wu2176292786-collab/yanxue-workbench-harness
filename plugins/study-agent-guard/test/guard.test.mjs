import assert from 'node:assert/strict'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { ToolExecutionPipeline } from '@deepseek-ai/dsh-tools/pipeline'
import { apply } from '../lib/index.js'

const submit = 'study_trip_submit_document'
const status = 'study_trip_status'
function fixture(options = {}) {
  const ctx = new Context()
  ctx.provide('tools', { checkGuards() {} })
  apply(ctx, options)
  const agent = {}, defs = new Map(), executions = []
  let problem, serial = 0
  const pipeline = new ToolExecutionPipeline(ctx, { get(name) {
    if (!defs.has(name)) defs.set(name, { name, execute(args) {
      executions.push({name,args})
      if (problem) throw new Error(problem)
      return 'ok'
    }, output: { schema: {type:'string'}, render: () => [{type:'text',text:'ok'}] } })
    return defs.get(name)
  } })
  const prepare = (name, args) => pipeline.prepare({agent, callId:String(++serial), signal:new AbortController().signal, name, arguments:args})
  async function finish(stage) {
    const outcome = stage.kind === 'dispatch' ? await pipeline.dispatch(stage.exec) : stage
    return pipeline.complete(stage.exec, outcome)
  }
  return {ctx, agent, executions, prepare, finish, fail(message) { problem=message },
    async call(name,args={}) { return finish(await prepare(name,args)) },
    step(user=false) { return ctx.waterfall('agent/pre-step',{agent, messages:Array.isArray(user)?user:user?[{source:{kind:'user'}}]:[]},async()=>({kind:'enter'})) } }
}
const ok = result => assert.equal(result.isError,false,JSON.stringify(result.error))
const denied = result => {assert.equal(result.error?.info?.code,'STUDY_AGENT_GUARD');assert.equal(result.additionalContexts?.length??0,0)}
test('completed duplicates lock only that operation; denials never consume execution budget',async()=>{
  const f=fixture({repeatThreshold:2,maxToolCalls:4})
  ok(await f.call(submit,{markdown:'A'}));ok(await f.call(submit,{markdown:'A'}))
  for(let i=0;i<10;i++)denied(await f.call(submit,{markdown:'A'}))
  ok(await f.call(status));denied(await f.call(submit,{markdown:'A'}))
  ok(await f.call(submit,{markdown:'B'}));denied(await f.call(status))
  assert.equal(f.executions.length,4)
})
test('transient DNS retries can succeed on the fifth unchanged submission',async()=>{
  const f=fixture();f.fail('ENOTFOUND')
  for(let n=0;n<4;n++)assert.equal((await f.call(submit)).additionalContexts[0].source.summary,'guard:dns')
  f.fail();ok(await f.call(submit));assert.equal(f.executions.length,5)
})
test('validation failures allow corrected Markdown; unknown write outcome requires a status check',async()=>{
  const f=fixture();f.fail('没通过检查，未保存')
  for(let n=0;n<2;n++)assert.equal((await f.call(submit,{markdown:'A'})).additionalContexts[0].source.summary,'guard:invalid_input')
  denied(await f.call(submit,{markdown:'A'}));f.fail();ok(await f.call(submit,{markdown:'B'}))
  f.fail('timeout');await f.call(submit,{markdown:'C'});f.fail();ok(await f.call(status))
  denied(await f.call(submit,{markdown:'C'}))
})
test('poll success restarts repeats, failed polls remain bounded',async()=>{
  const f=fixture({repeatThreshold:2,maxFailures:3})
  ok(await f.call('read'));for(let i=0;i<10;i++)ok(await f.call(status));ok(await f.call('read'))
  f.fail('timeout');for(let i=0;i<3;i++)assert.equal((await f.call(status)).error.message,'timeout')
  denied(await f.call(status))
})
test('only registered tool metadata is ignored; warning precedes hard cutoff',async()=>{
  const f=fixture({repeatWarning:2,repeatThreshold:3})
  ok(await f.call('bash',{description:'one',command:'safe'}))
  assert.equal((await f.call('bash',{command:'safe',description:'two'})).additionalContexts[0].source.summary,'guard:repeat')
  ok(await f.call('bash',{command:'safe'}));denied(await f.call('bash',{description:'three',command:'safe'}))
  for(const description of ['one','two','three','four'])ok(await f.call('edit',{description}))
})
test('stop after three denial-only steps; user input starts a fresh task',async()=>{
  const f=fixture({repeatThreshold:1});ok(await f.call('read'));await f.step()
  for(let n=1;n<=3;n++){denied(await f.call('read'));assert.equal((await f.step()).kind,n===3?'reject':'enter')}
  await f.step(true);ok(await f.call('read'))
})
test('parallel duplicates, downstream rejection, and task reset during flight',async()=>{
  const f=fixture({maxToolCalls:2,paidTools:['buy']})
  const first=await f.prepare(submit,{markdown:'A'})
  denied(await f.call(submit,{markdown:'A'}))
  await f.step(true);ok(await f.finish(first));ok(await f.call(submit,{markdown:'A'}))
  const dispose=f.ctx.on('tools/pre-execute',async()=>({kind:'deny',reason:'approval refused'}))
  assert.equal((await f.call('buy',{operationId:'123'})).error.message,'approval refused')
  dispose();ok(await f.call('buy',{operationId:'123'}));await f.step(true);denied(await f.call('buy',{operationId:'123'}))
})
test('deadline applies to every tool; reset unlocks local signatures',async()=>{
  const f=fixture({taskTimeoutMs:10})
  await f.step(true);await new Promise(resolve=>setTimeout(resolve,20))
  denied(await f.call(status));await f.step(true);ok(await f.call(status))
})
test('consecutive repeat chain restarts on changed tool and parameter; object order is immaterial',async()=>{
  const f=fixture({repeatThreshold:2})
  for(const [tool,args] of [['read',{a:1}],['other',{}],['read',{a:1}],['read',{a:2}],
    ['read',{a:1,b:[1,2]}],['read',{b:[1,2],a:1}]])ok(await f.call(tool,args))
  denied(await f.call('read',{a:1,b:[1,2]}));ok(await f.call('read',{a:1,b:[2,1]}))
})

test('deadline notice is delivered once and does not renew the time or call budget', async t => {
  let now = 0
  t.mock.method(Date, 'now', () => now)
  const f = fixture()
  await f.step(true)
  const first = await f.call(status)
  ok(first)
  assert.equal(first.additionalContexts?.length ?? 0, 0)
  now = 720000
  const { additionalContexts } = await f.call(status)
  assert.match(additionalContexts[0].content[0].text, /还剩约 3 分钟/)
  await f.step(additionalContexts)
  assert.equal((await f.call(status)).additionalContexts?.length ?? 0, 0)
  now = 900000
  assert.match((await f.call(status)).error.message, /已运行约 15 分钟，达到时间上限/)
  const limited = fixture({ maxToolCalls: 1 })
  ok(await limited.call(status))
  assert.match((await limited.call(status)).error.message, /已调用 1 次工具，达到次数上限/)
})

test('committed leaked invoke steers the same turn at most twice', async t => {
  let now = 0
  t.mock.method(Date, 'now', () => now)
  const f = fixture()
  const notices = []
  let content = [{type:'text', text:']<]minimax[>[<invoke name="study_generate_document">'}]
  f.agent.session = { eventAt: () => ({ type:'assistant/message', data:{ turn:1, message:{content} } }) }
  f.agent.steer = m => notices.push(m)
  await f.step(true)
  now = 600000
  const end = async () => {
    f.ctx.emit('agent/assistant-stream', {agent:f.agent, frame:{type:'end', outcome:{kind:'committed', eventType:'assistant/message', seq:86}}})
    await f.ctx.serial('agent/turn-stopping', {agent:f.agent, turn:1, signal:new AbortController().signal})
  }
  content.push({type:'tool-call'})
  await end()
  assert.equal(notices.length, 0)
  content.pop()
  for (let n = 0; n < 3; n++) {
    await end()
    await f.step(notices.slice(-1))
  }
  assert.equal(notices.length, 2)
  assert.equal(notices[0].source.summary, 'guard:invoke')
  now = 900000
  assert.match((await f.call(status)).error.message, /时间上限/)
})

test('document argument failures add corrective context only to the same-step retry', async () => {
  const f = fixture()
  const appended = []
  f.agent.session = { append: (...args) => appended.push(args) }
  await f.step(true)
  const payload = {agent:f.agent, turn:1, step:4, signal:new AbortController().signal}
  const reason = {kind:'error', failure:{code:'INVALID_TOOL_ARGUMENTS', message:'Tool call "study_generate_document": truncated'}}
  f.agent.session.eventAt = () => ({type:'assistant/attempt', data:{turn:1, step:4, stream:[{type:'chunk', chunk:{type:'finish',reason}}]}})
  f.ctx.emit('agent/assistant-stream', {...payload, frame:{type:'end', outcome:{kind:'committed',seq:139}}})
  for (let i = 0; i < 2; i++) await f.ctx.waterfall('agent/request', payload, async () => ({}))
  assert.equal(appended.length, 1)
  assert.equal(appended[0][0], 'user/message')
  assert.match(appended[0][1].content[0].text, /参数被截断或不是合法 JSON，这次调用没有执行。.*精简.*重新提交一次完整的工具调用.*不要拆成多次调用，每次调用都会生成一份独立文件/)
  assert.deepEqual(appended[0][2], {surfaceOp:'append'})
})

test('物料同一步串行重复只执行一次，跨步最多读取两次，新用户任务重置',async()=>{
  const f=fixture()
  f.ctx.on('study-experts/active-role',()=> 'material-designer')
  const read=()=>f.call('study_get_project',{projectId:'p_a'})
  ok(await read());denied(await read());await f.step()
  ok(await read());await f.step();denied(await read())
  await f.step(true);ok(await read())
  assert.equal(f.executions.length,3)
})
test('同轮重排不允许丢弃或放宽页数上限',async()=>{
  const f=fixture()
  f.ctx.on('study-experts/active-role',()=> 'cost-estimator')
  const make=(maxPages)=>f.call('study_generate_document',maxPages===undefined ? {} : {maxPages})
  ok(await make(4));await f.step();denied(await make());denied(await make(8))
  ok(await make(3));await f.step(true);ok(await make())
})
