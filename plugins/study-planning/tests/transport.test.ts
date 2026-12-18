import { test } from 'node:test'
import assert from 'node:assert/strict'
import { apply } from '../src/host/index.ts'
import { snapshotText, transportRouteText } from '../src/host/format.ts'

const ROUTE = {
  routeId: 'tr_abc', label: '去程', mode: 'driving',
  stops: [
    { input: '阳光实验小学', name: '阳光实验小学', address: '阳光路1号', location: '117.1,39.1' },
    { input: '科技馆', name: '科技馆', address: '科技路2号', location: '117.3,39.2' },
  ],
  legs: [{ from: '阳光实验小学', to: '科技馆', distanceMeters: 12000, durationSeconds: 1500, tollsYuan: 5 }],
  totalDistanceMeters: 12000, totalDurationSeconds: 1500, totalBusMinutes: 30, tollsYuan: 5,
  busTimeFactor: 1.2, queriedAt: 1, queriedBy: 'user', note: null, outdated: false,
}

function harness(impl: (url: unknown, init: unknown) => Promise<Response>) {
  const tools = new Map<string, any>()
  apply({ tools: { register: (tool: any) => tools.set(tool.name, tool) }, skills: { register: () => () => {} }, on() {}, effect: (fn: () => void) => fn() } as any,
    { studyApiBase: 'http://backend.test', fetchImpl: impl as typeof fetch })
  return tools
}

const minimalSnap = (extra: Record<string, unknown> = {}) => ({
  projectName: '测试项目', projectId: 'p_abc', persisted: true, revision: 5, updatedAt: 1, updatedBy: 'user',
  fields: {}, requirements: {}, itinerary: [], resources: [], budgetItems: [], artifacts: [], proposal: [],
  review: null, tripDays: 1, budget: { subtotals: {}, missing: [], unpricedCount: 0 }, quality: { issues: [] }, stages: [], events: [],
  ...extra,
})

test('工具已注册且参数校验先于任何请求', async () => {
  let called = false
  const tools = harness(async () => { called = true; throw new Error('不该发请求') })
  const query = tools.get('study_planning_query_route')
  assert.ok(query, 'study_planning_query_route 应该注册')
  await assert.rejects(() => query.execute({ projectId: 'p_abc', expectedRevision: 5, stops: ['只有一个'] }, {}), /至少/)
  assert.equal(called, false)
})

test('查询请求带版本号、幂等键和 Agent 标记，结果文字口径诚实', async () => {
  const calls: any[] = []
  const tools = harness(async (url, init: any) => {
    assert.equal(new URL(String(url)).pathname, '/api/projects/p_abc/planning/transport/query')
    assert.equal(init?.method, 'POST')
    assert.equal(new Headers(init?.headers).get('x-yx-actor'), 'agent')
    calls.push(JSON.parse(String(init?.body)))
    return Response.json({ ...minimalSnap(), transportRoute: ROUTE, revision: 6 })
  })
  const result = await tools.get('study_planning_query_route').execute({
    projectId: 'p_abc', expectedRevision: 5, stops: ['阳光实验小学', '科技馆'], label: '去程', city: '天津',
  }, {})
  assert.equal(calls.length, 1)
  assert.equal(calls[0].expectedRevision, 5)
  assert.ok(calls[0].idempotencyKey.startsWith('transport:'))
  assert.deepEqual(calls[0].stops, ['阳光实验小学', '科技馆'])
  assert.equal(calls[0].city, '天津')
  // 结果文字：里程、小客车、大巴估算、过路费都在；口径说明也在。
  assert.match(result.text, /12 公里/)
  assert.match(result.text, /大巴按 30 分钟 安排/)
  assert.match(result.text, /过路费约 5 元/)
  assert.match(result.text, /大巴时间是按小客车时间 ×1\.2 估的/)
  assert.match(result.text, /最终以车队和踩点为准/)
  assert.match(result.text, /存入策划工作台/)
})

test('重放时如实说没有重复查询', async () => {
  const tools = harness(async () => Response.json({ ...minimalSnap(), replayed: true, revision: 6 }))
  const result = await tools.get('study_planning_query_route').execute({ projectId: 'p_abc', expectedRevision: 5, stops: ['甲', '乙'] }, {})
  assert.match(result.text, /没有重复查询/)
})

test('路线文字：步行没有大巴口径，多停靠点逐段列出', () => {
  const walking = transportRouteText({ ...ROUTE, mode: 'walking', totalBusMinutes: null, tollsYuan: null })
  assert.match(walking, /步行约 25 分钟/)
  assert.ok(!walking.includes('大巴'))
  const multi = transportRouteText({
    ...ROUTE,
    stops: [...ROUTE.stops, { input: '自然博物馆', name: '自然博物馆', address: '', location: '117.2,39.15' }],
    legs: [...ROUTE.legs, { from: '科技馆', to: '自然博物馆', distanceMeters: 3000, durationSeconds: 600, tollsYuan: null }],
  })
  assert.match(multi, /阳光实验小学 → 科技馆 → 自然博物馆/)
  assert.match(multi, /1\. 阳光实验小学 → 科技馆/)
  assert.match(multi, /2\. 科技馆 → 自然博物馆/)
})

test('快照文字里有【路线车程】段，过期提示如实展示', () => {
  const withRoutes = snapshotText(minimalSnap({ transport: [ROUTE], mapConfigured: true }))
  assert.match(withRoutes, /【路线车程】1 条/)
  assert.match(withRoutes, /不是估算/)
  const outdated = snapshotText(minimalSnap({ transport: [{ ...ROUTE, outdated: true }] }))
  assert.match(outdated, /【路线车程】/)
  const empty = snapshotText(minimalSnap({ transport: [], mapConfigured: false }))
  assert.match(empty, /【路线车程】0 条/)
})
