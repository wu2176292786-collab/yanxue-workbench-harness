import assert from 'node:assert/strict'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { apply, decide, digestHistory, freshCounters, hasFinalReply, hydrate, loadedSkillNames, onForegroundWrite, onToolIteration, onUserTurn } from '../lib/index.js'

const cfg = { userTurnInterval: 12, toolIterationInterval: 10 }
const sleep = (ms = 5) => new Promise((r) => setTimeout(r, ms))

test('节拍：12 个用户回合触发记忆沉淀加方法更新，两个计数都清零', () => {
  const c = freshCounters()
  for (let i = 0; i < 11; i++) { onUserTurn(c); assert.equal(decide(c, cfg), null) }
  onToolIteration(c); onToolIteration(c)
  onUserTurn(c)
  assert.deepEqual(decide(c, cfg), { reviewMemory: true, reviewSkills: true })
  assert.deepEqual(c, { turnsSinceReview: 0, toolItersSinceReview: 0 })
  assert.equal(decide(c, cfg), null, '一个回合最多一次')
})

test('节拍：带工具调用的请求累计 10 次触发方法复盘，复盘后清零，不动用户回合计数', () => {
  const c = freshCounters()
  onUserTurn(c)
  for (let i = 0; i < 9; i++) onToolIteration(c)
  assert.equal(decide(c, cfg), null)
  onToolIteration(c)
  assert.deepEqual(decide(c, cfg), { reviewMemory: false, reviewSkills: true })
  assert.deepEqual(c, { turnsSinceReview: 1, toolItersSinceReview: 0 })
})

test('节拍：前台主动写过就清零；恢复的会话按历史回填', () => {
  const c = freshCounters()
  for (let i = 0; i < 5; i++) { onUserTurn(c); onToolIteration(c) }
  onForegroundWrite(c, 'memory'); assert.equal(c.turnsSinceReview, 0)
  onForegroundWrite(c, 'method'); assert.equal(c.toolItersSinceReview, 0)
  const r = freshCounters(); hydrate(r, 27, cfg); assert.equal(r.turnsSinceReview, 3)
})

const user = (text) => ({ role: 'user', content: [{ type: 'text', text }], source: { kind: 'user' } })
const assistant = (text, calls = []) => ({ role: 'assistant', content: [...(text ? [{ type: 'text', text }] : []), ...calls.map(([id, name, args]) => ({ type: 'tool-call', id, name, arguments: JSON.stringify(args) }))] })
const toolResult = (id, text, isError = false) => ({ role: 'tool', toolCallId: id, isError, content: [{ type: 'text', text }] })

test('摘要：最近 24 条原样，更早的压缩；工具结果标上工具名；手机号抹掉；不以工具结果开头', () => {
  const msgs = []
  for (let i = 0; i < 20; i++) msgs.push(user(`第${i}轮 联系人13812345678`), assistant('', [[`c${i}`, 'study_planning_get', { projectId: 'p_1' }]]), toolResult(`c${i}`, '读到策划'), assistant(`回复${i}`))
  const digest = digestHistory(msgs)
  assert.match(digest, /较早的对话摘要/)
  assert.match(digest, /用户：第0轮/)
  assert.match(digest, /助手\[调用工具：study_planning_get\]/)
  assert.match(digest, /【工具结果 study_planning_get】读到策划/)
  assert.doesNotMatch(digest, /13812345678/)
  const recent = digest.split('--- 最近的消息 ---')[1].trim()
  assert.doesNotMatch(recent.split('\n')[0], /^【工具结果/)
  const withContext = digestHistory([{ role: 'user', content: [{ type: 'text', text: '用户偏好（快照）：方案封面不放价格' }], source: { kind: 'system-prompt' } }, user('你好'), assistant('你好')])
  assert.doesNotMatch(withContext, /快照/, '提示词快照、技能目录这类 user 角色的上下文不进摘要')
  assert.ok(hasFinalReply(msgs))
  assert.equal(hasFinalReply([...msgs, user('还在吗')]), false)
  assert.deepEqual(loadedSkillNames([assistant('', [['x', 'skill', { name: 'itinerary-planning' }], ['y', 'skill', { name: 'unknown' }]])], new Set(['itinerary-planning'])), ['itinerary-planning'])
})

