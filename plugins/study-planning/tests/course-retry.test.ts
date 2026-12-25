import assert from 'node:assert/strict'
import { test } from 'node:test'
import { apply } from '../src/host/index.ts'

function fixture(fetchImpl: typeof fetch, task = () => 'message-1', role: string | null = 'course-designer') {
  const tools = new Map<string, any>()
  apply({
    tools: { register: (tool: any) => tools.set(tool.name, tool) },
    skills: { register: () => () => {} }, effect: (fn: () => void) => fn(),
    bail: (event: string) => event === 'study-experts/draft-task' ? task() : role ?? undefined,
  } as any, { studyApiBase: 'http://backend.test', fetchImpl })
  return (args: object, signal?: AbortSignal, name = 'update') =>
    tools.get('study_planning_' + name).execute(args, { agent: {}, signal })
}

const draft = () => ({ projectId: 'p_1', expectedRevision: 7, itinerary: { upsert: [{ kind: 'course', title: '观鸟' }] } })
const saved = () => Response.json({ projectId: 'p_1', revision: 8, savedRevision: 8, changed: true })

test('两节锁定时十节原样提交核对，只报告可见的受限项，不拆批重试', async () => {
  const upsert = Array.from({ length: 10 }, (_, i) => ({ itemId: 'it_' + i, objective: '观察叶片' }))
  const attempts: object[] = []
  const run = fixture(async (_, init) => {
    if (init?.method === 'GET') return Response.json({ projectId: 'p_1', revision: 7,
      itinerary: upsert.map(({ itemId }) => ({ itemId, kind: 'course' })),
      courseLocks: { it_8: { status: 'locked' }, it_9: { status: 'pending' } } })
    attempts.push(JSON.parse(String(init?.body)).itinerary)
    return Response.json({ error: 'course_locked', restricted: [
      { itemId: 'it_8', reason: 'locked', by: '私人' }, { itemId: 'it_9', reason: 'locked' },
      { itemId: '私人', reason: 'locked' }, { itemId: 'it_0', field: 'endAt', reason: 'schedule' },
    ] }, { status: 409 })
  })
  await assert.rejects(run({ ...draft(), itinerary: { upsert } }), (err: Error) => {
    assert.match(err.message, /整批.*未保存.*it_8.*锁定.*it_9.*锁定.*it_0.*结束时间.*改选/)
    assert.doesNotMatch(err.message, /私人/)
    return true
  })
  assert.deepEqual(attempts, [{ upsert }])
})

test('课程发送中断后只恢复已提交的参数，第一次恢复成功即停', async () => {
  const args = draft()
  const bodies: string[] = []
  const run = fixture(async (_, init) => {
    bodies.push(String(init?.body))
    if (bodies.length === 1) {
      args.itinerary.upsert[0].title = '新编辑'
      throw new TypeError('fetch failed')
    }
    return saved()
  })
  assert.equal((await run(args)).savedRevision, 8)
  assert.equal(bodies.length, 2)
  assert.equal(bodies[0], bodies[1])
  assert.equal(JSON.parse(bodies[0]).itinerary.upsert[0].title, '观鸟')
})

test('回执传输中断或内容截断后，第二次恢复仍能核实原保存版本', async () => {
  let count = 0
  const run = fixture(async () => {
    if (++count === 1) return new Response(new ReadableStream({ start(c) { c.error(new TypeError('terminated')) } }))
    if (count === 2) return new Response('{"projectId":"p_1",')
    return Response.json({ projectId: 'p_1', replayed: true, revision: 9, savedRevision: 8 })
  })
  assert.match((await run(draft())).text, /上次修改已保存.*第 8 版.*第 9 版/)
  assert.equal(count, 3)
})

