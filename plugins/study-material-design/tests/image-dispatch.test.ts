/**
 * 一次性派单工具（study_generate_approved_image）的单元测试。
 *
 * 用真的 HTTP 服务器扮演研学后端、假的宿主生图工具；不触发任何真实生图。
 * 覆盖的边界：未批准/已派发/批准失效不消耗派单；宿主没有生图工具、主视觉读不到
 * 或不是图片、派单与批准不一致都在领取前失败；领取后严格按派单参数调用一次；
 * 生图失败不自动重试。2026-12-15 起不再有付费生图守卫：直接创意生图按用户决定
 * 恢复可用，防重复扣费由服务端派单的原子消费保证。
 */
import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { apply } from '../src/index.ts'

const PROJECT = 'p_aaaaaaaaaaaaaaaaaaaa'
const ROW = 'pm_row1'

const inputs = { model: 'minimax-H3', useHero: false, heroAssetId: null }
const sheetItem = (run: object | null) => ({
  rowId: ROW, supported: true, materialId: 'banner', projectMaterialId: 'banner', name: '研学条幅', quantity: 2,
  size: { w: 800, h: 70, unit: 'cm', text: '800 × 70 cm', ratio: '80 : 7' },
  values: { title: '湿地观鸟' }, sources: {}, style: '', extra: '', missing: [], addedBy: 'agent', confirmed: true,
  state: 'ready', stateLabel: '可以生成', next: null, changedAfterArchive: false, assetId: null, revision: 3, run,
})
const runOf = (over: object = {}) => ({ id: 'run_1', claimed: false, valid: true, inputs, ...over })
const sheetOf = (run: object | null) => ({
  projectId: PROJECT, items: [sheetItem(run)],
  counts: { total: 1, unconfirmed: 0, incomplete: 0, ready: 1, requested: 0, changed: 0, done: 0, unsupported: 0 },
  visual: { specRevision: 2, hasHero: false },
})
const dispatchPayload = (over: object = {}) => ({
  rowId: ROW, runId: 'run_1', generationKey: 'key-1', model: 'minimax-H3', hero: null,
  material: { id: 'banner', name: '研学条幅', projectMaterialId: 'banner', mode: 'studio', modeLabel: '图像工作台' },
  size: { w: 800, h: 70, unit: 'cm', text: '800 × 70 cm', ratio: '80 : 7' },
  values: { title: '湿地观鸟' }, filledFromProject: [], aspectRatio: '16:9', exactRatio: false,
  drawn: [], reserved: [], visualSpecRevision: 2, notes: [],
  prompt: '派单提示词', imageGenArgs: { prompt: '派单提示词', aspect_ratio: '16:9' },
  item: sheetItem(runOf({ claimed: true })), ...over,
})
const PNG_HEAD = Buffer.concat([Buffer.from([0x89]), Buffer.from('PNG', 'latin1'), Buffer.alloc(32)])

type Reply = { status?: number; json?: unknown; binary?: Buffer }
interface Backend {
  hits: Record<string, number>
  base: string
}
/** 一个记录调用次数的假后端：没配的路径 404，支持 JSON 和二进制应答。 */
async function backend(t: TestContext, routes: Record<string, Reply | (() => Reply)>): Promise<Backend> {
  const hits: Record<string, number> = {}
  const server: Server = createServer((req, res) => {
    req.resume()
    req.on('end', () => {
      const key = `${req.method} ${req.url}`
      hits[key] = (hits[key] ?? 0) + 1
      const route = routes[key]
      const reply = typeof route === 'function' ? route() : route
      if (!reply) { res.writeHead(404, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: 'not_found', message: 'no route' })); return }
      if (reply.binary) {
        res.writeHead(reply.status ?? 200, { 'content-type': 'application/octet-stream' })
        res.end(reply.binary)
        return
      }
      res.writeHead(reply.status ?? 200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(reply.json === undefined ? {} : reply.json))
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())))
  return { hits, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }
}

