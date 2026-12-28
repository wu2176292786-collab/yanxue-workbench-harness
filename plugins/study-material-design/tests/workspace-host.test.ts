import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Readable } from 'node:stream'
import { zstdCompressSync } from 'node:zlib'
import { apply } from '../src/index.ts'

const a = 'p_aaaaaaaaaaaaaaaaaaaa', b = 'p_bbbbbbbbbbbbbbbbbbbb'
const detail = (id: string) => Response.json({ project: { projectId: id, name: id, status: 'active' }, materials: [] })
const error = (status: number) => Response.json({ error: 'backend', message: 'backend error' }, { status })

// Run real host handlers against a fake data backend. No sockets or model calls.
function setup(t: TestContext, current: string | null, backend: (key: string) => Response | Promise<Response>) {
  const home = mkdtempSync(join(tmpdir(), 'yx-workspace-'))
  const stateFile = join(home, 'workspace.json')
  writeFileSync(stateFile, JSON.stringify({ projectId: current, links: { [a]: ['session-a'], [b]: ['session-b'] } }))
  const state = () => JSON.parse(readFileSync(stateFile, 'utf8'))
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = home
  t.after(() => {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    rmSync(home, { recursive: true, force: true })
  })
  const calls: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
    const key = `${init.method} ${url.pathname}${url.search}`
    calls.push(key)
    if (key === 'GET /api/materials') return Response.json({ materials: [] })
    return backend(key)
  })
  let handler: Function
  const tools = new Map()
  const events = new Map<string, Function>()
  const bound = (sessionId: string) => events.get('study-experts/bound-project')!({ sessionId })
  const authorize = (sessionId: string, name: string, kind: string, args: unknown) =>
    events.get('study-experts/authorize-tool')!({ sessionId, name, kind, args })
  const mount = () => apply({
    on: (name: string, callback: Function) => events.set(name, callback),
    bail: (name: string, input: unknown) => events.get(name)?.(input),
    inject() {}, effect: (f: Function) => f(), tools: { register: (tool: any) => tools.set(tool.name, tool) },
    systemPrompt: { context() {} }, skills: { register() {} },
    webServer: { register: (route: any) => { handler = route.handler } },
  } as any, { studyApiBase: 'https://offline.invalid', stateFile })
  mount()
  const send = async (method: string, path: string, body?: object) => {
    const req = Object.assign(Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []), {
      method, url: `/study/api/${path}`, headers: body ? { 'content-type': 'application/json' } : {},
    })
    let status = 0, data: any
    await handler(req, { writeHead: (code: number) => { status = code }, end: (payload: Buffer | string) => { data = JSON.parse(String(payload)) } })
    return { status, data }
  }
  const focus = (projectId: string, sessionId?: string) => send('POST', 'workspace-focus', { projectId, sessionId })
  return { home, stateFile, state, send, focus, calls, mount, tools, bound, authorize, events }
}

test('工作区读取失败只有 404 会回退，最后一个项目已删除时清空选择', async t => {
  let code = 401
  const host = setup(t, a, key => key === 'GET /api/projects?limit=20' ? Response.json({ projects: [] }) : error(code))
  for (code of [401, 403, 500, 503]) {
    assert.equal((await host.send('GET', 'workspace')).status, code)
    assert.equal(host.state().projectId, a)
  }
  assert.deepEqual(host.calls, Array(4).fill(`GET /api/projects/${a}`))
  code = 404
  assert.deepEqual((await host.send('GET', 'workspace')).data, { projectId: null, facts: null, materials: [], materialNames: {}, total: 0 })
  assert.equal(host.state().projectId, null)
})