test('原任务或授权失效、取消时停止，不能读到回执或后端原文', async () => {
  for (const change of ['授权失效', '切换任务', '取消', '响应时撤权']) {
    const controller = new AbortController()
    let task = 'message-1'
    let count = 0
    const run = fixture(async () => {
      count++
      if (change === '取消') controller.abort()
      task = change === '切换任务' ? 'message-2' : ''
      if (change === '响应时撤权') return saved()
      throw new TypeError('内部数据')
    }, () => task)
    await assert.rejects(run(draft(), controller.signal), change === '取消' ? { name: 'AbortError' } : /无法继续/)
    assert.equal(count, 1)
  }
})

test('三次断网后停止写入，工作台只提示待核实', async () => {
  let count = 0
  const run = fixture(async (_, init) => {
    if (init?.method === 'PATCH') count++
    throw new TypeError('内部数据')
  })
  const result = await run(draft())
  assert.equal(count, 3)
  assert.match(result.text, /保存结果待核实/)
  assert.doesNotMatch(result.text, /内部数据|观鸟|保存失败|已保存/)
  const { registerTsx } = await import('./load-tsx.ts')
  const hook = registerTsx()
  const { AgentActivity } = await import('../src/client/Studio.tsx')
  hook.deregister()
  const { createElement } = await import('react')
  const { renderToStaticMarkup } = await import('react-dom/server')
  const call = { name: 'study_planning_update', refs: { projectId: 'p_1' }, status: 'succeeded', output: result.text }
  const html = renderToStaticMarkup(createElement(AgentActivity, { sessionId: 's', projectId: 'p_1', revision: 9,
    useProjection: () => ({ sessionId: 's', activeTurn: null, calls: [call] }), onLatest() {} }))
  assert.match(html, /保存结果待核实/)
  assert.match(html, /查看差异/)
  assert.match(html, /取消处理/)
  assert.doesNotMatch(html, /内部数据|观鸟|保存失败|已保存/)
})

test('权限、参数、阶段、版本拒绝以及回执项目不符直接停止，不显示受限信息', async () => {
  for (const [status, error] of [[403, 'forbidden'], [400, 'invalid'], [409, 'stage_locked'],
    [409, 'revision_conflict'], [200, 'wrong_project']] as const) {
    let count = 0
    const run = fixture(async () => {
      count++
      return Response.json({ error, projectId: 'p_2', revision: 8, message: '内部数据' }, { status })
    })
    await assert.rejects(run(draft()), (e: Error) => !/内部数据|观鸟/.test(e.message))
    assert.equal(count, 1)
  }
})

test('解锁申请、普通助手及其他专家的工具断网时不自动重试', async () => {
  for (const [role, name, args] of [
    ['course-designer', 'update', { projectId: 'p_1', expectedRevision: 7, requestUnlock: 'it_1' }],
    [null, 'update', draft()],
    [null, 'suggest', otherDrafts[0].args],
    [null, 'write_handbook', otherDrafts[1].args],
    ['resource-coordinator', 'query_route', { projectId: 'p_1', expectedRevision: 7, stops: ['学校', '湿地'] }],
    ['handbook-designer', 'record_artifact', { projectId: 'p_1', expectedRevision: 7, inputRevision: 7,
      type: 'student_handbook', handbookVersion: 1, title: '学生版', url: '/files/s.pdf' }],
    ['safety-reviewer', 'record_review', { projectId: 'p_1', expectedRevision: 7, summary: '复核' }],
  ] as const) {
    let count = 0
    const run = fixture(async () => { count++; throw new TypeError('fetch failed') }, undefined, role)
    await assert.rejects(run(args, undefined, name), /连不上/)
    assert.equal(count, 1)
  }
})