/** 带假宿主工具的插件上下文。 */
function host(t: TestContext, base: string, defs: Record<string, { parameters?: unknown; execute(args: unknown, exec: unknown): Promise<unknown> }>, role = (): string | undefined => undefined) {
  const home = mkdtempSync(join(tmpdir(), 'yx-dispatch-'))
  const stateFile = join(home, 'workspace.json')
  writeFileSync(stateFile, JSON.stringify({ projectId: PROJECT }))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const tools = new Map<string, any>()
  apply({
    bail: role, on() {}, inject() {}, effect: (f: Function) => f(),
    tools: {
      register: (tool: any) => tools.set(tool.name, tool),
      get: (name: string) => defs[name],
    },
    systemPrompt: { context() {} }, skills: { register() {} },
    webServer: { register() {} },
  } as any, { studyApiBase: base, stateFile })
  const exec = { signal: new AbortController().signal, agent: { session: { header: { cwd: home } } } }
  const tool = tools.get('study_generate_approved_image')!
  assert.ok(tool, '派单工具已注册')
  return { home, tools, exec, call: (args: object) => tool.execute(args, exec) }
}

const genSchema = {
  type: 'object',
  properties: {
    prompt: { type: 'string' },
    aspect_ratio: { type: 'string', enum: ['1:1', '16:9', '9:16'] },
    model: { type: 'string' },
    source_path: { type: 'string' },
  },
  required: ['prompt'],
}

const sheetPath = `GET /api/projects/${PROJECT}/studio/sheet`
const dispatchPath = `POST /api/projects/${PROJECT}/studio/sheet/items/${ROW}/dispatch`

test('未批准、已派发、批准失效的行：领取派单前失败，派单接口零调用', async t => {
  for (const [label, run, pattern] of [
    ['未批准', null, /不在用户批准的生成批次/],
    ['已派发', runOf({ claimed: true }), /已经派发过一次/],
    ['批准失效', runOf({ valid: false }), /批准后改过/],
  ] as const) {
    const be = await backend(t, {
      [sheetPath]: { json: sheetOf(run) },
      [dispatchPath]: { json: dispatchPayload() },
    })
    const h = host(t, be.base, { generate_image: { parameters: genSchema, execute: async () => ({ savedTo: '/x.png' }) } })
    await assert.rejects(h.call({ projectId: PROJECT, rowId: ROW }), pattern)
    assert.equal(be.hits[dispatchPath] ?? 0, 0, `${label}：派单接口不能被调用`)
  }
})

test('缺少执行上下文（旧格式批准）：领取派单前失败', async t => {
  const legacy = { id: 'run_1', claimed: false, valid: true }
  const be = await backend(t, {
    [sheetPath]: { json: sheetOf(legacy) },
    [dispatchPath]: { json: dispatchPayload() },
  })
  const h = host(t, be.base, { generate_image: { parameters: genSchema, execute: async () => ({}) } })
  await assert.rejects(h.call({ projectId: PROJECT, rowId: ROW }), /缺少执行上下文/)
  assert.equal(be.hits[dispatchPath] ?? 0, 0)
})

test('宿主没有生图工具：不消耗派单', async t => {
  const be = await backend(t, {
    [sheetPath]: { json: sheetOf(runOf()) },
    [dispatchPath]: { json: dispatchPayload() },
  })
  const h = host(t, be.base, {})
  await assert.rejects(h.call({ projectId: PROJECT, rowId: ROW }), /宿主没有 generate_image 工具/)
  assert.equal(be.hits[dispatchPath] ?? 0, 0)
})

test('派单与批准不一致：错误明示不要重试，且不调用生图工具', async t => {
  const be = await backend(t, {
    [sheetPath]: { json: sheetOf(runOf()) },
    [dispatchPath]: { json: dispatchPayload({ model: 'seedream-4' }) },
  })
  let generated = 0
  const h = host(t, be.base, { generate_image: { parameters: genSchema, execute: async () => { generated++; return {} } } })
  await assert.rejects(h.call({ projectId: PROJECT, rowId: ROW }), /派单模型和批准时不一致/)
  assert.equal(generated, 0)
})

test('派单参数通不过宿主 schema：错误明示，不调用生图工具', async t => {
  const be = await backend(t, {
    [sheetPath]: { json: sheetOf(runOf()) },
    [dispatchPath]: { json: dispatchPayload({ aspectRatio: '7:1', imageGenArgs: { prompt: 'p', aspect_ratio: '7:1' } }) },
  })
  let generated = 0
  const h = host(t, be.base, { generate_image: { parameters: genSchema, execute: async () => { generated++; return {} } } })
  await assert.rejects(h.call({ projectId: PROJECT, rowId: ROW }), /不接受派单参数/)
  assert.equal(generated, 0)
})