test('焦点校验失败不改选择或绑会话，慢请求不能覆盖后一次切换', async t => {
  const delayed = Promise.withResolvers<Response>(), started = Promise.withResolvers<void>()
  const host = setup(t, a, key => {
    if (key === `GET /api/projects/${a}`) { started.resolve(); return delayed.promise }
    if (key === `GET /api/projects/${b}`) return detail(b)
    return error(404)
  })
  const initial = host.state()
  assert.equal((await host.focus('not-valid')).status, 400)
  assert.equal((await host.focus('p_unknown', 'session-x')).status, 404)
  assert.deepEqual(host.state(), initial)
  const slow = host.focus(a, 'session-slow')
  await started.promise
  assert.equal((await host.focus(b, 'session-new')).status, 200)
  delayed.resolve(detail(a))
  assert.equal((await slow).status, 409)
  assert.deepEqual(host.state(), { projectId: b, links: { [a]: ['session-a'], [b]: ['session-new', 'session-b'] } })
})

test('旧工作区的回填晚于切换时，响应和磁盘都保留新选择', async t => {
  const delayed = Promise.withResolvers<Response>(), started = Promise.withResolvers<void>()
  const host = setup(t, null, key => {
    if (key === 'GET /api/projects?limit=20') return Response.json({ projects: [{ projectId: a, status: 'active' }] })
    if (key === `GET /api/projects/${a}`) { started.resolve(); return delayed.promise }
    return detail(b)
  })
  const slow = host.send('GET', 'workspace')
  await started.promise
  assert.equal((await host.focus(b)).status, 200)
  delayed.resolve(detail(a))
  assert.equal((await slow).data.projectId, b)
  assert.equal(host.state().projectId, b)
})

test('回退候选在列表和详情请求之间被删除时重新读取，最后一项消失后不保留失效指针', async t => {
  let listed = false
  const host = setup(t, a, key => {
    if (key !== 'GET /api/projects?limit=20') return error(404)
    const projects = listed ? [] : [{ projectId: b, status: 'active' }]
    listed = true
    return Response.json({ projects })
  })
  const result = await host.send('GET', 'workspace')
  assert.equal(result.status, 200)
  assert.equal(result.data.projectId, null)
  assert.equal(host.state().projectId, null)
})

test('删除当前项目后，旧请求和历史日志都不能恢复它，保留其余项目及对话', async t => {
  const delayed = Promise.withResolvers<Response>(), started = Promise.withResolvers<void>()
  const host = setup(t, a, key => {
    if (key === `GET /api/projects/${a}`) { started.resolve(); return delayed.promise }
    if (key === `DELETE /api/projects/${a}`) return Response.json({ ok: true, deleted: a })
    if (key === 'GET /api/projects?limit=20') return Response.json({ projects: [{ projectId: 'p_old', status: 'archived' }, { projectId: b, status: 'active' }] })
    return detail(b)
  })
  const dir = join(host.home, 'sessions', 'test', 'session-history')
  mkdirSync(dir, { recursive: true })
  const file = join(dir, 'session.v4.jsonl.zstd')
  const log = zstdCompressSync(Buffer.from(`${a} ${b}`))
  writeFileSync(file, log)
  assert.deepEqual((await host.send('GET', 'project-sessions')).data.links[a], ['session-a', 'session-history'])
  const old = host.focus(a, 'session-stale')
  await started.promise
  const deleted = await host.send('DELETE', `projects/${a}`)
  assert.deepEqual(deleted, { status: 200, data: { ok: true, deleted: a } })
  delayed.resolve(detail(a))
  assert.equal((await old).status, 404)
  assert.equal(host.state().projectId, null)
  assert.deepEqual(host.state().links, { [b]: ['session-b'] })
  assert.equal(host.bound('session-history'), undefined)
  host.mount()
  assert.deepEqual((await host.send('GET', 'project-sessions')).data.links, { [b]: ['session-b', 'session-history'] })
  assert.deepEqual(readFileSync(file), log)
  assert.deepEqual(host.calls, [`GET /api/projects/${a}`, `DELETE /api/projects/${a}`])
  assert.equal((await host.send('GET', 'workspace')).data.projectId, b)
  assert.equal(host.state().projectId, b)
})