test('版本冲突或回执三次中断后只读核对，内容相同不足以确认保存，回执可证实原版本', async () => {
  for (const saved of [false, true]) {
    const calls: string[] = []
    let key = ''
    const run = fixture(async (url, init) => {
      calls.push(init!.method!)
      if (init?.method === 'PATCH') {
        key = JSON.parse(String(init.body)).idempotencyKey
        if (saved) throw new TypeError('断线')
        return Response.json({ error: 'revision_conflict' }, { status: 409 })
      }
      assert.equal(new URL(String(url)).pathname, '/api/projects/p_1/planning/course-check/' + key)
      return Response.json({ projectId: 'p_1', revision: 9, itinerary: [{ title: '观鸟' }], contact: '私人联系人',
        ...(saved ? { replayed: true, savedRevision: 8, changed: false } : { unverified: true }) })
    })
    const result = await run(draft())
    assert.deepEqual(calls, saved ? ['PATCH', 'PATCH', 'PATCH', 'GET'] : ['PATCH', 'GET'])
    assert.equal(result.batch, key)
    assert.equal(result.revision, 9)
    assert.match(result.text, saved ? /上次修改已保存.*第 8 版.*第 9 版/ : /保存结果待核实/)
    assert.doesNotMatch(result.text, /观鸟|私人联系人/)
  }
})

test('核对服务暂不可用仍待核实，撤权则立即停止并隐藏所有详情', async () => {
  for (const status of [503, 403]) {
    const run = fixture(async (_, init) => {
      if (init?.method === 'PATCH') throw new TypeError('断线')
      return Response.json({ message: '内部详情', savedRevision: 8 }, { status })
    })
    if (status === 503) assert.equal((await run(draft())).unverified, true)
    else await assert.rejects(run(draft()), (e: Error) => !/内部详情|观鸟|第 8 版/.test(e.message))
  }
})

const otherDrafts = [
  { role: 'planning-designer', name: 'suggest', args: { projectId: 'p_1', expectedRevision: 7,
    suggestions: [{ kind: 'requirement', field: 'students', value: '95', sourceRef: '原单', excerpt: '95 人' }] } },
  { role: 'handbook-designer', name: 'write_handbook', args: { projectId: 'p_1', expectedRevision: 7,
    audience: 'student', chapter: 'intro', content: '观察桥梁' } },
]

for (const { role, name, args } of otherDrafts) {
  test(role + ' 断线和截断回执只重试原批次，版本冲突不补写', async () => {
    for (const conflict of [false, true]) {
      const requests: string[] = []
      const input = structuredClone(args)
      const run = fixture(async (url, init) => {
        requests.push([url, init?.method, init?.body].join(' '))
        if (conflict) return Response.json({ error: 'revision_conflict' }, { status: 409 })
        input.projectId = 'p_2'
        if (input.suggestions) input.suggestions[0].value = '200'
        if (input.content) input.content = '新稿'
        if (requests.length === 1) throw new TypeError('断网')
        return new Response('{"projectId":"p_1",')
      }, undefined, role)
      const result = await run(input, undefined, name)
      assert.equal(requests.length, conflict ? 1 : 3)
      assert.equal(new Set(requests).size, 1)
      assert.match(requests[0], /"expectedRevision":7/)
      assert.match(requests[0], /"idempotencyKey":/)
      assert.equal(result.unverified, true)
      assert.match(result.text, /保存结果待核实/)
      assert.doesNotMatch(result.text, /已保存|已采纳|已发送|95 人|观察桥梁/)
    }
  })
}

test('两位专家取消、改绑、撤权、明确拒绝和错误项目回执均立即停止', async () => {
  for (const { role, name, args } of otherDrafts) {
    for (const reason of ['取消', '改绑', '撤权', '拒绝', '其他项目']) {
      const ctrl = new AbortController()
      let count = 0, binding = 'p_1', allowed = true
      const run = fixture(async () => {
        count++
        if (reason === '取消') ctrl.abort()
        if (reason === '改绑') binding = 'p_2'
        if (reason === '撤权') { allowed = false; return saved() }
        if (reason === '拒绝') return Response.json({ message: '原文' }, { status: 403 })
        if (reason === '其他项目') return Response.json({ projectId: 'p_2', revision: 8, changed: true })
        throw new TypeError('原文')
      }, () => binding === args.projectId && allowed ? 'message-1' : '', role)
      await assert.rejects(run(args, ctrl.signal, name), /操作已取消|无法继续|拒绝/)
      assert.equal(count, 1)
    }
  }
})