test('成功路径：严格按派单参数调用一次生图，返回结构化结果', async t => {
  const be = await backend(t, {
    [sheetPath]: { json: sheetOf(runOf()) },
    [dispatchPath]: { json: dispatchPayload() },
  })
  const seen: unknown[] = []
  const h = host(t, be.base, {
    generate_image: {
      parameters: genSchema,
      execute: async args => { seen.push(args); return { savedTo: '/tmp/out.png', attachmentId: 'sha256:abc' } },
    },
  })
  const result = await h.call({ projectId: PROJECT, rowId: ROW }) as any
  assert.equal(result.ok, true)
  assert.deepEqual(seen, [{ prompt: '派单提示词', aspect_ratio: '16:9', model: 'minimax-H3' }])
  assert.equal(result.savedTo, '/tmp/out.png')
  assert.equal(result.generationKey, 'key-1')
})

test('生图失败：错误明示已领取派单、不要重试', async t => {
  const be = await backend(t, {
    [sheetPath]: { json: sheetOf(runOf()) },
    [dispatchPath]: { json: dispatchPayload() },
  })
  let attempts = 0
  const h = host(t, be.base, {
    generate_image: { parameters: genSchema, execute: async () => { attempts++; throw new Error('上游 500') } },
  })
  await assert.rejects(h.call({ projectId: PROJECT, rowId: ROW }), /已领取派单，但生图提交失败：上游 500。不要重试/)
  assert.equal(be.hits[dispatchPath], 1)
  assert.equal(attempts, 1)
})

test('参考主视觉：走 edit_image 并带 source_path', async t => {
  const heroInputs = { model: 'doubao-seededit', useHero: true, heroAssetId: 'a_hero-1' }
  const heroSheet = sheetOf({ id: 'run_1', claimed: false, valid: true, inputs: heroInputs })
  const be = await backend(t, {
    [sheetPath]: { json: heroSheet },
    'GET /api/assets?limit=200': { json: { assets: [{ id: 'a_hero-1', url: '/api/files/f_hero' }], total: 1 } },
    'GET /api/files/f_hero': { binary: PNG_HEAD },
    [dispatchPath]: { json: dispatchPayload({ model: 'doubao-seededit', hero: { assetId: 'a_hero-1', url: '/api/files/f_hero' }, generationKey: 'key-hero' }) },
  })
  const seen: unknown[] = []
  const h = host(t, be.base, {
    edit_image: {
      parameters: genSchema,
      execute: async args => { seen.push(args); return { savedTo: '/tmp/edited.png' } },
    },
  })
  const result = await h.call({ projectId: PROJECT, rowId: ROW }) as any
  assert.equal(result.ok, true)
  assert.equal(seen.length, 1)
  const args = seen[0] as Record<string, unknown>
  assert.equal(args.prompt, '派单提示词')
  assert.equal(args.aspect_ratio, '16:9')
  assert.equal(args.model, 'doubao-seededit')
  assert.match(String(args.source_path), /\.study-assets\/a_hero-1\.png$/, '主视觉落到工作区后作为 source_path')
})

test('主视觉素材不存在或不是图片：领取派单前失败', async t => {
  const heroInputs = { model: 'doubao-seededit', useHero: true, heroAssetId: 'a_hero-1' }
  const heroSheet = sheetOf({ id: 'run_1', claimed: false, valid: true, inputs: heroInputs })
  for (const [label, assets, binary, pattern] of [
    ['素材不存在', { assets: [], total: 0 }, PNG_HEAD, /主视觉已经不存在/],
    ['不是图片', { assets: [{ id: 'a_hero-1', url: '/api/files/f_hero' }], total: 1 }, Buffer.from('plain text'), /不是 PNG\/JPEG/],
  ] as const) {
    const be = await backend(t, {
      [sheetPath]: { json: heroSheet },
      'GET /api/assets?limit=200': { json: assets },
      'GET /api/files/f_hero': { binary },
      [dispatchPath]: { json: dispatchPayload() },
    })
    let edited = 0
    const h = host(t, be.base, { edit_image: { parameters: genSchema, execute: async () => { edited++; return {} } } })
    await assert.rejects(h.call({ projectId: PROJECT, rowId: ROW }), pattern)
    assert.equal(edited, 0, label)
    assert.equal(be.hits[dispatchPath] ?? 0, 0, `${label}：派单接口不能被调用`)
  }
})