function fixture({ notices = [] } = {}) {
  const ctx = new Context()
  const reg = { tools: new Map(), contexts: [], providers: [], skills: [], invalidations: 0 }
  ctx.provide('tools', { guard(fn) {reg.guard=fn; return ()=>{}}, register(t) { reg.tools.set(t.name, t); return () => {} }, checkGuards() {} })
  ctx.provide('skills', {
    registerProvider(create) { reg.providers.push(create({ invalidate() { reg.invalidations++ } })); return () => {} },
    register(s) { reg.skills.push(s); return () => {} },
  })
  ctx.provide('systemPrompt', { context(c) { reg.contexts.push(c); return () => {} } })
  const calls = []
  const state = { notices, enabled: true, epoch: 0, snapshotPrompt: '用户偏好：方案封面不放价格' }
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(url)
    const body = init.body ? JSON.parse(init.body) : undefined
    calls.push({ method: init.method, path: u.pathname, search: u.search, body, headers: init.headers })
    const json = (status, value) => new Response(JSON.stringify(value), { status })
    switch (u.pathname) {
      case '/api/learning/method-search': return json(200,{total:0,matches:[]})
      case '/api/learning/material-methods': return json(201, {method:{name:body.name,files:[{path:'references/01.md',source:body.source}]}})
      case '/api/learning/settings': return json(200, { enabled: state.enabled, epoch: state.epoch })
      case '/api/learning/snapshot': return json(200, { enabled: state.enabled, epoch: state.epoch, prompt: state.snapshotPrompt, methods: [{ name: 'itinerary-planning', title: '行程排法', description: '排行程时用', state: 'active' }] })
      case '/api/learning/reviews': return json(202, { queued: true, jobId: 'rv_1' })
      case '/api/learning/notices': return json(200, { notices: state.notices })
      case '/api/learning/notices/ack': return json(200, { acknowledged: 1 })
      case '/api/learning/memory': return body.operations[0].content.includes('元')
        ? json(422, { error: 'scan_blocked', message: '这条内容含有价格。', current_entries: ['已有一条'] })
        : json(200, { ok: true, message: '已保存', usage: '5% — 10/1375 字', added: [body.operations[0].content] })
      case '/api/learning/methods/itinerary-planning': return json(200, { method: { name: 'itinerary-planning', title: '行程排法', description: '排行程时用', state: 'active' }, content: '# 行程排法\n全文' })
      default: return json(404, { message: 'no' })
    }
  }
  apply(ctx, { fetchImpl, refreshMs: 0, noticePollMs: [0] })
  const history = []
  const events = new Map()
  let seq = 0
  const agent = { session: { id: 'sess-1', deriveMessages: () => [...history], eventAt: (s) => events.get(s) } }
  return {
    ctx, reg, calls, state, agent, history,
    async userTurn(text = '你好') {
      const msg = user(text)
      const decision = await ctx.waterfall('agent/pre-step', { agent, messages: [msg], turn: 1, step: 1, signal: new AbortController().signal }, async () => ({ kind: 'enter', messages: [msg] }))
      history.push(...decision.messages)
      return decision
    },
    toolStep(n = 1) {
      for (let i = 0; i < n; i++) {
        const message = assistant('', [[`t${seq}`, 'study_planning_get', {}]])
        events.set(++seq, { type: 'assistant/message', data: { message } })
        history.push(message, toolResult(`t${seq - 1}`, 'ok'))
        ctx.emit('agent/assistant-stream', { agent, frame: { type: 'end', outcome: { kind: 'committed', seq } } })
      }
    },
    async reply(text = '好的', aborted = false) {
      if (text) history.push(assistant(text))
      const controller = new AbortController()
      if (aborted) controller.abort()
      await ctx.serial('agent/turn-stopping', { agent, turn: 1, signal: controller.signal })
      await sleep()
    },
    reviews: () => calls.filter((c) => c.path === '/api/learning/reviews'),
  }
}

