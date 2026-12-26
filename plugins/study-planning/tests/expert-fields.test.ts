import assert from 'node:assert/strict'
import { test } from 'node:test'
import { apply } from '../src/host/index.ts'

function fixture(data: unknown, status = 200, methods: string[] = []) {
  const tools = new Map<string, any>()
  const roles = new WeakMap<object, string>()
  apply({
    tools: { register: (tool: any) => tools.set(tool.name, tool) },
    skills: { register: () => () => {} }, effect: (fn: () => void) => fn(),
    bail: (event: string, { agent }: any) => event === 'study-experts/active-role' ? roles.get(agent) : event === 'study-experts/draft-task' ? 'message-1' : undefined,
  } as any, { studyApiBase: 'http://backend.test', fetchImpl: async (_, init) => {
    assert.equal(new Headers(init?.headers).get('x-yx-actor'), 'agent')
    methods.push(init!.method!)
    return Response.json(data, { status })
  } })
  return async (role: string | undefined, name: string, args = {}) => {
    const agent = {}
    if (role) roles.set(agent, role)
    const tool = tools.get('study_planning_' + name)
    const input = { projectId: 'p_1', ...args }
    const result = await tool.execute(input, { agent })
    assert.deepEqual(tool.output.render(input, result), [{ type: 'text', text: result.text }])
    assert.deepEqual(result, JSON.parse(JSON.stringify(result)))
    return result
  }
}

const snap = {
  projectId: 'p_1', projectName: '湿地', revision: 7, persisted: true, ahead: 'handbook',
  fields: { grade: { label: '年级' }, contact: { label: '联系人' }, budgetPerHead: { label: '预算', type: 'money' } },
  requirements: {
    grade: { value: '五年级', status: 'confirmed', source: 'user', sourceRef: '私人来源' },
    contact: { value: '私人号码', status: 'confirmed' }, specialCare: { value: '私人照护' },
    budgetPerHead: { value: 30000, status: 'confirmed' }, students: { value: 60 },
  },
  itinerary: [{ itemId: 'it_1', title: '观鸟', day: 1, objective: '辨识水鸟' }],
  resources: [{ resourceId: 'rs_1', name: '观鸟站', capacity: '60人', contact: '私人电话', note: '私人备注' }],
  budgetItems: [{ itemId: 'bi_1', name: '门票', quantityMilli: 1000, unit: '人', unitPriceMinor: 87654,
    priceSource: 'quote', note: '私人出处', hubRef: { quoteId: 'q_1', snapshot: { supplierName: '私人供应商' } } }],
  budget: { costMinor: 87654, remainingMinor: 12345, subtotals: { bi_1: 87654 }, complete: true },
  proposal: [
    { key: 'm06', title: '课程安排', facts: '行程表', section: { content: '观察记录', source: 'user', revision: 6 } },
    { key: 'm09', title: '活动准备', facts: '内部成本表', section: { content: '准备望远镜', programFacts: true } },
    { key: 'm10', title: '安全', facts: '私人号码', section: { content: '私人号码', source: 'user' } },
  ],
  stages: [{ key: 'proposal', status: 'done', confirmedRevision: 6 }],
  artifacts: [{ type: 'budget_sheet', title: '内部表', url: '/内部链接' }],
  quality: { hardPass: false, issues: [{ severity: 'blocker', message: '内部金额', gate: 'G1' }] },
  review: { issues: [], summary: '内部审查' }, events: [{ detail: '私人事件' }], extra: '内部新增字段',
}
const privateData = /私人|内部|87654|876\.54|12345|123\.45/