test('试点镜像不注册后台派单，即使误继承了全局开关', async t => {
  const { installBackground } = await import('../src/background.ts')
  const env = { NODE_ENV: 'production', YX_EXPERT_PROFILE: 'study-experts', YX_STUDIO_BACKGROUND: 'on',
    YX_PLATFORM_CONFIG_URL: 'http://spawner.invalid', YX_PLATFORM_CONFIG_TOKEN: 'fixture' }
  for (const [key, value] of Object.entries(env)) {
    const old = process.env[key]
    t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old })
    process.env[key] = value
  }
  const worker = installBackground({ inject() {}, effect() { assert.fail('试点不应启动后台工作线程') } } as any, {} as any)
  assert.deepEqual(await worker.status({}, new URL('http://instance.invalid/')), { enabled: false })
})

test('普通组和专家组在试点收到同一份物料进度，不传价格、底图、审批标识或生成参数', async t => {
  const original = process.env.YX_EXPERT_PROFILE
  t.after(() => { if (original === undefined) delete process.env.YX_EXPERT_PROFILE; else process.env.YX_EXPERT_PROFILE = original })
  process.env.YX_EXPERT_PROFILE = 'study-experts'
  let role: string | undefined
  const sheet = sheetOf(runOf({ claimed: true, valid: false,
    background: { state: 'failed', count: 1, price: 50, rawUrl: 'private-url' } }))
  const material = { id: ROW, materialId: 'banner', quantity: 2, status: 'failed', assetId: 'prior', specs: { prompt: 'private-text' } }
  Object.assign(sheet.items[0], { assetId: 'prior' })
  const materials = [material]
  let response: typeof sheet | null = sheet
  const { base, hits } = await backend(t, {
    [`GET /api/projects/${PROJECT}`]: { json: { project: { projectId: PROJECT, name: '合成项目' },
      materials } },
    [sheetPath]: () => ({ json: response }),
  })
  const { tools, exec } = host(t, base, {}, () => role)
  const get = tools.get('study_get_project')
  const read = async () => get.execute({ projectId: PROJECT }, exec)
  const ordinary = await read()
  role = 'material-designer'
  const expert = await read()
  assert.deepEqual(ordinary, expert)
  assert.deepEqual(expert.materials[0].progress, { batchSize: 1, claimed: true, state: 'failed', archived: false })
  assert.doesNotMatch(JSON.stringify(expert), /price|private-|run_1|minimax/)
  assert.match(expert.expertText, /"claimed":true/)
  sheet.projectId = 'p_other'
  await assert.rejects(read(), /不一致/)
  assert.equal(hits[sheetPath], 3)
  sheet.projectId = PROJECT
  response = null
  await assert.rejects(read(), /任务单/)
  response = sheet
  materials.push({ ...material })
  sheet.items.push({ ...sheet.items[0], rowId: 'pm_other' })
  await assert.rejects(read(), /不一致/)
})

test('正式物料专家核对未派发批准，仅返回可核对状态，不暴露批准标识、底图或价格', async t => {
  const prior = process.env.YX_EXPERT_PROFILE
  t.after(() => { if (prior === undefined) delete process.env.YX_EXPERT_PROFILE; else process.env.YX_EXPERT_PROFILE = prior })
  process.env.YX_EXPERT_PROFILE = 'study-production'
  const {base,hits} = await backend(t,{
    [`GET /api/projects/${PROJECT}`]: {json:{project:{projectId:PROJECT},materials:[{id:ROW,materialId:'banner',quantity:2,status:'ready'}]}},
    [sheetPath]: {json:sheetOf(runOf())},
    [`GET /api/projects/${PROJECT}/planning`]: {json:{projectId:PROJECT,requirements:{
      teachers:{value:4,status:'confirmed',source:'user',sourceRef:'私人记录'},
      students:{value:48,status:'pending',source:'agent'},
      contact:{value:'私人号码',status:'confirmed',source:'user'},
      budgetBasis:{value:'students',status:'confirmed',source:'user'},
    }}},
  })
  const {tools,exec} = host(t,base,{},()=> 'material-designer')
  const result = await tools.get('study_get_project').execute({projectId:PROJECT},exec)
  assert.deepEqual(result.requirements,{teachers:{value:4,status:'confirmed',source:'user'},
    budgetBasis:{value:'students',status:'confirmed',source:'user'}})
  assert.doesNotMatch(result.expertText,/私人|pending/)
  assert.deepEqual(result.materials[0].approval,{valid:true,claimed:false})
  assert.doesNotMatch(JSON.stringify(result),/price|run_1|inputs|minimax/)
  assert.equal(hits[dispatchPath] ?? 0,0)
})