test('插件：第 12 个用户回合结束后上报一次复盘（记忆加方法），带摘要和用过的方法；不阻塞回合', async () => {
  const f = fixture()
  await sleep()
  for (let i = 1; i <= 11; i++) { await f.userTurn(`第${i}句`); await f.reply() }
  assert.equal(f.reviews().length, 0)
  await f.userTurn('以后方案封面都不要放价格')
  f.history.push(assistant('', [['s1', 'skill', { name: 'itinerary-planning' }]]))
  await f.reply('好的，记住了')
  const [r] = f.reviews()
  assert.equal(r.body.sessionId, 'sess-1')
  assert.equal(r.body.reviewMemory, true)
  assert.equal(r.body.reviewSkills, true)
  assert.match(r.body.digest, /以后方案封面都不要放价格/)
  assert.deepEqual(r.body.loadedMethods, ['itinerary-planning'])
  assert.equal(r.headers['x-yx-actor'], 'agent')
})

test('插件：10 次带工具的请求触发方法复盘；被打断或没有回复的回合不上报，但计数照样清零', async () => {
  const f = fixture()
  await f.userTurn('排个行程'); f.toolStep(10); await f.reply('', false)
  assert.equal(f.reviews().length, 0, '没有回复不上报')
  f.toolStep(10); await f.reply('排好了', true)
  assert.equal(f.reviews().length, 0, '被打断不上报')
  f.toolStep(9); await f.reply('排好了')
  assert.equal(f.reviews().length, 0, '上一次已清零，9 次不到点')
  f.toolStep(1); await f.reply('排好了')
  assert.equal(f.reviews().length, 1)
  assert.equal(f.reviews()[0].body.reviewMemory, false)
})

test('插件：前台调了 study_memory 就清零用户回合计数', async () => {
  const f = fixture()
  for (let i = 0; i < 11; i++) { await f.userTurn(); await f.reply() }
  await f.ctx.waterfall('tools/execute', { agent: f.agent, name: 'study_memory', arguments: {} }, async () => ({ isError: false }))
  await f.userTurn(); await f.reply()
  assert.equal(f.reviews().length, 0)
})

test('插件：复盘写成功后，下一个用户回合给 Agent 一条「我记住了」附注，并确认通知', async () => {
  const f = fixture({ notices: [{ jobId: 'rv_1', lines: ['偏好：方案封面不放价格'] }] })
  f.toolStep(10); await f.userTurn(); await f.reply('好')
  await sleep(20)
  const decision = await f.userTurn('继续')
  assert.equal(decision.messages.length, 2)
  const notice = decision.messages[1]
  assert.equal(notice.source.kind, 'study-learning')
  assert.equal(notice.source.form, 'notice')
  assert.match(notice.content[0].text, /我记住了/)
  assert.match(notice.content[0].text, /偏好：方案封面不放价格/)
  await sleep()
  assert.deepEqual(f.calls.find((c) => c.path === '/api/learning/notices/ack').body, { jobIds: ['rv_1'] })
  assert.equal((await f.userTurn('再继续')).messages.length, 1, '只告知一次')
})

