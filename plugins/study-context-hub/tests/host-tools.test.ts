/** 工具 → 后端请求：URL、方法、x-yx-actor 头、租户凭据、查不到时如实说。用假的宿主和假的后端，不发真实请求。 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { apply, resolveTenantToken } from '../src/host/index.ts'
import { DISCLAIMER } from '../src/shared/labels.ts'

function setup(respond: (url: URL, init: any) => { status: number; json: any }, env: NodeJS.ProcessEnv = { YX_TENANT_TOKEN: 'tok-123' }) {
  const sent: { url: URL; method: string; headers: Record<string, string>; body: any }[] = []
  const tools = new Map<string, any>()
  const skills: any[] = []
  const ctx: any = {
    tools: { register: (tool: any) => { tools.set(tool.name, tool) } },
    skills: { register: (skill: any) => { skills.push(skill); return () => {} } },
    effect: (fn: () => unknown) => fn(),
  }
  const fetchImpl = (async (url: any, init: any) => {
    const u = new URL(String(url))
    sent.push({ url: u, method: init.method, headers: init.headers, body: init.body ? JSON.parse(init.body) : undefined })
    const { status, json } = respond(u, init)
    return new Response(JSON.stringify(json), { status })
  }) as typeof fetch
  apply(ctx, { studyApiBase: 'http://backend.test', fetchImpl, env })
  const run = (name: string, args: any) => tools.get(name).execute(args, { signal: undefined, callId: 'c1' })
  return { sent, tools, skills, run }
}

const supplier = { supplierId: 'sp_1', name: '航天基地', category: 'base', region: '北京', status: 'active', contact: { person: '王', phone: '13900001111', address: '某路' }, qualifications: [] }

test('注册 10 个工具和一个技能', () => {
  const { tools, skills } = setup(() => ({ status: 200, json: {} }))
  assert.deepEqual([...tools.keys()].sort(), [
    'study_check_dependencies', 'study_get_enterprise_profile', 'study_get_reference_plan', 'study_get_supplier_details', 'study_get_supplier_quotes',
    'study_list_supplier_services', 'study_list_suppliers', 'study_match_suppliers', 'study_planning_add_supplier_resource', 'study_search_reference_plans',
  ])
  assert.equal(skills.length, 1)
  assert.equal(skills[0].name, 'yanxue-context-hub')
  assert.match(skills[0].content, /不编造/)
})

test('读工具：URL 与头（x-yx-actor: agent + 租户凭据），不传租户编号', async () => {
  const { sent, run } = setup(url => {
    if (url.pathname === '/api/context/suppliers') return { status: 200, json: { items: [{ ...supplier, serviceCount: 0, quoteCount: 0 }], total: 1 } }
    if (url.pathname === '/api/context/match') return { status: 200, json: { items: [] } }
    if (url.pathname === '/api/context/references/search') return { status: 200, json: { query: '航天', hits: [] } }
    if (url.pathname === '/api/context/profile') return { status: 200, json: { profile: { revision: 0 } } }
    return { status: 200, json: { supplier, services: [] } }
  })
  const listed = await run('study_list_suppliers', { q: '航天', category: 'base', region: '北京', limit: 500 })
  assert.equal(sent[0].method, 'GET')
  assert.equal(sent[0].url.pathname, '/api/context/suppliers')
  assert.equal(sent[0].url.searchParams.get('q'), '航天')
  assert.equal(sent[0].url.searchParams.get('category'), 'base')
  assert.equal(sent[0].url.searchParams.get('limit'), '50')
  assert.equal(sent[0].url.searchParams.has('tenantId'), false)
  assert.equal(sent[0].headers['x-yx-actor'], 'agent')
  assert.equal(sent[0].headers.authorization, 'Bearer tok-123')
  assert.ok(!listed.text.includes('13900001111'))
  assert.ok(!JSON.stringify(listed.items).includes('13900001111'))
  assert.ok(listed.text.includes(DISCLAIMER))

  await run('study_get_supplier_details', { supplierId: 'sp_1' })
  assert.equal(sent[1].url.pathname, '/api/context/suppliers/sp_1')
  await run('study_match_suppliers', { category: 'lodging', region: '杭州', headcount: 240, ageGroup: 'junior' })
  assert.equal(sent[2].url.pathname, '/api/context/match')
  assert.equal(sent[2].url.search, '?category=lodging&region=%E6%9D%AD%E5%B7%9E&headcount=240&ageGroup=junior&limit=20')
  await run('study_search_reference_plans', { query: ' 航天 ' })
  assert.equal(sent[3].url.pathname, '/api/context/references/search')
  assert.equal(sent[3].url.searchParams.get('q'), '航天')
  await run('study_get_enterprise_profile', {})
  assert.equal(sent[4].url.pathname, '/api/context/profile')
  for (const s of sent) { assert.equal(s.headers['x-yx-actor'], 'agent'); assert.equal(s.headers.authorization, 'Bearer tok-123'); assert.equal(s.method, 'GET') }
})

test('报价工具：从供应商详情里取指定服务', async () => {
  const quote = { quoteId: 'qt_9', audience: 'teacher', season: 'any', expired: false, current: { revision: 1, priceState: 'free', amountMinor: 0, priceSource: 'quote', status: 'confirmed' }, revisions: [] }
  const { sent, run } = setup(() => ({ status: 200, json: { supplier, services: [{ serviceId: 'sv_2', name: '讲解', billingUnit: 'per_session', ageGroups: [], quotes: [quote] }] } }))
  const res = await run('study_get_supplier_quotes', { supplierId: 'sp_1', serviceId: 'sv_2' })
  assert.equal(sent[0].url.pathname, '/api/context/suppliers/sp_1')
  assert.match(res.text, /教师价 · 不分淡旺季：免费［供应商报价，已确认］/)
  const missing = await run('study_get_supplier_quotes', { supplierId: 'sp_1', serviceId: 'sv_x' })
  assert.match(missing.text, /查不到这项服务/)
})

test('404 如实说查不到；编号不合法直接拒绝、不发请求', async () => {
  const { sent, run } = setup(() => ({ status: 404, json: { error: 'not_found', message: '没有这个供应商' } }))
  const res = await run('study_get_supplier_details', { supplierId: 'sp_gone' })
  assert.equal(res.found, false)
  assert.match(res.text, /查不到编号为 sp_gone 的供应商/)
  await assert.rejects(run('study_get_supplier_details', { supplierId: '../../etc' }), /编号不正确/)
  assert.equal(sent.length, 1)
})

test('后端拒绝（如 403）把后端的话原样带给模型', async () => {
  const { run } = setup(() => ({ status: 403, json: { error: 'user_only', message: '这一步只能由用户本人操作' } }))
  await assert.rejects(run('study_get_enterprise_profile', {}), /这一步只能由用户本人操作/)
})

test('参考文档：最多 12 段，按 chunkIds 过滤', async () => {
  const chunks = Array.from({ length: 15 }, (_, i) => ({ chunkId: `ck_${i}`, locator: `第 ${i + 1} 段`, text: `t${i}` }))
  const { sent, run } = setup(() => ({ status: 200, json: { document: { documentId: 'rd_1', title: '方案', fileName: 'a.md', tags: [], meta: {}, indexStatus: 'indexed', confirmed: true }, chunks } }))
  const res = await run('study_get_reference_plan', { documentId: 'rd_1' })
  assert.equal(sent[0].url.pathname, '/api/context/references/rd_1')
  assert.equal(res.chunks.length, 12)
  const picked = await run('study_get_reference_plan', { documentId: 'rd_1', chunkIds: ['ck_2', 'ck_14'] })
  assert.deepEqual(picked.chunks.map((c: any) => c.chunkId), ['ck_2', 'ck_14'])
})

test('加入预算：POST hub-select，带版本号、数量字符串与幂等键；只有这一个写', async () => {
  const snap = { revision: 8, budgetItems: [{ itemId: 'bi_1', name: '火箭模型课', quantityMilli: 180000, unit: '人', unitPriceMinor: null, priceSource: 'quote', hubRef: { serviceId: 'sv_1', snapshot: { priceState: 'pending_inquiry' } } }] }
  const { sent, run } = setup(() => ({ status: 200, json: snap }))
  const res = await run('study_planning_add_supplier_resource', { projectId: 'p_abc', expectedRevision: 7, serviceId: 'sv_1', quoteId: 'qt_1', quantity: ' 180 ' })
  assert.equal(sent[0].method, 'POST')
  assert.equal(sent[0].url.pathname, '/api/projects/p_abc/planning/hub-select')
  assert.equal(sent[0].headers['x-yx-actor'], 'agent')
  assert.equal(sent[0].headers['content-type'], 'application/json')
  assert.equal(sent[0].body.expectedRevision, 7)
  assert.equal(sent[0].body.serviceId, 'sv_1')
  assert.equal(sent[0].body.quoteId, 'qt_1')
  assert.equal(sent[0].body.quantity, '180')
  assert.match(sent[0].body.idempotencyKey, /^hub-select:[0-9a-f]{40}$/)
  assert.equal(sent[0].body.unitPrice, undefined)
  assert.match(res.text, /第 8 版/)
  assert.match(res.text, /180 人 × 未核算/)
  assert.match(res.text, /需要询价后再补/)
  assert.match(res.text, /档期一律是「未知」/)
  await assert.rejects(run('study_planning_add_supplier_resource', { projectId: 'p_abc', expectedRevision: 7, serviceId: 'sv_1', quantity: '-3' }), /数量需要是正数/)
  assert.equal(sent.length, 1)
})

test('依赖检查：GET hub-status', async () => {
  const { sent, run } = setup(() => ({ status: 200, json: { items: [] } }))
  const res = await run('study_check_dependencies', { projectId: 'p_abc' })
  assert.equal(sent[0].url.pathname, '/api/projects/p_abc/planning/hub-status')
  assert.match(res.text, /没有来自企业供应商库的项目/)
})

test('连不上后端如实报错', async () => {
  const tools = new Map<string, any>()
  const ctx: any = { tools: { register: (t: any) => tools.set(t.name, t) }, skills: { register: () => () => {} }, effect: (fn: () => unknown) => fn() }
  apply(ctx, { studyApiBase: 'http://backend.test', env: {}, fetchImpl: (async () => { throw new TypeError('fetch failed') }) as typeof fetch })
  await assert.rejects(tools.get('study_get_enterprise_profile').execute({}, {}), /连不上研学数据后端/)
})

test('租户凭据：租户实例缺凭据时拒绝启动；本机不带', () => {
  assert.equal(resolveTenantToken({}), null)
  assert.equal(resolveTenantToken({ YX_TENANT_TOKEN: ' t ' }), 't')
  assert.throws(() => resolveTenantToken({ YX_TENANT_ID: 'tn_1' }), /缺少租户凭据/)
  const { sent, run } = setup(() => ({ status: 200, json: { profile: { revision: 0 } } }), {})
  return run('study_get_enterprise_profile', {}).then(() => { assert.equal(sent[0].headers.authorization, undefined); assert.equal(sent[0].headers['x-yx-actor'], 'agent') })
})