test('手册、课程和安全专家只读取必要方案与确认状态，普通会话仍按原样返回', async () => {
  const run = fixture(snap)
  for (const role of ['handbook-designer', 'course-designer', 'safety-reviewer']) {
    const plan = await run(role, 'get', { includeProposal: true, role: 'cost-estimator' })
    assert.doesNotMatch(JSON.stringify(plan), privateData)
    assert.equal(plan.requirements.budgetPerHead, undefined)
    assert.equal(plan.revision, 7)
    assert.equal(plan.projectId, 'p_1')
    assert.equal(plan.itinerary[0].itemId, 'it_1')
    assert.equal(plan.stages[0].confirmedRevision, 6)
    assert.equal(plan.quality.hardPass, false)
    assert.match(plan.text, /行程表/)
    assert.match(plan.text, /观察记录/)
    assert.equal(plan.proposal[0].section.source, 'user')
  }
  assert.doesNotMatch(JSON.stringify(await run('course-designer', 'get')), /观察记录/)
  const normal = await run(undefined, 'get', { includeProposal: true })
  assert.match(normal.text, /私人号码/)
  assert.equal(normal.budget.costMinor, 87654)
})

test('课程师读取白名单纯备课字段来源和直写规则，其他岗位不得到额外数据', async () => {
  const data = { ...snap, itinerary: [{ itemId: 'it_1', kind: 'course', title: '观鸟', objective: '辨识水鸟',
    activity: null, assessment: '', resourceNeeds: '', risk: '只观察',
    fieldSources: { activity: 'empty', assessment: 'empty', objective: 'agent', risk: 'agent', title: 'user',
      resourceNeeds: 'internal', contact: 'user', bogus: '内部' } }] }
  const course = await fixture(data)('course-designer', 'get')
  assert.deepEqual(course.itinerary[0].fieldSources, {
    activity: 'empty', assessment: 'empty', objective: 'agent', risk: 'agent', title: 'user',
  })
  assert.match(course.courseEditRule, /agent.*activity\/assessment\/objective.*empty.*null.*其余字段受保护/)
  assert.doesNotMatch(JSON.stringify(course), /internal|内部|contact|bogus/)
  for (const role of ['planning-designer', 'handbook-designer', 'resource-coordinator', 'cost-estimator', 'safety-reviewer', 'unknown']) {
    const other = await fixture(data)(role, 'get')
    assert.equal(other.itinerary?.[0]?.fieldSources, undefined)
    assert.equal(other.courseEditRule, undefined)
  }
})

test('策划师看校方预算，成本师能核算明细，计调师看点位，安全员核查应急安排', async () => {
  const run = fixture(snap)
  const planner = await run('planning-designer', 'get')
  assert.equal(planner.requirements.budgetPerHead.value, 30000)
  assert.doesNotMatch(JSON.stringify(planner), privateData)
  const cost = await run('cost-estimator', 'get', { includeProposal: true })
  assert.equal(cost.budgetItems[0].unitPriceMinor, 87654)
  assert.equal(cost.budgetItems[0].hubRef.quoteId, 'q_1')
  assert.equal(cost.budget.subtotals.bi_1, 87654)
  assert.match(cost.text, /87654/)
  assert.doesNotMatch(JSON.stringify(cost), /私人|内部|观察记录/)
  const route = await run('resource-coordinator', 'get', { includeProposal: true })
  assert.equal(route.revision, 7)
  assert.equal(route.resources[0].capacity, '60人')
  assert.doesNotMatch(JSON.stringify(route), /私人|内部|观察记录|87654|12345/)
  const safety = await run('safety-reviewer', 'get')
  assert.equal(safety.emergency.contactRegistered, true)
  assert.equal(safety.emergency.insuranceListed, false)
  assert.doesNotMatch(JSON.stringify(await run('unknown', 'get')), /五年级|观鸟|私人|内部/)
})