test('删除失败或只删除物料不影响选择和关联，删除非当前项目也不切换', async t => {
  const host = setup(t, a, key => key === `DELETE /api/projects/${a}` ? error(403) : Response.json({ ok: true, deleted: b }))
  const initial = host.state()
  assert.equal((await host.send('DELETE', `projects/${a}`)).status, 403)
  assert.equal((await host.send('DELETE', `projects/${a}/materials/pm_1`)).status, 200)
  assert.deepEqual(host.state(), initial)
  assert.equal((await host.send('DELETE', `projects/${b}`)).status, 200)
  assert.equal(host.state().projectId, a)
  assert.deepEqual(host.state().links, { [a]: ['session-a'] })
})

test('Agent 新建项目会选中并关联会话，查阅其他项目不产生归属（feature-test 问题 3）', async t => {
  // 读取不产生归属：Agent 常为参考读旧项目，若读取即关联，对话会被判给被参考的
  // 项目；归属只在创建、写物料、用户从项目进入对话时建立。这里验证读 a 之后
  // session-agent 只挂在新建项目 b 上，a 的关联保持原样。
  const host = setup(t, a, key => key === 'POST /api/projects' ? detail(b) : detail(a))
  const exec = { agent: { session: { id: 'session-agent' } } }
  await host.tools.get('study_create_project').execute({ name: '示例' }, exec)
  await host.tools.get('study_get_project').execute({ projectId: a }, exec)
  assert.deepEqual(host.state(), { projectId: b, links: { [a]: ['session-a'], [b]: ['session-agent', 'session-b'] } })
})