test('插件：偏好快照按会话冻结；方法作为技能提供，加载时计一次使用；学习技能已注册', async () => {
  const f = fixture()
  await sleep()
  const context = f.reg.contexts.find((c) => c.name === 'study:learning-memory')
  const s1 = {}
  assert.match(context.text({ session: s1 }), /方案封面不放价格/)
  f.state.snapshotPrompt = '用户偏好：改了'
  await f.reg.tools.get('study_memory').execute({ target: 'user', operations: [{ action: 'add', content: '家长通知用短句' }] }, { signal: undefined })
  await sleep()
  assert.match(context.text({ session: s1 }), /方案封面不放价格/, '同一会话内不变')
  assert.match(context.text({ session: {} }), /改了/, '新会话取新快照')

  const provider = f.reg.providers[0]
  const list = await provider.list({})
  assert.equal(list[0].name, 'itinerary-planning')
  assert.equal(list[0].rank, 1000)
  const def = await provider.get(list[0], {})
  assert.match(def.content, /全文/)
  assert.ok(f.calls.some((c) => c.path === '/api/learning/methods/itinerary-planning' && c.search === '?use=1'))
  assert.ok(f.reg.skills.some((s) => s.name === 'yanxue-learn-method'))
})

test('插件：study_memory 被拒时把后端说明和现有条目交给 Agent', async () => {
  const f = fixture()
  await assert.rejects(
    f.reg.tools.get('study_memory').execute({ target: 'user', operations: [{ action: 'add', content: '报价按每人 1500 元' }] }, {}),
    (error) => /含有价格/.test(error.message) && /current_entries/.test(error.message),
  )
})

test('企业停用或撤销时使同一会话的旧快照、技能和待告知内容失效', async () => {
  const f = fixture()
  await f.userTurn()
  const prompt = () => f.reg.contexts.find(c => c.name === 'study:learning-memory').text({ session: f.agent.session })
  assert.match(prompt(), /方案封面不放价格/)
  f.state.enabled = false
  f.state.epoch++
  await f.userTurn()
  assert.equal(prompt(), '')
  assert.deepEqual(await f.reg.providers[0].list(), [])
  assert.equal(await f.reg.providers[0].get({ name: 'itinerary-planning' }, {}), undefined)
  f.state.enabled = true
  f.state.epoch++
  f.state.snapshotPrompt = '新偏好'
  await f.userTurn()
  assert.match(prompt(), /新偏好/)
  f.state.epoch++
  f.state.snapshotPrompt = ''
  await f.userTurn()
  assert.equal(prompt(), '')
})

test('重开后不复盘停用期间的历史消息', async () => {
  const f = fixture()
  f.state.enabled = false
  f.state.epoch = 1
  await f.userTurn('这段停用期间的内容不应上报')
  await f.reply()
  f.state.enabled = true
  f.state.epoch = 2
  for (let i = 0; i < 12; i++) {
    await f.userTurn('这段内容可以上报')
    await f.reply()
  }
  const [job] = f.reviews()
  assert.equal(job.body.settingsEpoch, 2)
  assert.match(job.body.digest, /这段内容可以上报/)
  assert.doesNotMatch(job.body.digest, /停用期间/)
})

test('学习回合收窄工具，禁止命令、目录、其他技能和猜名，下一回合自动恢复',async()=>{
  const f=fixture(); let mask;
  f.agent.ctx={tools:{restrict:({allow})=>{mask=allow;return ()=>{mask=undefined}}}};
  f.ctx.tools.getAll=()=>['skill','study_method_import','study_method_read','study_method_search','study_method_manage','bash','glob'].map(name=>({name}));
  const guard=(name,args={})=>f.reg.guard({agent:f.agent,name,arguments:args});
  await f.userTurn('请将《接待工作手册》学为方法。第一章 场地核实。');
  assert.deepEqual(mask,['skill','study_method_search','study_method_read','study_method_import']);
  for (const name of ['bash','glob','read','study_method_manage','study_memory','web_fetch','run_code']) assert.ok(guard(name),name);
  assert.ok(guard('skill',{name:'other'}));
  assert.equal(guard('skill',{name:'yanxue-learn-method'}),undefined);
  assert.ok(guard('study_method_read',{name:'imagined'}));
  assert.equal(guard('study_method_search'),undefined);
  assert.equal(guard('study_method_search'),undefined);
  assert.ok(guard('study_method_search'));
  assert.equal(f.reg.guard({agent:{},name:'bash'}),undefined);
  await f.reply();
  assert.equal(mask,undefined);
  await f.userTurn('设计课程');
  assert.equal(guard('bash'),undefined);
  assert.equal(guard('skill',{name:'yanxue-learn-method'}),undefined);
  assert.ok(guard('bash'));
});