test('课程修改、安全审查和手册登记只返回保存结果，计调仅附本次路线', async () => {
  const transportRoute = {
    routeId: 'tr_1', mode: 'driving', totalDistanceMeters: 5000, totalDurationSeconds: 600, totalBusMinutes: 12,
    stops: [{ name: '学校' }, { name: '湿地' }], legs: [{ from: '学校', to: '湿地', distanceMeters: 5000, durationSeconds: 600 }],
    note: '私人备注',
  }
  const run = fixture({ ...snap, changed: true, artifact: { artifactId: 'a_1', stale: true, staleReason: '内部原因' },
    transportRoute, impact: { staleArtifacts: [{ title: '内部表' }] } })
  const version = { expectedRevision: 6 }
  const updated = await run('course-designer', 'update', { ...version, proposalSections: [{ key: 'm05', content: '目标' }] })
  const review = await run('safety-reviewer', 'record_review', { ...version, summary: '复核' })
  const file = await run('handbook-designer', 'record_artifact', { ...version, inputRevision: 6,
    type: 'teacher_handbook', title: '教师', handbookVersion: 2, url: '/files/t.pdf' })
  const route = await run('resource-coordinator', 'query_route', { ...version, stops: ['学校', '湿地'] })
  for (const output of [updated, review, file, route]) {
    assert.doesNotMatch(JSON.stringify(output), privateData)
    assert.equal(output.revision, 7)
    assert.equal(output.changed, true)
    assert.equal(output.requirements, undefined)
  }
  assert.match(review.text, /不是系统检查通过/)
  assert.equal(file.artifact.artifactId, 'a_1')
  assert.equal(file.artifact.stale, true)
  assert.equal(route.transportRoute.routeId, 'tr_1')
  assert.match(route.text, /大巴按 12 分钟/)
  assert.match(route.text, /估/)
  const replay = await fixture({ ...snap, replayed: true })('resource-coordinator', 'query_route', { ...version, stops: ['学校', '湿地'] })
  assert.doesNotMatch(JSON.stringify(replay), privateData)
  assert.match(replay.text, /没有重复查询/)
})

test('教师手册读取和逐章写入保留版本与手改标识，不回传联络人、照护及旧版混排内容', async () => {
  const book = { projectId: 'p_1', audience: 'teacher', revision: 9, version: 4, ready: false,
    keys: ['staffing', 'schedule', 'emergency'], facts: { contact: '私人号码', students: 60, fees: '内部表' },
    chapterFacts: { staffing: '项目联系人：私人号码', emergency: '特殊照护要求：私人照护', schedule: '行程表' },
    chapters: {
      staffing: { content: '私人号码', source: 'user', stale: true },
      schedule: { content: '按时集合', programFacts: true, extra: '内部新增字段' },
    } }
  const run = fixture(book)
  for (const result of [await run('handbook-designer', 'get_handbook', { audience: 'teacher' }),
    await fixture({ ...book, changed: true })('handbook-designer', 'write_handbook', { audience: 'teacher', chapter: 'schedule', content: '按时集合', expectedRevision: 8 })]) {
    assert.doesNotMatch(JSON.stringify(result), privateData)
    assert.equal(result.version, 4)
    assert.equal(result.revision, 9)
    assert.equal(result.facts.students, 60)
    assert.equal(result.chapterFacts.schedule, '行程表')
    assert.equal(result.chapters.staffing.source, 'user')
    assert.equal(result.chapters.schedule.content, '按时集合')
  }
  assert.equal((await run(undefined, 'get_handbook', { audience: 'teacher' })).facts.contact, '私人号码')
})

test('业务拒绝仍然生效，专家只取得可操作的原因，不回显原有私密值', async () => {
  const run = fixture({ error: 'confirmed_field', message: '已确认为「私人号码」' }, 409)
  await assert.rejects(run('course-designer', 'update', { expectedRevision: 6 }), (e: Error) => {
    assert.doesNotMatch(e.message, /私人号码/)
    assert.match(e.message, /已确认/)
    return true
  })
  await assert.rejects(run(undefined, 'update', { expectedRevision: 6 }), /私人号码/)
})