test('工作台区分建议与分章保存状态，不把草稿当作采纳或出件', async () => {
  const { registerTsx } = await import('./load-tsx.ts')
  const hook = registerTsx()
  const { AgentActivity } = await import('../src/client/Studio.tsx')
  hook.deregister()
  const { createElement } = await import('react')
  const { renderToStaticMarkup } = await import('react-dom/server')
  for (const { role, name, args } of otherDrafts) {
    for (const offline of [false, true]) {
      const run = fixture(async () => {
        if (offline) throw new TypeError('断网')
        return Response.json({ projectId: 'p_1', revision: 8, changed: true, audience: 'student', version: 1,
          keys: ['intro'], chapters: { intro: { content: '观察桥梁'.repeat(100) } } })
      }, undefined, role)
      const result = await run(args, undefined, name)
      assert.ok(result.text.length < 280)
      const call = { name: 'study_planning_' + name, refs: { projectId: 'p_1' }, status: 'succeeded', output: result.text }
      const html = renderToStaticMarkup(createElement(AgentActivity, { sessionId: 's', projectId: 'p_1', revision: 8,
        useProjection: () => ({ sessionId: 's', activeTurn: null, calls: [call] }), onLatest() {} }))
      assert.match(html, name === 'suggest' ? /方案策划师.*建议/ : /手册设计师.*章节/)
      assert.match(html, offline ? /保存结果待核实/ : /已保存/)
      assert.doesNotMatch(html, /观察桥梁|已采纳|已审批|已发送|已出件|当前课程/)
    }
  }
})

test('原批建议因同字段冲突或无关变化暂停，专家只获知核对方式，不重写', async () => {
  for (const [error, expected] of [['course_review_conflict', /同一字段.*重新勾选/],
    ['course_review_updated', /其他内容.*核对后采纳/]] as const) {
    let count = 0
    const run = fixture(async () => {
      count++
      return Response.json({ error, message: '同事原文' }, { status: 409 })
    })
    await assert.rejects(run(draft()), (e: Error) => expected.test(e.message) && !e.message.includes('同事原文'))
    assert.equal(count, 1)
  }
})

test('缺少结果或项目版本不一致的课程回执只能只读核对，不能宣告已保存或无变化', async () => {
  for (const result of [{}, { changed: true, revision: 9 }, { changed: false }, { replayed: true, savedRevision: 4 },
    { changed: true, savedRevision: 9 }, { changed: true, replayed: true, savedRevision: 8 }]) {
    const run = fixture(async (_, init) => Response.json({ projectId: 'p_1', revision: 8,
      ...(init?.method === 'GET' ? { unverified: true } : result) }))
    const response = await run(draft())
    assert.equal(response.unverified, true)
    assert.doesNotMatch(response.text, /已保存|没有变化/)
  }
})

test('受限课程允许合法旧版编号，排除带分隔符或超长的编号', async () => {
  const run = fixture(async () => Response.json({ error: 'course_locked', restricted: [
    { itemId: 'legacy-001', reason: 'locked' }, { itemId: 'legacy/002', reason: 'locked' },
    { itemId: 'x'.repeat(41), reason: 'locked' },
  ] }, { status: 409 }))
  await assert.rejects(run(draft()), (error: Error) => {
    assert.match(error.message, /legacy-001.*锁定/)
    assert.doesNotMatch(error.message, /002|xxx/)
    return true
  })
})

test('服务端新增的核对项保留核对提示，不能原样转发未知字段', async () => {
  const result = await fixture(async () => Response.json({ projectId: 'p_1', revision: 8, changed: true, savedRevision: 8,
    courseChecks: [{ kind: 'pending', expert: { code: 'new_check', day: 1, startAt: '09:00', endAt: '10:00' }, message: '内部材料' }],
  }))(draft())
  assert.match(result.text, /工作台核对/)
  assert.doesNotMatch(result.text, /内部材料|new_check/)
})

