/**
 * 用真实的 @deepseek-ai/dsh-tools 加载插件入口，验证工具注册、参数校验、
 * 确认钩子和 HTTP 路由。ctx 是最小替身：只实现插件用到的四个面。
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import * as plugin from '../src/index.js'

function boot(t, config = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), 'trip-plugin-'))
  const tools = new Map(), skills = new Map(), routes = [], hooks = [], disposers = []
  const ctx = {
    tools: { register: (def) => { tools.set(def.name, def); return () => tools.delete(def.name) } },
    skills: { register: (s) => { skills.set(s.name, s); return () => skills.delete(s.name) }, list: async () => [...skills.values()] },
    webServer: { register: (r) => { routes.push(r); return () => {} } },
    on: (event, fn) => { hooks.push({ event, fn }) },
    effect: (fn) => { const d = fn(); if (typeof d === 'function') disposers.push(d) },
  }
  plugin.apply(ctx, { dataDir, knowledgeDelayMs: 5, ...config })
  t.after(() => { for (const d of disposers) d(); rmSync(dataDir, { recursive: true, force: true }) })
  const call = async (name, args = {}) => {
    const def = tools.get(name)
    assert.ok(def, `工具未注册：${name}`)
    return def.execute(args, {})
  }
  const http = async (path, method = 'GET') => {
    const res = { status: 0, headers: {}, body: '', writeHead(s, h) { this.status = s; this.headers = h }, end(b) { this.body = b ?? '' } }
    await routes[0].handler({ method, url: path }, res)
    return res
  }
  return { tools, skills, routes, hooks, call, http }
}

const BRIEF = { clientName: '成都七中育才学校', clientType: 'school', audience: '初一', headcount: 300, startDate: '2027-04-12', days: 3, destination: '都江堰', theme: '千年水利工程里的科学' }

test('插件导出符合函数插件约定', () => {
  assert.equal(plugin.name, 'dsh-study-trip-workflow')
  assert.deepEqual(plugin.inject, ['tools', 'webServer', 'skills'])
  assert.equal(typeof plugin.apply, 'function')
  assert.equal(plugin.default, undefined)
})

test('注册 13 个工具、流程技能和三份行业知识', async (t) => {
  const { tools, skills } = boot(t)
  assert.deepEqual([...tools.keys()].sort(), ['study_map_nearby', 'study_map_place', 'study_map_route', 'study_trip_approve_document', 'study_trip_list', 'study_trip_lock_brief', 'study_trip_open', 'study_trip_package_plan', 'study_trip_record_external', 'study_trip_revise_brief', 'study_trip_status', 'study_trip_submit_document', 'study_trip_update_brief'])
  assert.ok(skills.get('yanxue-trip-workflow').content.includes('四个文件包'))
  await new Promise((r) => setTimeout(r, 40))
  for (const name of ['yanxue-mental-models', 'yanxue-industry-workflows', 'yanxue-course-plan-spec']) assert.ok(skills.get(name)?.content.length > 1000, name)
})

test('已有同名行业知识时不重复注册', async (t) => {
  const { skills } = boot(t, { knowledgeDelayMs: 30 })
  skills.set('yanxue-course-plan-spec', { name: 'yanxue-course-plan-spec', content: 'local' })
  await new Promise((r) => setTimeout(r, 80))
  assert.equal(skills.get('yanxue-course-plan-spec').content, 'local')
  assert.ok(skills.has('yanxue-mental-models'))
})

test('确认钩子：三类动作要求用户审批，其他放行，上游拒绝时不覆盖', async (t) => {
  const { hooks } = boot(t)
  const hook = hooks.find((h) => h.event === 'tools/pre-execute').fn
  const allow = async () => ({ kind: 'allow' })
  for (const name of ['study_trip_lock_brief', 'study_trip_revise_brief', 'study_trip_approve_document']) {
    const decision = await hook({ name }, allow)
    assert.equal(decision.kind, 'ask')
    assert.ok(decision.displayReason.zh && decision.displayReason.en)
  }
  assert.deepEqual(await hook({ name: 'study_trip_status' }, allow), { kind: 'allow' })
  assert.deepEqual(await hook({ name: 'generate_image' }, allow), { kind: 'allow' })
  const denied = { kind: 'deny', reason: '熔断' }
  assert.deepEqual(await hook({ name: 'study_trip_lock_brief' }, async () => denied), denied)
  assert.equal(boot(t, { confirmMode: 'none' }).hooks.length, 0)
  assert.throws(() => boot(t, { confirmMode: 'whatever' }))
})

test('完整走一遍：建单 → 锁定 → 选包 → 提交被拦 → 修改后通过 → 审核 → 打印页', async (t) => {
  const { call, http } = boot(t)
  const opened = await call('study_trip_open', { clientName: BRIEF.clientName, destination: BRIEF.destination })
  assert.equal(opened.next.action, 'ask_user')
  assert.ok(opened.text.includes('还缺必填项'))
  const tripId = opened.tripId

  await assert.rejects(call('study_trip_lock_brief', { tripId }), (e) => e.code === 'brief_incomplete')
  const updated = await call('study_trip_update_brief', { tripId, ...BRIEF })
  assert.equal(updated.next.action, 'confirm_brief')
  assert.equal(updated.brief.overnight.value, true)
  const locked = await call('study_trip_lock_brief', {})
  assert.equal(locked.locked, true)

  const plan = await call('study_trip_package_plan', { tripId, package: 'filing' })
  assert.deepEqual(plan.documents.map((d) => d.key), ['parent-letter', 'consent-form', 'filing-checklist'])
  assert.ok(plan.facts.includes('出发日期：2027年4月12日'))
  assert.ok(plan.facts.includes('结束日期：2027年4月14日'))
  assert.equal(plan.next.document, 'parent-letter')

  const letter = (school) => `# 告家长书\n\n尊敬的家长：\n\n${school}将于 2027年4月12日 组织初一年级学生前往都江堰开展「千年水利工程里的科学」研学实践活动。\n\n## 活动时间与地点\n时间为三天两晚，地点为都江堰景区及周边研学基地。\n\n## 活动内容安排\n${'学生将在导师带领下实地观察鱼嘴、飞沙堰、宝瓶口，完成测量与记录任务，并在晚间进行小组分享。'.repeat(4)}\n\n## 费用说明\n费用标准待确认，确认后另行通知，费用明细将向家长公示。\n\n## 安全措施\n${'全程配备带队教师、研学导师和安全员，并为每位学生购买人身意外险。'.repeat(3)}\n\n## 需准备的物品\n- 换洗衣物、雨具、水杯\n- 笔和研学手册\n\n如有疑问请联系班主任。`
  await assert.rejects(call('study_trip_submit_document', { tripId, document: 'parent-letter', markdown: letter('我校') }), (e) => e.code === 'quality_gate' && e.message.includes('客户名称'))
  assert.equal((await http(`/study-trip/files/${tripId}/parent-letter.html`)).status, 404)

  const saved = await call('study_trip_submit_document', { tripId, document: 'parent-letter', markdown: letter(BRIEF.clientName) })
  assert.equal(saved.url, `/study-trip/files/${tripId}/parent-letter.html`)
  assert.equal(saved.next.document, 'consent-form')
  const page = await http(saved.url)
  assert.equal(page.status, 200)
  assert.ok(page.body.includes('<h1>告家长书</h1>') && page.body.includes('window.print()'))
  assert.ok(!page.body.includes('class="draft"'))
  const md = await http(`/study-trip/files/${tripId}/parent-letter.md`)
  assert.ok(md.headers['content-disposition'].includes('attachment'))

  await assert.rejects(call('study_trip_approve_document', { tripId, document: 'parent-letter' }), (e) => e.code === 'nothing_to_approve')
  const revised = await call('study_trip_revise_brief', { tripId, startDate: '2027-04-19' })
  assert.ok(revised.text.includes('需要重出的文件：「告家长书」'))
  assert.ok((await http(saved.url)).body.includes('内容可能已过时'))

  const handbook = await call('study_trip_record_external', { tripId, document: 'handbook', reference: '/study-manual/files/x/手册.pdf' })
  assert.equal(handbook.activePackage, 'departure')
  const listed = await call('study_trip_list')
  assert.equal(listed.trips.length, 1)
})

test('HTTP：健康检查、列表、非法路径和方法', async (t) => {
  const { call, http } = boot(t)
  await call('study_trip_open', BRIEF)
  const health = JSON.parse((await http('/study-trip/api/health')).body)
  assert.equal(health.ok, true)
  assert.equal(health.trips, 1)
  assert.equal(JSON.parse((await http('/study-trip/api/trips')).body).trips.length, 1)
  assert.equal((await http('/study-trip/api/trips/trip-00000000-aaaaaa')).status, 404)
  assert.equal((await http('/study-trip/files/..%2F..%2Fetc/passwd.html')).status, 404)
  assert.equal((await http('/study-trip/api/trips', 'POST')).status, 405)
})

function fakeMap(handler) {
  const calls = []
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), auth: init.headers.authorization, body: JSON.parse(init.body) })
    const { status = 200, body } = await handler(JSON.parse(init.body))
    return { ok: status >= 200 && status < 300, status, json: async () => body }
  }
  return { calls, fetchImpl }
}
const place = (name) => ({ name, address: '某路 1 号', location: '120.1,30.2', city: '杭州市', district: '余杭区', type: '', tel: '', openHours: '09:00-17:00' })

test('地图：未接通时如实报错，不退回估算', async (t) => {
  const saved = { base: process.env.YX_WEB_PROXY_BASE, token: process.env.YX_WEB_PROXY_TOKEN }
  delete process.env.YX_WEB_PROXY_BASE; delete process.env.YX_WEB_PROXY_TOKEN
  t.after(() => { if (saved.base) process.env.YX_WEB_PROXY_BASE = saved.base; if (saved.token) process.env.YX_WEB_PROXY_TOKEN = saved.token })
  const { call, http } = boot(t)
  await assert.rejects(call('study_map_route', { stops: ['a', 'b'] }), (e) => e.code === 'map_unavailable' && e.message.includes('待核实'))
  assert.equal(JSON.parse((await http('/study-trip/api/health')).body).mapConfigured, false)
})

test('地图：车程按段返回，大巴时间按系数放大并说明口径', async (t) => {
  const { calls, fetchImpl } = fakeMap(async () => ({ body: { op: 'route', mode: 'driving', city: '杭州', stops: [place('西溪实验小学'), place('良渚古城遗址公园')], legs: [{ from: place('西溪实验小学'), to: place('良渚古城遗址公园'), distanceMeters: 18200, durationSeconds: 2100, tollsYuan: 0 }], totalDistanceMeters: 18200, totalDurationSeconds: 2100, basis: 'passenger_car' } }))
  process.env.TEST_MAP_TOKEN = 'platform-token'
  t.after(() => { delete process.env.TEST_MAP_TOKEN })
  const { call, http } = boot(t, { mapBaseUrl: 'http://proxy.local/v1/tools/', mapTokenEnv: 'TEST_MAP_TOKEN', fetchImpl, busTimeFactor: 1.5 })
  const result = await call('study_map_route', { stops: ['西溪实验小学', '良渚古城遗址公园'], city: '杭州' })
  assert.equal(calls[0].url, 'http://proxy.local/v1/tools/map')
  assert.equal(calls[0].auth, 'Bearer platform-token')
  assert.deepEqual(calls[0].body, { op: 'route', stops: ['西溪实验小学', '良渚古城遗址公园'], city: '杭州' })
  await call('study_map_route', { stops: { item: ['西溪实验小学', '良渚古城遗址公园'] }, city: '杭州' })
  assert.deepEqual(calls[1].body, calls[0].body)
  await assert.rejects(call('study_map_route', { stops: { item: [123] } }))
  assert.equal(result.legs[0].minutes, 35)
  assert.equal(result.legs[0].busMinutes, 53)
  assert.equal(result.totalMinutes, 53)
  assert.ok(result.text.includes('× 1.5') && result.text.includes('限行') && result.text.includes('请核对'))
  assert.ok(!JSON.stringify(result).includes('platform-token'))
  assert.equal(JSON.parse((await http('/study-trip/api/health')).body).mapConfigured, true)
  assert.throws(() => boot(t, { busTimeFactor: 0.5 }))
})

test('地图：查地点、查周边，以及找不到、额度用完、连不上的提示', async (t) => {
  let mode = 'ok'
  let quotaHits = 0
  const { fetchImpl } = fakeMap(async (body) => {
    if (mode === 'down') throw new Error('ECONNREFUSED')
    if (mode === 'quota' || mode === 'once') {
      quotaHits++
      if (mode === 'once') mode = 'ok'
      return { status: 429, body: { error: { code: 'map_quota_exceeded', message: 'x' } } }
    }
    if (mode === 'missing') return { status: 404, body: { error: { code: 'place_not_found', message: '地图上找不到「不存在」' } } }
    if (body.op === 'place') return { body: { op: 'place', query: body.query, city: body.city ?? '', places: body.query === '空' ? [] : [place(body.query)] } }
    return { body: { op: 'nearby', kind: body.kind, radius: body.radius ?? 3000, center: place(body.center), places: [{ ...place('余杭区第二人民医院'), distanceMeters: 1850, tel: '0571-2' }] } }
  })
  process.env.TEST_MAP_TOKEN = 'tk'
  t.after(() => { delete process.env.TEST_MAP_TOKEN })
  const { call } = boot(t, { mapBaseUrl: 'http://proxy.local/v1/tools', mapTokenEnv: 'TEST_MAP_TOKEN', fetchImpl })
  const found = await call('study_map_place', { query: '良渚博物院', city: '杭州' })
  assert.ok(found.text.includes('良渚博物院') && found.text.includes('09:00-17:00') && found.text.includes('可能过时'))
  assert.ok((await call('study_map_place', { query: '空' })).text.includes('没有找到'))
  const near = await call('study_map_nearby', { center: '良渚古城遗址公园', kind: 'hospital' })
  assert.ok(near.text.includes('余杭区第二人民医院') && near.text.includes('1850') && near.text.includes('电话确认'))
  await assert.rejects(call('study_map_nearby', { center: 'x', kind: 'bar' }))
  mode = 'missing'
  await assert.rejects(call('study_map_route', { stops: ['a', '不存在'] }), (e) => e.code === 'place_not_found')
  mode = 'quota'
  await assert.rejects(call('study_map_route', { stops: ['a', 'b'] }), (e) => e.code === 'map_busy')
  assert.equal(quotaHits, 2)
  mode = 'once'
  const recovered = await call('study_map_place', { query: '临时限流' })
  assert.match(recovered.text, /临时限流/)
  assert.equal(quotaHits, 3)
  mode = 'down'
  await assert.rejects(call('study_map_route', { stops: ['a', 'b'] }), (e) => e.code === 'map_unreachable')
})

test('包计划的模型可见正文包含逐份规则和行业要求', async t => {
  const { call } = boot(t)
  const { tripId } = await call('study_trip_open', BRIEF)
  await call('study_trip_lock_brief', { tripId })
  for (const pkg of ['win', 'filing', 'departure', 'wrapup']) {
    const plan = await call('study_trip_package_plan', { tripId, package: pkg })
    for (const doc of plan.documents) {
      for (const rule of doc.rules) assert.ok(plan.text.includes(rule))
      if (doc.minChars) assert.match(doc.rules.join(' '), /待填写、待确认、待补充、待定/)
      if (doc.key === 'safety-plan') assert.match(doc.rules.join(' '), /配比/)
    }
  }
})
test('连续失败的文件再次提交触发人工审批，其他文件不受影响', async t => {
  const { call, hooks } = boot(t)
  const { tripId } = await call('study_trip_open', BRIEF)
  await call('study_trip_lock_brief', { tripId })
  const args = { tripId, document: 'safety-plan', markdown: '正文' }
  for (let i = 0; i < 2; i++) await assert.rejects(call('study_trip_submit_document', args))
  const check = document => hooks[0].fn({ name: 'study_trip_submit_document', arguments: { ...args, document } }, async () => ({ kind: 'allow' }))
  assert.equal((await check('safety-plan')).kind, 'ask')
  assert.equal((await check('parent-letter')).kind, 'allow')
})
test('同一地图客户端复用相同地点查询，城市变化时重查，错误不缓存', async t => {
  let fail = true
  const { calls, fetchImpl } = fakeMap(async body => {
    if (fail) throw Error('offline')
    return { body: { places: [place(body.query)] } }
  })
  process.env.TEST_MAP_TOKEN = 'sample'
  t.after(() => { delete process.env.TEST_MAP_TOKEN })
  const { call } = boot(t, { mapBaseUrl: 'http://proxy.local', mapTokenEnv: 'TEST_MAP_TOKEN', fetchImpl })
  const query = city => call('study_map_place', { query: '博物馆', city })
  await assert.rejects(query('杭州'))
  fail = false
  assert.deepEqual(await query('杭州'), await query('杭州'))
  await query('宁波')
  assert.equal(calls.length, 3)
})