test('显式复制到正文的联系方式与报价不能从允许的方案和手册字段回流', async () => {
  const run = fixture({ ...snap, proposal: [{ key: 'm05', title: '学习目标', section: {
    content: '观察候鸟。\n值班：私人号码\n采购成本 876.54 元，毛利 123.45 元。', source: 'user', programFacts: true,
  } }] })
  const result = await run('handbook-designer', 'get', { includeProposal: true })
  assert.doesNotMatch(JSON.stringify(result), privateData)
  assert.match(result.text, /观察候鸟/)
  const book = await fixture({ projectId: 'p_1', audience: 'teacher', revision: 9, version: 4, keys: ['guidance'],
    facts: { contact: '私人号码' }, chapters: { guidance: { content: '老师到场。\n值班：私人号码', source: 'user' } } })
    ('handbook-designer', 'get_handbook', { audience: 'teacher' })
  assert.doesNotMatch(JSON.stringify(book), privateData)
  assert.match(book.text, /老师到场/)
})

test('课程师修改已有行程先核对同版原类型，不能把交通改为课程或混入越权项', async () => {
  const methods: string[] = []
  const run = fixture({ ...snap, changed: false, itinerary: [{ itemId: 'it_1', kind: 'course' }, { itemId: 'it_2', kind: 'transfer' }] }, 200, methods)
  const update = (upsert: unknown[], expectedRevision = 7) =>
    run('course-designer', 'update', { expectedRevision, itinerary: { upsert } })
  for (const rows of [
    [{ itemId: 'it_2', title: '改名' }],
    [{ itemId: 'it_1', title: '观鸟' }, { itemId: 'it_2', kind: 'course' }],
    [{ itemId: 'it_missing', kind: 'course' }],
    [{ itemId: 'it_1', kind: 'meal' }],
  ]) await assert.rejects(update(rows), /课程/)
  assert.ok(!methods.includes('PATCH'))
  assert.equal((await update([{ itemId: 'it_1', title: '观鸟' }], 6)).unverified, true)
  assert.deepEqual(methods.slice(-3), ['GET', 'PATCH', 'GET'])
  methods.length = 0
  await update([{ itemId: 'it_1', title: '观鸟' }])
  await update([{ title: '测绘', kind: 'course' }])
  await run(undefined, 'update', { expectedRevision: 7, itinerary: { upsert: [{ itemId: 'it_2', title: '乘车' }] } })
  assert.deepEqual(methods, ['GET', 'PATCH', 'PATCH', 'PATCH'])
})

test('省略货币符号的报价和匹配成本行的单价、小计仍隐藏，教学数量与日期保留', async () => {
  const run = fixture({ ...snap, budget: { ...snap.budget, subtotals: { bi_1: 175308 } },
    proposal: [{ key: 'm05', title: '学习目标', section: {
      content: '门票 876.54\n门票合计 1,753.08\n内部报价：876.54\n车费 381\n门票 60 张，6 月 15 日观察水鸟。\n人均 2 张记录纸。',
    } }] })
  const result = await run('course-designer', 'get', { includeProposal: true })
  assert.doesNotMatch(JSON.stringify(result), /876|753|381/)
  assert.match(result.text, /门票 60 张，6 月 15 日观察水鸟。/)
  assert.match(result.text, /人均 2 张记录纸。/)
})

test('未知岗位不能借用课程修改或读取手册，拒绝发生在请求业务后端之前', async () => {
  const methods: string[] = []
  const run = fixture(snap, 200, methods)
  await assert.rejects(run('unknown', 'update', { expectedRevision: 7, itinerary: { upsert: [{ kind: 'course' }] } }), /权限/)
  await assert.rejects(run('unknown', 'get_handbook', { audience: 'teacher' }), /权限/)
  assert.deepEqual(methods, [])
})