test('原文以用户输入为准，工具参数不能替换材料或伪造来源',async()=>{
  const f=fixture();
  await f.userTurn('请把《雨天预案》学为一个方法。第一章 原任务。第二章 替代任务。');
  const tool=f.reg.tools.get('study_method_import');
  await tool.execute({name:'rain',title:'雨天',source:'模型伪造',text:'补充规定'}, {agent:f.agent});
  const post=f.calls.find(c=>c.path==='/api/learning/material-methods');
  assert.equal(post.body.source,'《雨天预案》');
  assert.equal(post.body.text,'第一章 原任务。第二章 替代任务。');
  await f.reply();
  await f.userTurn('请加载 yanxue-learn-method 读取未附上的手册');
  await assert.rejects(tool.execute({name:'rain',title:'雨天'}, {agent:f.agent}),/请把要学习的原文/);
});

test('资料前的省略要求在宿主执行，不影响步骤顺序和其它文字', async () => {
  const f = fixture()
  await f.userTurn('请学习工作手册，不要记忆具体标准编号。\n《课程设计》\nW3 课程设计\nLB/T 092 先确定目标，再安排内容。')
  await f.reg.tools.get('study_method_import').execute({name:'lesson', title:'课程设计'}, {agent:f.agent})
  assert.equal(f.calls.find(c=>c.path.endsWith('material-methods')).body.text, 'W3 课程设计\n〔按要求省略标准编号〕 先确定目标，再安排内容。')
})

test('附件仅接受本回合挂载的文本引用，拒绝越界大小与非文本格式', async () => {
  const f = fixture()
  const content = Buffer.from('第一章 核对天气。')
  const ref = {name:'工作手册.md', attachmentId:'test-file', bytes:content.length}
  let calls = 0
  f.ctx.provide('attachments',{ async *readFileStream(actual){ assert.equal(actual.attachmentId,ref.attachmentId); calls++; yield content } })
  await sleep()
  const submit = async attachment => {
    const msg = user('请学习本轮上传的工作手册')
    msg.content.push({type:'file',attachment})
    await f.ctx.waterfall('agent/pre-step', {agent:f.agent,messages:[msg]},async()=>({kind:'enter',messages:[msg]}))
    return f.reg.tools.get('study_method_import').execute({name:'lesson',title:'课程安排',file_path:'非本轮文件'}, {agent:f.agent})
  }
  await submit(ref)
  assert.equal(f.calls.find(c=>c.path.endsWith('material-methods')).body.text,content.toString())
  await assert.rejects(submit({...ref,bytes:128001}),/单个/)
  await assert.rejects(submit({...ref,name:'文件.bin'}),/单个/)
  assert.equal(calls,1)
})

test('只读复用企业技能时禁止目录搜索、写入及无关技能，结束后恢复',async()=>{
  const f = fixture()
  await sleep()
  await f.userTurn('请从技能目录选择合适的企业方法，先用 skill 加载它，再给一份评价证据。只用 skill 和学习工具。')
  const guard=(name,args={})=>f.reg.guard({agent:f.agent,name,arguments:args})
  assert.equal(guard('skill',{name:'itinerary-planning'}),undefined)
  assert.equal(guard('study_method_read',{name:'itinerary-planning'}),undefined)
  for(const name of ['glob','bash','study_method_manage','study_method_import','study_memory'])assert.ok(guard(name))
  assert.ok(guard('skill',{name:'other'}))
  await f.reply()
  await f.userTurn('请生成一份含学习目标的研学手册')
  assert.equal(guard('study_generate_manual'),undefined)
})