test('助手保存图片只入库，按唯一清单行关联，不提供代验收工具', async t => {
  const host = setup(t, a, key => {
    if (key === `GET /api/projects/${a}`) return Response.json({ project: { projectId: a }, materials: [
      { id: 'pm_1', materialId: 'poster', status: 'pending' },
      { id: 'pm_2', materialId: 'poster', status: 'pending' },
    ] })
    if (key === 'POST /api/assets/upload') return Response.json({ asset: { id: 'a_123', filename: '海报.png', width: 1, height: 1 } })
    return error(500)
  })
  assert.ok(!host.tools.has('study_complete_material'))
  const tool = host.tools.get('study_register_asset')
  const filePath = join(host.home, 'poster.png')
  writeFileSync(filePath, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jWZkAAAAASUVORK5CYII=', 'base64'))
  const args = { projectId: a, filePath, materialId: 'poster' }
  await assert.rejects(tool.execute(args, {}), /指定唯一/)
  assert.deepEqual(host.calls, [`GET /api/projects/${a}`])
  const result = await tool.execute({ ...args, materialRowId: 'pm_2' }, {})
  assert.equal(result.materialRowId, 'pm_2')
  assert.equal(result.asset.id, 'a_123')
  assert.match(tool.output.render(args, result)[0].text, /尚未验收/)
  assert.deepEqual(host.calls.slice(1), [`GET /api/projects/${a}`, 'POST /api/assets/upload'])
  await tool.execute({ filePath }, {})
  assert.deepEqual(host.calls.slice(3), ['POST /api/assets/upload'])
})

test('专家只使用当前会话唯一、未删除的显式关联，不采纳工作区焦点、历史提及或含糊记录', async t => {
  const host = setup(t, b, () => detail(b))
  assert.equal(host.bound('session-a'), a)
  assert.equal(host.bound('session-new'), undefined)
  assert.equal((await host.focus(b, 'session-a')).status, 200)
  assert.equal(host.bound('session-a'), b)
  for (const state of [
    { links: { [a]: ['s'], [b]: ['s'] } },
    { links: { [a]: ['s'] }, deletedProjectIds: [a] },
    { links: { [a]: 'session' } },
    { links: { 'p_x/../other': ['s'] } },
    { projectId: a }, null,
  ]) {
    writeFileSync(host.stateFile, JSON.stringify(state))
    assert.equal(host.bound('s'), undefined)
  }
})

test('项目工具逐次核验真实会话和操作类型，缺少关联或跨项目时不访问后端、不改归属', async t => {
  const host = setup(t, b, () => detail(b))
  const initial = host.state()
  for (const name of ['study_get_project', 'study_planning_get', 'study_planning_get_handbook']) {
    assert.equal(host.authorize('session-a', name, 'read', { projectId: a }), true)
    assert.match(host.authorize('session-a', name, 'write', { projectId: a }), /权限/)
    assert.match(host.authorize('session-a', name, 'read', { projectId: b }), /项目/)
    assert.match(host.authorize('session-new', name, 'read', { projectId: b }), /关联/)
    for (const args of [{}, { projectId: [a] }, null, []]) {
      assert.equal(typeof host.authorize('session-a', name, 'read', args), 'string')
    }
  }
  for (const name of ['study_register_asset', 'study_create_project', 'study_list_projects', 'approve', 'generate_image', 'toString']) {
    assert.match(host.authorize('session-a', name, 'write', { projectId: a }), /权限/)
  }
  assert.deepEqual(host.calls, [])
  assert.deepEqual(host.state(), initial)
  await host.focus(b, 'session-a')
  assert.match(host.authorize('session-a', 'study_get_project', 'read', { projectId: a }), /项目/)
})

test('咨询只调用已准入的企业资料与智库检索，不能夹带项目或改变操作类型', t => {
  const host = setup(t, null, () => error(500))
  for (const [name, args] of Object.entries({
    study_search_reference_plans: { query: '湿地' },
    study_match_suppliers: { category: 'venue', headcount: 30 },
    study_get_supplier_quotes: { supplierId: 'sp_1', serviceId: 'sv_1' },
    study_rag_query: { query: '湿地' },
  })) {
    assert.equal(host.authorize('session-new', name, 'read', args), true)
    assert.match(host.authorize('session-new', name, 'read', { ...args, projectId: a }), /参数/)
    assert.match(host.authorize('session-new', name, 'write', args), /权限/)
  }
  assert.deepEqual(host.calls, [])
})

test('策划建议、路线写入与审查意见须带版本，不能用写入代替确认或审批', t => {
  const host = setup(t, a, () => error(500))
  for (const [name, payload] of Object.entries({
    study_planning_suggest: { suggestions: [{ kind: 'requirement', field: 'students', value: '30', sourceRef: '任务', excerpt: '30名同学' }] },
    study_planning_query_route: { stops: ['学校', '场馆'], mode: 'driving' },
    study_planning_record_review: { summary: '缺少雨天预案', inputRevision: 0, issues: [] },
  })) {
    const args = { ...payload, projectId: a, expectedRevision: 0 }
    assert.equal(host.authorize('session-a', name, 'write', args), true)
    assert.match(host.authorize('session-a', name, 'read', args), /权限/)
    assert.match(host.authorize('session-b', name, 'write', args), /项目/)
    for (const expectedRevision of [undefined, -1, '0', 1.5]) {
      assert.match(host.authorize('session-a', name, 'write', { ...args, expectedRevision }), /版本/)
    }
    for (const extra of [{ confirmed: true }, { reviewStatus: 'approved' }, { decision: 'accept' }, { actor: 'user' }]) {
      assert.match(host.authorize('session-a', name, 'write', { ...args, ...extra }), /权限/)
    }
  }
  assert.deepEqual(host.calls, [])
})

test('课程研发只能增改课程行程和教学章节，不能删除行程或改资源、报价、联系信息', t => {
  const { authorize } = setup(t, a, () => error(500))
  const update = (patch: object) => authorize('session-a', 'study_planning_update', 'write', {
    projectId: a, expectedRevision: 2, ...patch,
  })
  const lesson = { day: 1, startAt: '09:00', endAt: '10:00', kind: 'course', title: '观察水鸟' }
  assert.equal(update({ itinerary: { upsert: [lesson] } }), true)
  assert.equal(update({ itinerary: { upsert: [lesson] }, courseReason: '增加观察时间' }), true)
  assert.equal(typeof update({ itinerary: { upsert: [lesson] }, action: 'accept', selected: ['1'] }), 'string')
  assert.equal(update({ requestUnlock: 'it_1' }), true)
  assert.equal(typeof update({ requestUnlock: 'it_1', itinerary: { upsert: [lesson] } }), 'string')
  assert.equal(typeof update({ unlock: 'it_1' }), 'string')
  const section = (key: string) => ({ key, content: '记录观察结果' })
  assert.equal(update({ proposalSections: ['m05', 'm07', 'm08', 'm11', 'm12'].map(section) }), true)
  for (const patch of [
    { budget: { upsert: [] } }, { resources: {} }, { requirements: { contact: '甲' } },
    { proposalSections: [section('m05'), section('m09')] }, { proposalSections: [section('m10')] },
    { itinerary: { remove: ['it_1'] } }, { itinerary: { upsert: [{ ...lesson, kind: 'transfer' }] } },
    { itinerary: { upsert: [{ ...lesson, confirmed: true }] } },
  ]) assert.equal(typeof update(patch), 'string')
})

test('手册写章、制作和成果登记沿用项目版本、受众和真实文件约束', t => {
  const { authorize } = setup(t, a, () => error(500))
  const project = { projectId: a, expectedRevision: 4 }
  const draft = { ...project, audience: 'student', chapter: 'tasks', content: '观察记录' }
  assert.equal(authorize('session-a', 'study_planning_write_handbook', 'write', draft), true)
  assert.match(authorize('session-a', 'study_planning_write_handbook', 'write', { ...draft, keepStale: true }), /权限/)
  const render = { ...project, audience: 'student', handbookVersion: 2, format: 'pdf' }
  assert.equal(authorize('session-a', 'study_make_handbook_document', 'generate', render), true)
  assert.match(authorize('session-a', 'study_make_handbook_document', 'generate', { ...render, handbookVersion: 0 }), /版本/)
  const url = '/study/api/projects/' + a + '/planning/handbooks/student/files/v2-r4-' + 'a'.repeat(32) + '/' + 'b'.repeat(64) + '.pdf'
  const save = (patch: object) => authorize('session-a', 'study_planning_record_artifact', 'write', {
    ...project, title: '学生手册', type: 'student_handbook', inputRevision: 4, handbookVersion: 2, url, ...patch,
  })
  assert.equal(save({}), true)
  for (const patch of [
    { inputRevision: undefined }, { handbookVersion: 3 }, { inputRevision: 1 },
    { type: 'proposal' }, { type: 'teacher_handbook' }, { url: url.replace(a, b) },
    { url: 'https://offline.invalid' }, { reviewStatus: 'approved' },
  ]) assert.equal(typeof save(patch), 'string')
})

test('公文只从当前任务的内联正文排版，不接受团单引用、未关联会话或代发参数', t => {
  const { authorize } = setup(t, a, () => error(500))
  const document = { meta: { title: '报价草案' }, sections: [{ heading: '待确认' }] }
  const make = (args: object, session = 'session-a') => authorize(session, 'study_generate_document', 'generate', args)
  assert.equal(make({ document, filename: '报价', maxPages: 1 }), true)
  assert.match(make({ document }, 'session-new'), /关联/)
  for (const args of [{ fromTrip: { tripId: 'other' } }, { document, send: true }, { document, projectId: b }, {}]) {
    assert.equal(typeof make(args), 'string')
  }
})

test('物料专家只能请求原派单工具，未经批准不领取、不生图', async t => {
  const host = setup(t, a, key => key === `GET /api/projects/${a}/studio/sheet`
    ? Response.json({ items: [{ rowId: 'pm_1', run: null }] }) : error(500))
  const args = { projectId: a, rowId: 'pm_1' }
  const name = 'study_generate_approved_image'
  const check = (input: object) => host.authorize('session-a', name, 'generate', input)
  assert.equal(check(args), true)
  for (const extra of [{ approved: true }, { prompt: '替换提示词' }, { model: 'other' }, { rowId: '../' }, { projectId: b }]) {
    assert.equal(typeof check({ ...args, ...extra }), 'string')
  }
  assert.deepEqual(host.calls, [])
  const exec = { signal: new AbortController().signal, agent: { session: { id: 'session-a', header: { cwd: host.home } } } }
  await assert.rejects(host.tools.get(name).execute(args, exec), /不在用户批准/)
  assert.deepEqual(host.calls, [`GET /api/projects/${a}/studio/sheet`])
})

test('物料专家的项目回执只列文案所需事实和清单行，普通调用仍返回完整数据', async t => {
  const facts = { projectId: a, name: '湿地调查', school: '第三小学', theme: '观察候鸟', activityDate: '2027-05-10', headcount: 80 }
  const row = { id: 'pm_1', materialId: 'banner', quantity: 2, status: 'pending' }
  const full = {
    project: { ...facts, userId: '私人账号', tenantId: '私人租户', workspaceId: '私人空间', anonKey: '私人标识', extra: '私人来源' },
    materials: [{ ...row, specs: { note: '私人备注' }, assetId: '私人文件' }],
    extra: '私人字段',
  }
  const host = setup(t, a, () => Response.json(full))
  const tool = host.tools.get('study_get_project')
  const args = { projectId: a }
  const agent = { session: { id: 'session-a' } }
  host.events.set('study-experts/active-role', ({ agent: owner }: any) => owner === agent ? 'material-designer' : undefined)
  const value = await tool.execute(args, { agent })
  assert.deepEqual(value.project, facts)
  assert.deepEqual(value.materials, [row])
  const text = tool.output.render(args, value)[0].text
  assert.doesNotMatch(JSON.stringify([value, text]), /私人/)
  for (const field of ['湿地调查', '第三小学', '观察候鸟', '2027-05-10', 'pm_1', 'banner']) assert.ok(text.includes(field))
  const ordinary = await tool.execute(args, { agent: { session: { id: 'session-a' } } })
  assert.deepEqual(ordinary, full)
  assert.equal(tool.output.render(args, ordinary)[0].text, '湿地调查：banner×2')
})

test('课程草稿分别报告空修改、数组、空 upsert、非课程段、day 类型和非法章节', t => {
  const {authorize} = setup(t,a,()=>error(500))
  const update = (patch:object) => authorize('session-a','study_planning_update','write',{projectId:a,expectedRevision:4,...patch})
  assert.match(update({}), /没有修改/)
  assert.match(update({itinerary:[]}), /对象/)
  assert.match(update({itinerary:{upsert:[]}}), /upsert/)
  assert.match(update({itinerary:{upsert:[{kind:'meal'}]}}), /course/)
  assert.match(update({itinerary:{upsert:[{day:"1"}]}}), /day/)
  assert.match(update({proposalSections:[{key:'m01',content:'a'}]}), /m05/)
})

test('自动关联不抢占历史会话，拒绝已切换的项目和并发旧请求',async t=>{
  const host=setup(t,a,async key=>detail(key.endsWith(b)?b:a))
  const link=(projectId:string,sessionId:string)=>host.send('POST','workspace-focus',{projectId,sessionId,auto:true})
  assert.equal((await link(a,'session-b')).status,409)
  assert.equal((await link(b,'session-unowned')).status,409)
  assert.equal(host.bound('session-b'),b)
  assert.equal(host.state().projectId,a)
  assert.equal((await link(a,'session-fresh')).status,200)
  assert.equal(host.bound('session-fresh'),a)
})