test('课程工具保留整批暂停的具体原因，过滤错误中夹带的敏感信息', async () => {
  const tools = new Map<string, any>()
  const calls: string[] = []
  apply({
    tools: { register: (tool: any) => tools.set(tool.name, tool) },
    skills: { register: () => () => {} }, effect: (fn: () => void) => fn(),
    bail: (event: string) => event === 'study-experts/draft-task' ? 'message-1' : 'course-designer',
  } as any, { studyApiBase: 'http://backend.test', fetchImpl: async (_, init) => {
    calls.push(init!.method!)
    if (init?.method === 'GET') return Response.json({ ...snap, itinerary: [{ ...snap.itinerary[0], kind: 'course' }] })
    const payload = JSON.parse(String(init?.body))
    assert.equal(payload.courseReason, '增加观察时间')
    const [{ endAt }] = payload.itinerary.upsert
    if (!endAt) return Response.json({ ...snap, revision: 8, changed: true })
    return Response.json({ error: 'course_confirmation_required', message: '私人号码',
      restricted: [{ itemId: 'it_1', field: 'endAt', reason: 'schedule' }, { itemId: 'it_1', field: '私人', reason: '内部' }],
    }, { status: 409 })
  } })
  const update = (patch: object) => tools.get('study_planning_update').execute({
    projectId: 'p_1', expectedRevision: 7, courseReason: '增加观察时间', itinerary: { upsert: [{ itemId: 'it_1', ...patch }] },
  }, { agent: {} })
  assert.match((await update({ objective: '辨认候鸟' })).text, /已保存/)
  for (const patch of [{ endAt: '11:30' }, { objective: '辨认候鸟', endAt: '11:30' }]) {
    await assert.rejects(update(patch), (err: Error) => {
      assert.match(err.message, /整批.*未保存.*it_1.*结束时间.*时长.*用户确认/)
      assert.match(err.message, /待用户确认的课程建议可能已保存.*未见回执前不判断/)
      assert.doesNotMatch(err.message, /项目毫无|没有任何待确认建议/)
      assert.doesNotMatch(err.message, privateData)
      return true
    })
  }
  assert.deepEqual(calls, ['GET', 'PATCH', 'GET', 'PATCH', 'GET', 'PATCH'])
})

test('课程回执区分原保存版本与最新版本，已有课和新增课均可重放', async () => {
  const methods: string[] = []
  const run = fixture({ ...snap, revision: 9, savedRevision: 8, replayed: true, changed: false }, 200, methods)
  for (const row of [{ itemId: 'it_1', objective: '记录' }, { kind: 'course', title: '测绘' }]) {
    const result = await run('course-designer', 'update', { expectedRevision: 7, itinerary: { upsert: [row] } })
    assert.equal(result.savedRevision, 8)
    assert.equal(result.revision, 9)
    assert.match(result.text, /上次修改已保存.*第 8 版.*当前.*第 9 版/)
    assert.doesNotMatch(JSON.stringify(result), privateData)
  }
  assert.equal(methods.filter(m => m === 'PATCH').length, 2)
  const old = await fixture({ ...snap, revision: 9, replayed: true })('course-designer', 'update', {
    expectedRevision: 7, itinerary: { upsert: [{ kind: 'course', title: '测绘' }] },
  })
  assert.doesNotMatch(old.text, /第 8 版/)
})

test('工作台在当前会话和项目中展示原回执与最新课程入口，不推测缺失版本', async () => {
  const { registerTsx } = await import('./load-tsx.ts')
  const hook = registerTsx()
  const { AgentActivity } = await import('../src/client/Studio.tsx')
  hook.deregister()
  const { createElement } = await import('react')
  const { renderToStaticMarkup } = await import('react-dom/server')
  const show = async (savedRevision?: number, sessionId = 's') => {
    const { text } = await fixture({ ...snap, revision: 9, savedRevision, replayed: true, changed: false })(
      'course-designer', 'update', { expectedRevision: 7, itinerary: { upsert: [{ kind: 'course', title: '测绘' }] } })
    const call = { name: 'study_planning_update', refs: { projectId: 'p_1' }, status: 'succeeded', output: text.replace(/\s+/g, ' ') }
    return renderToStaticMarkup(createElement(AgentActivity, { sessionId, projectId: 'p_1', revision: 9,
      useProjection: () => ({ sessionId: 's', activeTurn: null, calls: [call] }), onLatest() {} }))
  }
  assert.match(await show(8), /上次修改已保存.*第 8 版.*当前.*第 9 版.*查看最新内容/)
  assert.doesNotMatch(await show(), /第 8 版/)
  assert.equal(await show(8, 'other'), '')
})

