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

const pilot = {
  effectiveMode: 'auto', maxMode: 'auto', orgMode: 'auto', memberMode: 'auto',
  enrolled: true, canManageOrg: false, reasonCodes: [], policyRevision: 1, consentVersion: 1,
  membershipRevision: 1, scopeKey: 'org-a/member-1', reviewToken: '版本一',
  canSubmitReview: true, canAutoApply: true, allowedTypes: ['preference', 'insight', 'method'], expiresAt: null,
}
const manual = { ...pilot, enrolled: false, effectiveMode: 'manual', canSubmitReview: false, canAutoApply: false }
function fixture({ notices = [], policy = pilot, config, intercept, expertRole } = {}) {
  const ctx = new Context()
  const reg = { tools: new Map(), contexts: [], providers: [], skills: [], invalidations: 0 }
  if (expertRole) ctx.on('study-experts/active-role', () => expertRole)
  ctx.provide('tools', { guard(fn) {reg.guard=fn; return ()=>{}}, register(t) { reg.tools.set(t.name, t); return () => {} }, checkGuards() {} })
  ctx.provide('skills', {
    registerProvider(create) { reg.providers.push(create({ invalidate() { reg.invalidations++ } })); return () => {} },
    register(s) { reg.skills.push(s); return () => {} },
  })
  ctx.provide('systemPrompt', { context(c) { reg.contexts.push(c); return () => {} } })
  const calls = []
  const state = { policy: {...policy}, notices, enabled: true, epoch: 0, snapshotPrompt: '用户偏好：方案封面不放价格' }
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(url)
    const body = init.body ? JSON.parse(init.body) : undefined
    calls.push({ method: init.method, path: u.pathname, search: u.search, body, headers: init.headers })
    const json = (status, value) => new Response(JSON.stringify(value), { status })
    const override = await intercept?.(calls.at(-1), state, json)
    if (override) return override
    switch (u.pathname) {
      case '/api/learning/method-search': return json(200,{total:0,matches:[]})
      case '/api/learning/material-methods': return json(201, {method:{name:body.name,files:[{path:'references/01.md',source:body.source}]}})
      case '/api/learning/settings': return json(200, { ...state.policy, enabled: state.enabled, epoch: state.epoch })
      case '/api/learning/snapshot': return json(200, { ...state.policy, enabled: state.enabled, epoch: state.epoch, prompt: state.snapshotPrompt, methods: [{ name: 'itinerary-planning', title: '行程排法', description: '排行程时用', state: 'active' }] })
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
  apply(ctx, { studyApiBase: 'http://learning.test', fetchImpl, refreshMs: 0, noticePollMs: [0], ...config })
  const history = []
  const events = new Map()
  let seq = 0
  const agent = { session: { id: 'sess-1', deriveMessages: () => [...history], eventAt: (s) => events.get(s) } }
  return {
    ctx, reg, calls, state, agent, history,
    async userTurn(text = '你好') {
      const msg = user(text)
      const decision = await ctx.waterfall('agent/pre-step', { agent, messages: [msg], turn: 1, step: 1, signal: new AbortController().signal }, async () => ({ kind: 'enter', messages: [msg] }))
      if (decision.kind === 'enter') history.push(...decision.messages)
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
  assert.equal(r.body.settingsEpoch, 0)
  assert.equal(r.body.reviewToken, '版本一')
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
  const f = fixture({ notices: [{ jobId: 'rv_1', mode: 'auto', finishedAt: 1, lines: ['偏好：方案封面不放价格'] }] })
  await f.userTurn(); f.toolStep(10); await f.reply('好')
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
  const f = fixture({ policy: manual })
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
  const f = fixture({ policy: manual })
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
  const f=fixture({ policy: manual });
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
  const f = fixture({ policy: manual })
  await f.userTurn('请学习工作手册，不要记忆具体标准编号。\n《课程设计》\nW3 课程设计\nLB/T 092 先确定目标，再安排内容。')
  await f.reg.tools.get('study_method_import').execute({name:'lesson', title:'课程设计'}, {agent:f.agent})
  assert.equal(f.calls.find(c=>c.path.endsWith('material-methods')).body.text, 'W3 课程设计\n〔按要求省略标准编号〕 先确定目标，再安排内容。')
})

test('附件仅接受本回合挂载的文本引用，拒绝越界大小与非文本格式', async () => {
  const f = fixture({ policy: manual })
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

test('授权在回复和复盘之间撤回时，不访问待摘要的正文，也不上报', async () => {
  const f = fixture({ config: { userTurnInterval: 1 } })
  await f.userTurn('本次对话不应复盘')
  let reads = 0
  f.history.push({ role: 'assistant', get content() { reads++; return [{ type:'text', text:'回复' }] } })
  f.state.policy.canSubmitReview = false
  await f.reply('')
  assert.equal(reads, 0)
  assert.equal(f.reviews().length, 0)
})

const shadow = { ...pilot, effectiveMode: 'shadow', canAutoApply: false }
const reported = { jobId:'rv_1', mode:'shadow', lines:['有待核实建议（2 项），请到企业空间查看。'], finishedAt:1 }
test('Shadow 通知只报告待核实项，不能宣称已记住，也不把候选正文放入上下文', async () => {
  const f = fixture({ policy: shadow, notices: [reported, {...reported, jobId:'rv_2', lines:['候选正文不应进入模型']}], config: {userTurnInterval:1} })
  await f.userTurn(); await f.reply()
  const result = await f.userTurn('下一轮')
  const notice = result.messages.find(m => m.source.kind === 'study-learning')
  assert.match(notice.content[0].text, /有待核实建议（2 项）/)
  assert.doesNotMatch(JSON.stringify(notice), /记住|已生效|已保存|撤销|候选正文/)
  assert.deepEqual(f.calls.find(c=>c.path.endsWith('/ack')).body.jobIds, ['rv_1','rv_2'])
})

test('同一会话切换企业立即拒绝继续，工具后续步、恢复会话和旧目录也无法使用', async () => {
  const f = fixture({policy: shadow, notices:[reported], config:{userTurnInterval:1}})
  await f.userTurn('A 企业的私有对话'); await f.reply()
  const provider = f.reg.providers[0]
  const [old] = await provider.list({scope:f.agent})
  const prompt = () => f.reg.contexts[0].text({session:f.agent.session})
  assert.match(prompt(), /封面/)
  f.state.policy.scopeKey = 'org-b/member-1'
  f.state.snapshotPrompt = '企业 B 偏好'
  const swapped = await f.userTurn('在 B 中继续')
  assert.equal(swapped.kind, 'reject')
  assert.equal(prompt(), '')
  assert.deepEqual(await provider.list({scope:f.agent}), [])
  assert.equal(await provider.get(old, {}), undefined)
  assert.ok(!f.calls.some(c=>c.path.endsWith('/ack')))
  const next = () => assert.fail('跨企业会话不应进入后续步骤')
  assert.equal((await f.ctx.waterfall('agent/pre-step',{agent:f.agent,messages:[]},next)).kind, 'reject')
  const resumed = fixture({policy:{...shadow,scopeKey:'org-b/member-1'}})
  resumed.history.push(...structuredClone(f.history))
  assert.equal((await resumed.userTurn()).kind, 'reject')
  assert.doesNotMatch(JSON.stringify(f.history),/org-a|版本一/)
  f.agent.session = { id:'sess-2', deriveMessages:()=>[] }
  assert.equal((await f.userTurn('在新会话开始')).kind, 'enter')
  assert.equal(prompt(), '企业 B 偏好')
})

const memoryArgs = {target:'user', operations:[{action:'add',content:'封面用短句'}]}
const writeTools = [
  ['study_memory','memory',memoryArgs,'请记住我的偏好'],
  ['study_method_manage','methods',{action:'create',name:'rain',title:'雨天',body:'先查天气'},'把刚才的做法存下来'],
  ['study_method_import','material-methods',{name:'rain',title:'雨天'},'请学习《雨天手册》\n第一章 查天气。'],
]
for (const effectiveMode of ['manual','shadow','auto']) {
  test('试点 ' + effectiveMode + ' 三个前台写工具仅返回候选，按回合绑定版本，模型不能指定身份或确认', async () => {
    const f = fixture({ policy: {...pilot,effectiveMode,canSubmitReview:effectiveMode!=='manual',canAutoApply:effectiveMode==='auto'},
      intercept: (req,_,json) => req.method === 'POST' && json(200,{pending:true,candidateId:'ca_1',message:'有待核实建议，请到企业空间查看。'}) })
    for (const [tool,path,args,input] of writeTools) {
      await f.userTurn(input)
      const result = await f.reg.tools.get(tool).execute({...args,reviewToken:'伪造',scope:'shared',confirm:true,approved:true},{agent:f.agent})
      const sent = f.calls.find(c=>c.path==='/api/learning/'+path)
      assert.equal(sent.headers['x-yx-actor'],'agent')
      assert.equal(sent.body.reviewToken,'版本一',tool)
      for (const param of ['confirm','scope','approved']) assert.ok(!(param in sent.body))
      assert.equal(result.pending,true)
      assert.equal(result.candidateId,'ca_1')
      assert.match(result.text,/待核实/)
      assert.doesNotMatch(result.text,/记住|已生效|已保存|已进技能目录|撤销|undefined|版本一/)
      assert.ok(!f.reg.guard({agent:f.agent,name:'study_method_search',arguments:{}}))
      assert.ok(!(await f.reg.providers[0].list({scope:f.agent})).some(m=>m.name==='rain'))
      await f.reply()
    }
    assert.equal(f.calls.filter(c=>c.method==='POST').length,3)
  })
}

test('同名个人与共享方法可分别加载，目录名符合 Harness，检索、参考文件和复盘保留 shared. 别名', async () => {
  const methods = [
    {name:'rain',scope:'personal',title:'我的雨天',description:'个人方法',state:'active'},
    {name:'shared.rain',scope:'shared',title:'公司雨天',description:'共享方法',state:'active'},
    {name:'personal.shared.rain',scope:'personal',title:'历史同名',description:'旧方法',state:'active'},
  ]
  const f = fixture({policy:shadow, config:{userTurnInterval:1}, intercept(req,state,json) {
    if (req.path.endsWith('/snapshot')) return json(200,{...state.policy,enabled:true,epoch:0,methods,prompt:'企业共享偏好\n个人备忘'})
    if (req.path.endsWith('/method-search')) return json(200,{total:methods.length,matches:methods})
    const method = methods.find(m=>req.path.endsWith('/methods/'+m.name))
    if (method) return json(200,{method,content:method.title})
  }})
  await f.userTurn('只用学习工具查阅已学方法')
  const provider = f.reg.providers[0]
  const list = await provider.list({scope:f.agent})
  assert.equal(new Set(list.map(m=>m.name)).size, 3)
  for (const skill of list) assert.match(skill.name, /^[a-z0-9]+(?:-[a-z0-9]+)*$/)
  assert.equal(f.reg.contexts[0].text({session:f.agent.session}),'企业共享偏好\n个人备忘')
  const shared = list.find(m=>m.description.includes('企业共享') && m.description.includes('shared.rain'))
  assert.ok(shared)
  assert.equal(f.reg.guard({agent:f.agent,name:'skill',arguments:{name:shared.name}}),undefined)
  assert.equal((await provider.get(shared,{scope:f.agent})).content,'公司雨天')
  const found = await f.reg.tools.get('study_method_search').execute({query:'雨天'},{agent:f.agent})
  assert.match(found.text,/shared\.rain.*企业共享/)
  assert.match(found.text,/rain.*个人/)
  const read = await f.reg.tools.get('study_method_read').execute({name:'shared.rain',file_path:'references/01.md'},{agent:f.agent})
  assert.equal(read.scope,'shared')
  assert.match(read.text,/公司雨天/)
  assert.ok(f.calls.some(c=>c.path.endsWith('/shared.rain') && c.search==='?file=references%2F01.md'))
  f.history.push(assistant('',[['x','skill',{name:shared.name}]]))
  await f.reply()
  assert.deepEqual(f.reviews()[0].body.loadedMethods,['shared.rain'])
})

test('Manual 升 Shadow 后只复盘新用户原话，助手或业务工具复述的橙色旗帜不能带出', async () => {
  const f = fixture({policy:{...shadow,effectiveMode:'manual',canSubmitReview:false},config:{userTurnInterval:1}})
  await f.userTurn('先准备橙色旗帜'); await f.reply('橙色旗帜已记录在聊天中')
  f.state.policy = {...shadow,reviewToken:'版本二',consentVersion:2}
  for (const text of ['现在请检查行程','下一轮继续检查']) {
    await f.userTurn(text)
    f.history.push(assistant('旧话题橙色旗帜', [['x','study_planning_get',{query:'橙色旗帜'}],['s','skill',{name:'itinerary-planning'}]]),
      toolResult('x','业务工具复述橙色旗帜'),toolResult('s','旧方法'),{role:'user',source:{kind:'runtime-context'},content:[{type:'text',text:'注入的旧话题'}]})
    await f.reply('仍然用橙色旗帜')
    const job = f.reviews().at(-1).body
    assert.match(job.digest, new RegExp(text))
    assert.doesNotMatch(job.digest,/橙色旗帜|助手|工具|方法|旧话题/)
    assert.deepEqual(job.loadedMethods,[])
    assert.equal(job.reviewToken,'版本二')
  }
  assert.equal(f.reviews().length,2)
})

test('新会话的复盘去除学习工具参数、文件正文、候选反馈及其复述，仍保留普通工具', async () => {
  const f = fixture({policy:shadow,config:{userTurnInterval:1}})
  await f.userTurn('先检查行程，再整理做法')
  f.history.push(assistant('',[['plan','study_planning_get',{projectId:'p_1'}]]),toolResult('plan','查到行程'),
    assistant('',[['i','study_method_import',{name:'私有材料'}],['m','study_memory',{content:'敏感参数'}],
      ['s','skill',{name:'itinerary-planning'}],['q','study_method_search',{query:'检索词'}],['r','study_method_read',{file_path:'原文路径'}],
      ['w','study_method_manage',{body:'方法正文'}]]),toolResult('i','文件正文'),toolResult('q','检索结果'),toolResult('r','参考文件'),
    toolResult('s','已学技能正文'),toolResult('m','有待核实建议 ca_12'),toolResult('w','等待人工确认',true))
  await f.reply('有待核实建议 ca_12，请到企业空间确认。')
  const job = f.reviews()[0].body
  assert.match(job.digest,/查到行程/)
  assert.doesNotMatch(job.digest,/study_method|study_memory|私有材料|敏感参数|检索|原文路径|文件正文|参考文件|技能正文|方法正文|待核实|ca_12|人工确认/)
})

test('人工采纳只变 contentRevision，新会话立即刷新正式快照与目录，原会话在途复盘仍可提交', async () => {
  let resume, checked
  const waiting = new Promise(resolve => { checked = resolve })
  const release = new Promise(resolve => { resume = resolve })
  let hold = false
  const f = fixture({ policy:{...shadow,contentRevision:'p0:s0'},config:{userTurnInterval:1},
    async intercept(req,state,json) {
      if (hold && req.path.endsWith('/settings')) {
        hold = false
        const old = {...state.policy,enabled:true,epoch:0}
        checked(); await release
        return json(200,old)
      }
      if (req.path.endsWith('/snapshot') && state.policy.contentRevision==='p1:s1') {
        return json(200,{...state.policy,enabled:true,epoch:0,prompt:'采纳后的偏好',methods:[{name:'new',title:'刚采纳',scope:'personal',state:'active',description:'新方法'}]})
      }
    } })
  await f.userTurn('第一次复盘')
  const context = f.reg.contexts[0]
  const old = context.text({session:f.agent.session})
  const [entry] = await f.reg.providers[0].list()
  hold = true
  const reply = f.reply()
  await waiting
  f.state.policy.contentRevision = 'p1:s1'
  const agent = {session:{id:'new-session',deriveMessages:()=>[]}}
  // Harness 在 pre-step 前组装一次，准入请求时再次调用 text。初次组装不能冻结旧值。
  context.text({session:agent.session,agent})
  const messages = [user('新对话')]
  await f.ctx.waterfall('agent/pre-step', {agent,messages}, async()=>({kind:'enter',messages}))
  resume(); await reply; await sleep()
  assert.equal(context.text({session:agent.session}), '采纳后的偏好')
  assert.equal(context.text({session:f.agent.session}),old)
  assert.deepEqual((await f.reg.providers[0].list()).map(m=>m.name),['new'])
  assert.equal(await f.reg.providers[0].get(entry),undefined)
  assert.equal(f.reviews().length,1)
  assert.match(f.reviews()[0].body.digest,/第一次复盘/)
})

test('旧 settings、Manual、未入选、到期或缺少明确授权凭证均不上报，普通业务仍可用', async () => {
  for (const policy of [{}, manual, {...pilot,enrolled:false}, {...pilot,effectiveMode:'manual'},
    {...pilot,canSubmitReview:undefined}, {...pilot,reviewToken:undefined}, {...pilot,reviewToken:'  '},
    {...pilot,expiresAt:Date.now()-1}, {...pilot,allowedTypes:[]}, {...pilot,scopeKey:undefined}]) {
    const f = fixture({policy,config:{userTurnInterval:1}})
    assert.equal((await f.userTurn('设计研学课程')).kind,'enter')
    f.toolStep(10); await f.reply()
    assert.equal(f.reviews().length,0)
    assert.equal(f.reg.guard({agent:f.agent,name:'study_generate_manual',arguments:{}}),undefined)
  }
})

test('设置失联、停用或任一授权维度改变，摘要前立即停止；新授权只收新输入', async () => {
  for (const change of [{reviewToken:'版本二'},{epoch:3},{scopeKey:'新企业'},{policyRevision:2},{membershipRevision:2},
    {consentVersion:2},{allowedTypes:['method']},{effectiveMode:'shadow'},{canAutoApply:false},{enabled:false},
    {canManageOrg:true},{expiresAt:1},{unreachable:true}]) {
    const f = fixture({config:{userTurnInterval:1},intercept(req,state,json){
      if (state.unreachable && req.path.endsWith('/settings')) return json(503,{})
    }})
    await f.userTurn('旧话题')
    const original = {...f.state.policy}
    if ('epoch' in change || 'enabled' in change || change.unreachable) Object.assign(f.state,change)
    else Object.assign(f.state.policy,change)
    const derive = f.agent.session.deriveMessages
    let reads = 0
    f.agent.session.deriveMessages = () => { reads++; return derive() }
    await f.reply('回复')
    assert.equal(reads,0,JSON.stringify(change))
    assert.equal(f.reviews().length,0)
    if (change.scopeKey || change.membershipRevision) continue
    Object.assign(f.state,{policy:original,epoch:0,enabled:true,unreachable:false})
    await f.userTurn('新话题'); await f.reply('旧话题')
    assert.equal(f.reviews()[0].body.digest,'【用户】新话题')
  }
})

test('恢复旧历史即使 epoch 为零也不回填；只复盘本次授权后真实收到的用户消息', async () => {
  const f=fixture({policy:shadow,config:{userTurnInterval:2}})
  f.history.push(user('旧话题'),assistant('第一次回复'))
  await f.userTurn('新输入');await f.reply('复述旧话题')
  assert.equal(f.reviews().length,0)
  f.history.push(user('旧话题的历史投影'))
  await f.userTurn('新的第二条');await f.reply('复述旧话题')
  assert.equal(f.reviews()[0].body.digest,'【用户】新输入\n【用户】新的第二条')
})

test('受限类型对技能、工具执行、复盘计划同时生效，关闭时普通工具不受影响', async () => {
  const f = fixture({policy:{...shadow,allowedTypes:['preference']},config:{userTurnInterval:1}})
  await f.userTurn('生成方案')
  assert.deepEqual(await f.reg.providers[0].list(),[])
  for (const [name,args] of [['study_method_search',{}],['study_method_read',{name:'rain'}],['study_memory',{...memoryArgs,target:'memory'}]]) {
    assert.ok(f.reg.guard({agent:f.agent,name,arguments:args}))
    await assert.rejects(f.reg.tools.get(name).execute(args,{agent:f.agent}),/授权/)
  }
  await f.reply()
  assert.equal(f.reviews()[0].body.reviewSkills,false)
  assert.equal(f.reviews()[0].body.reviewMemory,true)
  f.state.policy.effectiveMode='off'
  await f.userTurn('生成方案')
  assert.equal(f.reg.contexts[0].text({session:f.agent.session}),'')
  assert.equal(f.reg.guard({agent:f.agent,name:'study_generate_manual',arguments:{}}),undefined)
  for (const [name,,args] of writeTools) {
    assert.ok(f.reg.guard({agent:f.agent,name,arguments:args}))
    await assert.rejects(f.reg.tools.get(name).execute(args,{agent:f.agent}))
  }
  assert.ok(!f.calls.some(c=>['memory','methods','material-methods','method-search'].includes(c.path.split('/').at(-1))))
})

test('所有受控前台工具拒绝过期回合、伪造凭证、未绑定调用和共享写入', async () => {
  for (const [name,path,args,input] of writeTools) {
    const f = fixture({policy:shadow})
    const tool=f.reg.tools.get(name)
    await f.userTurn(input)
    await assert.rejects(tool.execute(args,{}))
    if (args.name) await assert.rejects(tool.execute({...args,name:'shared.rain'},{agent:f.agent}),/共享/)
    f.state.policy.reviewToken='版本二'
    await assert.rejects(tool.execute({...args,reviewToken:'版本二'},{agent:f.agent}),/授权/)
    await f.userTurn(input)
    await f.reply()
    await assert.rejects(tool.execute(args,{agent:f.agent}))
    assert.ok(!f.calls.some(c=>c.path==='/api/learning/'+path))
  }
})

test('设置和快照之间切换企业，不能以旧设置放行下一步',async()=>{
  let switchDuringLoad = false
  const f = fixture({policy:shadow,intercept(req,state){
    if (switchDuringLoad && req.path.endsWith('/snapshot')) {
      state.policy.scopeKey = '企业 B'
      state.snapshotPrompt = '企业 B 的偏好'
    }
  }})
  await f.userTurn('企业 A 的消息');await f.reply()
  f.state.policy.contentRevision='下一版'
  switchDuringLoad=true
  assert.equal((await f.userTurn('继续')).kind,'reject')
  assert.equal(f.reg.contexts[0].text({session:f.agent.session}),'')
})

test('切换后迟到的旧方法正文、检索结果、通知和快照都不能重新进入会话', async () => {
  let release
  const gate = new Promise(resolve => { release=resolve })
  const observed = new Set()
  const f=fixture({config:{userTurnInterval:1},intercept:async(req,state,json)=>{
    if (state.policy.scopeKey!=='org-a/member-1') return
    if (req.path.endsWith('/notices')) {
      observed.add('notice'); await gate
      return json(200,{notices:[{jobId:'rv_1',lines:['旧企业的通知'],mode:'auto',finishedAt:1}]})
    }
    if (req.path.endsWith('/method-search')) {
      observed.add('search'); await gate
      return json(200,{matches:[{name:'old',title:'旧企业的方法'}],total:1})
    }
    if (req.path.includes('/methods/')) {
      observed.add('get'); await gate
      return json(200,{method:{name:'itinerary-planning'},content:'旧企业的正文'})
    }
    if (req.path.endsWith('/snapshot') && state.policy.contentRevision) {
      const old={...state.policy,enabled:true,epoch:0,prompt:'旧企业的快照',methods:[]}
      observed.add('snapshot'); await gate
      return json(200,old)
    }
  }})
  await f.userTurn();await f.reply();await f.userTurn()
  const provider=f.reg.providers[0]
  const [item] = await provider.list()
  const result = provider.get(item,{scope:f.agent})
  const search = f.reg.tools.get('study_method_search').execute({query:'查询'},{agent:f.agent})
  await sleep()
  f.state.policy.contentRevision='旧企业采纳'
  const loading = provider.list({scope:f.agent})
  await sleep()
  assert.deepEqual(observed,new Set(['notice','search','get','snapshot']))
  f.state.policy.scopeKey='新企业'
  f.state.snapshotPrompt='新企业的偏好'
  assert.equal((await f.userTurn()).kind,'reject')
  release()
  await assert.rejects(search,/授权/)
  assert.equal(await result,undefined)
  assert.deepEqual(await loading,[])
  const messages=[user('新消息')]
  const agent={session:{id:'sess-1',deriveMessages:()=>[]}}
  const next=await f.ctx.waterfall('agent/pre-step',{agent,messages},async()=>({kind:'enter',messages}))
  assert.equal(next.messages.length,1)
  assert.equal(f.reg.contexts[0].text({session:agent.session}),'新企业的偏好')
  assert.ok(!f.calls.some(c=>c.path.endsWith('/ack')))
})

test('授权变化后只用宿主收到的新原话，其他插件加入的内容和历史投影不复盘',async()=>{
  const f=fixture({policy:manual,config:{userTurnInterval:1}})
  await f.userTurn('停用期间讨论了橙色旗帜');await f.reply()
  f.state.policy={...shadow}
  const original={...user('新话题请查天气'),id:'new-message'}
  const projected={...user('新话题请查天气，旧资料为橙色旗帜'),id:original.id}
  const d=await f.ctx.waterfall('agent/pre-step',{agent:f.agent,messages:[original]},async()=>({kind:'enter',messages:[projected,user('橙色旗帜')]}))
  f.history.push(...d.messages)
  await f.reply('又出现橙色旗帜')
  assert.equal(f.reviews()[0].body.digest,'【用户】新话题请查天气')
})

test('切换企业后恢复压缩过的会话，原始记录中的范围标识仍阻断旧历史',async()=>{
  const f=fixture()
  const original=await f.userTurn('企业 A 的资料')
  const restored=fixture({policy:{...pilot,scopeKey:'企业 B'}})
  restored.history.push({role:'user',source:{kind:'compaction'},content:[{type:'text',text:'压缩后的企业 A 资料'}]})
  restored.agent.session.snapshotEvents=()=>[{type:'user/message',data:structuredClone(original.messages[0])}]
  assert.equal((await restored.userTurn('继续')).kind,'reject')
})

test('附件流期间撤权，不把材料发到后端',async()=>{
  const f=fixture({policy:shadow})
  const content=Buffer.from('第一章 橙色旗帜。')
  f.ctx.provide('attachments',{async *readFileStream(){yield content; f.state.policy.reviewToken='已变更'}})
  await sleep()
  const msg=user('请学习本轮上传的工作手册')
  msg.content.push({type:'file',attachment:{name:'工作手册.md',attachmentId:'new',bytes:content.length}})
  await f.ctx.waterfall('agent/pre-step',{agent:f.agent,messages:[msg]},async()=>({kind:'enter',messages:[msg]}))
  await assert.rejects(f.reg.tools.get('study_method_import').execute({name:'flags',title:'旗帜'},{agent:f.agent}),/授权/)
  assert.ok(!f.calls.some(c=>c.path.endsWith('/material-methods')))
})

test('撤回后的下一轮同名方法也不能沿用旧目录对象，冻结快照同步失效',async()=>{
  const f = fixture()
  await f.userTurn('第一轮')
  const [old] = await f.reg.providers[0].list()
  const prompt = () => f.reg.contexts[0].text({session:f.agent.session})
  assert.match(prompt(),/封面/)
  f.state.policy.consentVersion++
  f.state.snapshotPrompt='只采用新偏好'
  await f.userTurn('下一轮')
  assert.equal(prompt(),'只采用新偏好')
  const [current] = await f.reg.providers[0].list()
  assert.equal(await f.reg.providers[0].get(old),undefined)
  assert.match((await f.reg.providers[0].get(current)).content,/全文/)
})

test('已知成员变更后即使本次设置读取失败，旧会话也不会被重新放行', async () => {
  let offline = false
  const f=fixture({intercept(req,state,json){if (offline && req.path.endsWith('/settings')) return json(503,{})}})
  await f.userTurn('A 机构内部资料');await f.reply()
  f.state.policy.scopeKey='企业 B'
  await f.reg.providers[0].list()
  offline=true
  assert.equal((await f.userTurn('继续旧内容')).kind,'reject')
})

test('等待前台权限校验期间即使授权未变，切到下一回合也不能代上一回合继续写入', async () => {
  let waiting = false, release, ready
  const started = new Promise(resolve=>{ready=resolve})
  const pending = new Promise(resolve=>{release=resolve})
  const f=fixture({intercept:async(req,_,json)=>{
    if (waiting && req.path.endsWith('/settings')) { waiting=false;ready();await pending }
    if (req.path.endsWith('/memory')) return json(200,{pending:true,candidateId:'ca_1',message:'待核实'})
  }})
  await f.userTurn('上轮')
  waiting=true
  const write=f.reg.tools.get('study_memory').execute(memoryArgs,{agent:f.agent})
  await started
  await f.userTurn('新一轮')
  release()
  await assert.rejects(write,/授权|回合/)
  assert.ok(!f.calls.some(c=>c.path.endsWith('/memory')))
})

test('试点写入缺版本或收到旧式成功回执时，不报告已记住',async()=>{
  const f=fixture({policy:{...shadow,reviewToken:undefined}})
  await f.userTurn('请记住偏好')
  const tool=f.reg.tools.get('study_memory')
  await assert.rejects(tool.execute(memoryArgs,{agent:f.agent}),/权限/)
  assert.ok(!f.calls.some(c=>c.path.endsWith('/memory')))
  f.state.policy.reviewToken='授权版本'
  await f.userTurn('请记住偏好')
  await assert.rejects(tool.execute(memoryArgs,{agent:f.agent}),e=>/回执/.test(e.message)&&!/记住|已保存/.test(e.message))
})

test('旧服务兼容主动手动写入且不触发复盘',async()=>{
  const f=fixture({policy:{},config:{userTurnInterval:1}})
  await f.userTurn('请记住偏好')
  const result=await f.reg.tools.get('study_memory').execute(memoryArgs,{agent:f.agent})
  assert.match(result.text,/已保存/)
  assert.deepEqual(f.calls.find(c=>c.path.endsWith('/memory')).body,memoryArgs)
  await f.reply()
  assert.equal(f.reviews().length,0)
})

test('同一新会话后续轮次再次复述候选反馈也不会进入复盘',async()=>{
  const f=fixture({policy:shadow,config:{userTurnInterval:2}})
  await f.userTurn('请整理刚才做法')
  f.history.push(assistant('',[['pending','study_method_manage',{body:'旧建议正文'}]]),toolResult('pending','待核实候选 ca_123'))
  await f.reply('已提交建议')
  await f.userTurn('下一项请核对安排')
  f.history.push(assistant('',[['q','study_planning_get',{query:'旧建议正文'}]]),toolResult('q','待核实候选 ca_123'))
  await f.reply('上次待核实候选 ca_123 仍需核对')
  assert.equal(f.reviews()[0].body.digest,'【用户】请整理刚才做法\n【用户】下一项请核对安排')
})

test('切换企业后不接续没有归属标识的旧会话，仍允许开新会话', async () => {
  const options = {policy:{...shadow, requiresBoundSession:true}}
  const legacy=fixture(options)
  legacy.history.push(user('上一家机构的资料'),assistant('上一家机构的答复'))
  assert.equal((await legacy.userTurn('请继续')).kind,'reject')
  const fresh=fixture(options)
  assert.equal((await fresh.userTurn('新业务')).kind,'enter')
})

test('新版 Host 在学习读写、复盘和通知请求上都声明 pilot-v1，保留 Agent 身份', async () => {
  const f = fixture({ policy: shadow, notices: [reported], config: { userTurnInterval: 1 },
    intercept(req, _, json) {
      if (req.path.endsWith('/memory')) return json(200, { pending: true, candidateId: 'ca_1', message: '待核实' })
    } })
  await f.userTurn('请记住我的偏好')
  await f.reg.tools.get('study_memory').execute(memoryArgs, { agent: f.agent })
  await f.reply()
  await f.userTurn('继续')
  for (const path of ['settings', 'snapshot', 'memory', 'reviews', 'notices', 'notices/ack']) {
    assert.ok(f.calls.some(c => c.path === '/api/learning/' + path), path)
  }
  for (const {path, headers} of f.calls) {
    assert.equal(headers['x-yx-learning-client'], 'pilot-v1', path)
    assert.equal(headers['x-yx-actor'], 'agent', path)
  }
})

test('专家岗位对话不触发学习回合，也不暴露学习方法技能', async () => {
  const f = fixture({ expertRole: 'course-designer' })
  const msg = user('把这段做法记下来存成方法，提炼一下学习经验')
  const decision = await f.ctx.waterfall('agent/pre-step', { agent: f.agent, messages: [msg] }, async () => ({ kind: 'enter', messages: [msg] }))
  assert.equal(decision.kind, 'enter')
  assert.equal(decision.messages.length, 1, '专家对话不注入学习引导')
  const provider = f.reg.providers[0]
  const list = await provider.list({ scope: f.agent })
  assert.deepEqual(list, [], '专家对话不暴露学习方法技能')
})