test('同一调用满七天只核对回执，前一毫秒仍可原样重试，重试不续期', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  for (const boundary of ['到期', '超过一毫秒', '前一毫秒', '第二次断线'] as const) {
    const deadline = Date.now() + 604800000
    const methods: string[] = []
    const run = fixture(async (url, init) => {
      methods.push(init!.method!)
      if (init?.method === 'GET') {
        assert.match(String(url), /\/course-check\/update:/)
        return Response.json({ projectId: 'p_1', revision: 9, changes: [{ proposed: '待清理正文' }],
          ...(boundary === '超过一毫秒' ? { replayed: true, savedRevision: 8 } : { unverified: true }) })
      }
      if (methods.length === 1) {
        t.mock.timers.setTime(deadline + (boundary === '到期' ? 0 : boundary === '超过一毫秒' ? 1 : -1))
        throw new TypeError('中断')
      }
      if (methods.length === 2 && boundary === '第二次断线') {
        t.mock.timers.setTime(deadline)
        throw new TypeError('再次中断')
      }
      return saved()
    })
    const result = await run(draft())
    assert.deepEqual(methods, boundary === '前一毫秒' ? ['PATCH', 'PATCH']
      : boundary === '第二次断线' ? ['PATCH', 'PATCH', 'GET'] : ['PATCH', 'GET'])
    if (boundary === '前一毫秒' || boundary === '超过一毫秒') assert.equal(result.savedRevision, 8)
    else assert.equal(result.unverified, true)
    assert.doesNotMatch(result.text, /待清理正文|观鸟/)
  }
})

test('已有课程在同版预查期间到期，不再写入，只查询原批次保存证据', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  const requests: string[] = []
  const run = fixture(async (url, init) => {
    requests.push(init!.method! + ' ' + new URL(String(url)).pathname)
    if (requests.length === 1) {
      t.mock.timers.tick(604800000)
      return Response.json({ projectId: 'p_1', revision: 7, itinerary: [{ itemId: 'it_1', kind: 'course' }] })
    }
    return Response.json({ projectId: 'p_1', revision: 7, unverified: true })
  })
  const result = await run({ ...draft(), itinerary: { upsert: [{ itemId: 'it_1', activity: '观察叶脉' }] } })
  assert.equal(result.unverified, true)
  assert.deepEqual(requests, ['GET /api/projects/p_1/planning', 'GET /api/projects/p_1/planning/course-check/' + result.batch])
})

test('方案建议和手册分章在七天边界停止补写，仅提示待核实', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  for (const { role, name, args } of otherDrafts) {
    const methods: string[] = []
    const run = fixture(async (_, init) => {
      methods.push(init!.method!)
      t.mock.timers.tick(604800000)
      throw new TypeError('断线')
    }, undefined, role)
    const result = await run(args, undefined, name)
    assert.deepEqual(methods, [name === 'suggest' ? 'POST' : 'PATCH'])
    assert.equal(result.unverified, true)
    assert.doesNotMatch(result.text, /已保存|已采纳|已发送|95 人|观察桥梁/)
  }
})

test('同一课程提交属性重排不改变批次及回执摘要，数组顺序及正文改变可区分', async () => {
  const check = async (args: object) => {
    let url = ''
    const run = fixture(async (target, init) => {
      if (init?.method === 'GET') url = String(target)
      return Response.json({projectId:'p_1', revision:8, unverified:true})
    })
    await run(args)
    assert.match(url, /course-check\/update:.*digest=[a-f0-9]{64}$/)
    assert.doesNotMatch(decodeURI(url), /湿地|植物/)
    return url
  }
  const first = {kind:'course', title:'湿地', activity:'记录'}
  const second = {kind:'course', title:'植物'}
  const original = await check({...draft(), itinerary:{upsert:[first,second]}})
  assert.equal(await check({itinerary:{upsert:[{title:'湿地',activity:'记录',kind:'course'},second]},
    expectedRevision:7, projectId:'p_1'}), original)
  assert.notEqual(await check({...draft(), itinerary:{upsert:[second,first]}}), original)
  assert.notEqual(await check({...draft(), itinerary:{upsert:[{...first,title:'湿地二'},second]}}), original)
})