test('课程工具只解释白名单冲突时段和转场分钟，不回显核实备注', async () => {
  const input = { expectedRevision: 7, itinerary: { upsert: [{ title: '观鸟', day: 1, startAt: '10:00', endAt: '11:00' }] } }
  const expert = { day: 1, startAt: '10:00', endAt: '11:00', previousStartAt: '09:00', previousEndAt: '10:30', note: '私人号码' }
  const denied = fixture({ error: 'course_infeasible', message: '内部金额', courseChecks: [
    { kind: 'block', message: '私人依据', expert: { ...expert, code: 'overlap' } },
    { kind: 'block', expert: { ...expert, code: 'transfer_short', previousEndAt: '09:40', required: 30, available: 20 } },
    { kind: 'block', expert: { ...expert, code: 'overlap', startAt: '私人号码' } },
  ] }, 409)
  await assert.rejects(denied('course-designer', 'update', input), (err: Error) => {
    assert.match(err.message, /未保存.*09:00.*10:30.*10:00.*11:00.*重叠.*20 分钟.*30 分钟.*调整/)
    assert.doesNotMatch(err.message, privateData)
    return true
  })
  const pending = fixture({ ...snap, revision: 8, changed: true, courseChecks: [{ kind: 'pending', message: '内部备注',
    expert: { ...expert, code: 'transfer_pending', previousEndAt: '09:40', available: 20 } }] })
  const receipt = await pending('course-designer', 'update', input)
  assert.match(receipt.text, /已保存.*转场.*待核实/s)
  assert.doesNotMatch(JSON.stringify(receipt), privateData)
})

test('EXP12 转场回执区分场内步行与车程，步行缺口不误报为车程待核实', async () => {
  const input = { expectedRevision: 7, itinerary: { upsert: [{ title: '课间茶歇', day: 1, startAt: '10:00', endAt: '11:00' }] } }
  const check = (mode: string, basis: string) => ({ kind: 'pending', message: '内部备注', expert: {
    code: 'transfer_pending', day: 1, startAt: '10:00', endAt: '11:00', previousEndAt: '09:40', available: 20, mode, basis } })
  const save = fixture({ ...snap, revision: 8, changed: true, courseChecks: [check('walk', '内部实走记录'), check('vehicle', '内部车队记录')] })
  const receipt = await save('course-designer', 'update', input)
  assert.match(receipt.text, /20 分钟，场内步行待核实/)
  assert.match(receipt.text, /20 分钟，车程待核实/)
  assert.doesNotMatch(JSON.stringify(receipt), privateData)
  assert.doesNotMatch(JSON.stringify(receipt), /内部实走记录|内部车队记录/)
})

test('整课锁定后课程研发师只能单独申请，不能修改目标或获取锁定者身份', async () => {
  const methods: string[] = []
  const run = fixture({ ...snap, itinerary: [{ itemId: 'it_1', kind: 'course' }],
    courseLocks: { it_1: { status: 'locked', history: [{ by: '私人' }] } } }, 200, methods)
  const view = await run('course-designer', 'get')
  assert.equal(view.itinerary[0].lockStatus, 'locked')
  assert.doesNotMatch(view.text, /私人/)
  const update = (patch: object) => run('course-designer', 'update', { expectedRevision: 7, ...patch })
  const itinerary = { upsert: [{ itemId: 'it_1', objective: '认识三种水鸟' }] }
  await assert.rejects(update({ itinerary }), /锁定/)
  await assert.rejects(update({ requestUnlock: 'it_1', itinerary }), /单独/)
  const result = await update({ requestUnlock: 'it_1' })
  assert.match(result.text, /已申请解锁/)
  assert.doesNotMatch(result.text, /私人/)
  assert.deepEqual(methods, ['GET', 'GET', 'POST'])
})

test('仅剩项目内容时专家只读核对当前课程，不推测原批次的保存结果', async () => {
  const methods: string[] = []
  const run = fixture(snap, 200, methods)
  const result = await run('course-designer', 'get')
  assert.deepEqual(methods, ['GET'])
  assert.equal(result.itinerary[0].title, '观鸟')
  assert.equal(result.savedRevision, undefined)
  assert.doesNotMatch(result.text, /上次修改已保存|保存失败|私人/)
})

test('课程工具区分容量未知、超限和通过，不能替人核实或读取依据', async () => {
  const input = { expectedRevision: 7, itinerary: { upsert: [{ title: '标本课', location: '候鸟馆', day: 1, startAt: '10:00', endAt: '11:00' }] } }
  const expert = { day: 1, startAt: '10:00', endAt: '11:00', required: 120, basis: '内部备注' }
  const pending = fixture({ ...snap, revision: 8, changed: true, courseChecks: ['capacity_pending', 'venue_pending'].map(code => ({ expert: { ...expert, code } })) })
  const receipt = await pending('course-designer', 'update', input)
  assert.match(receipt.text, /120 人.*容量待核实.*档期待核实/s)
  assert.doesNotMatch(receipt.text, /内部备注/)
  const denied = fixture({ error: 'course_infeasible', courseChecks: [{ expert: { ...expert, code: 'capacity_short', available: 80 } }] }, 409)
  await assert.rejects(denied('course-designer', 'update', input), /120 人.*80 人.*轮转/)
  const approved = fixture({ ...snap, revision: 8, changed: true, courseChecks: [] })
  assert.doesNotMatch((await approved('course-designer', 'update', input)).text, /容量待核实|容量不足/)
  await assert.rejects(approved('course-designer', 'update', { ...input, resources: { upsert: [{ availability: 'confirmed' }] } }))
})

test('课程工具区分先修缺失、逆序、待核实和教学建议，不转发人工依据', async () => {
  const input = { expectedRevision: 7, itinerary: { upsert: [{ title: '实践', day: 1, startAt: '10:00', endAt: '11:00' }] } }
  const check = (code: string) => ({ message: '内部要求', expert: { code, day: 1, startAt: '10:00', endAt: '11:00', basis: '内部依据' } })
  for (const code of ['prerequisite_missing', 'prerequisite_order']) {
    const denied = fixture({ error: 'course_infeasible', courseChecks: [check(code)] }, 409)
    await assert.rejects(denied('course-designer', 'update', input), (error: Error) => {
      assert.match(error.message, code === 'prerequisite_missing' ? /未保存.*10:00.*先修.*缺失/ : /未保存.*10:00.*先修.*顺序/)
      assert.doesNotMatch(error.message, /内部/)
      return true
    })
  }
  const save = fixture({ ...snap, revision: 8, changed: true, courseChecks: ['prerequisite_pending', 'objective_vague', 'activity_single'].map(check) })
  const receipt = await save('course-designer', 'update', input)
  assert.match(receipt.text, /已保存.*先修.*待核实.*交付.*教学建议.*目标.*活动/s)
  assert.doesNotMatch(receipt.text, /内部/)
})

test('EXP12 安全、计调、成本看到历史路线告警且不接收误配里程或地址',async()=>{
  const run = fixture({...snap, transport:[{routeId:'tr_bad',unverified:true,totalBusMinutes:51,stops:[
    {input:'青禾古桥研学基地',name:'研学公寓',address:'私人地址'}]}]})
  for(const role of ['safety-reviewer','resource-coordinator','cost-estimator']){
    const v=await run(role,'get')
    assert.match(v.text,/地点不符/)
    assert.doesNotMatch(v.text,/私人地址|totalBusMinutes/)
  }
})

test('EXP12 计调可核对错配站序和候选，隐藏地址、联系方式和内部错误',async()=>{
  const run = fixture({ error:'route_unverified',message:'内部错误',candidate:{
    position:2,name:'研学公寓',city:'杭州',address:'私人地址',tel:'13812345678'} },400)
  await assert.rejects(run('resource-coordinator','query_route',{expectedRevision:6,stops:['学校','基地']}),(e:Error)=>{
    assert.match(e.message,/第 2 站候选.*研学公寓/)
    assert.doesNotMatch(e.message,/私人地址|13812345678|内部错误/)
    return true
  })
})
