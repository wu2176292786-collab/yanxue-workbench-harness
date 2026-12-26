/** 物料任务单的界面入口和 Agent 工具：发什么请求、怎么把表单和清单对上、怎么向模型描述清单。用假的后端。 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { MATERIAL_BY_ID } from '../src/client/studio/materials.ts'
import { SheetError, formFromItem, getSheet, patchSheetItem, sheetAddFromForm, sheetItemPrompt, sheetPatchFromForm, type Sheet, type SheetItem } from '../src/client/studio/sheet-api.ts'
import { createSheetStore } from '../src/client/studio/sheet-store.ts'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { StudyApi } from '../src/study-api.ts'
import { describeSheet, studioTools } from '../src/studio-tools.ts'

const banner = MATERIAL_BY_ID.get('banner')!
const ITEM: SheetItem = {
  rowId: 'pm_1', supported: true, materialId: 'banner', projectMaterialId: 'banner', name: '研学条幅', quantity: 2,
  size: { ...banner.sizes[7]!, text: '800 × 70 cm', ratio: '80 : 7', index: 7 },
  values: { title: '湿地观鸟', date: '2027年4月12日' }, sources: { title: 'agent', date: 'project' }, style: '', extra: '',
  missing: [], addedBy: 'agent', confirmed: false, state: 'unconfirmed', stateLabel: '待确认', next: 'confirm', changedAfterArchive: false, assetId: null, revision: 3,
}
const SHEET: Sheet = {
  projectId: 'p_1', items: [ITEM, { rowId: 'pm_2', supported: false, projectMaterialId: 'bus-sticker', name: '车贴', quantity: 1, assetId: null, note: '图像工作台还没有这种物料的规格，不能在这里生成' }],
  counts: { total: 2, unconfirmed: 1, incomplete: 0, ready: 0, requested: 0, changed: 0, done: 0, unsupported: 1 }, visual: { specRevision: 2, hasHero: false },
}
const form = { materialId: 'banner', picked: 7 as number | 'custom', size: banner.sizes[7]!, values: { title: '湿地观鸟', date: '2027年4月12日' }, style: '', extra: '' }
const fake = (handler: (url: string, init: RequestInit) => { status?: number; json: unknown }) => {
  const seen: { url: string; method: string; body: unknown }[] = []
  const impl = (async (url: RequestInfo | URL, init?: RequestInit) => {
    seen.push({ url: String(url), method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : undefined })
    const { status = 200, json } = handler(String(url), init ?? {})
    return new Response(JSON.stringify(json), { status })
  }) as typeof fetch
  return { impl, seen }
}

test('打开清单上的一行：它的内容就是表单内容；工作台不支持的行打不开', () => {
  assert.deepEqual(formFromItem(ITEM), { materialId: 'banner', sizeIndex: 7, values: { title: '湿地观鸟', date: '2027年4月12日' }, style: '', extra: '' })
  assert.deepEqual(formFromItem({ ...ITEM, size: { w: 720, h: 70, unit: 'cm', text: '720 × 70 cm', ratio: '72 : 7', custom: true } })!.custom, { w: '720', h: '70', unit: 'cm' })
  assert.equal(formFromItem(SHEET.items[1]!), null)
})

test('加入清单：只带这种物料自己的、填了的字段', () => {
  assert.deepEqual(sheetAddFromForm({ ...form, values: { title: '湿地观鸟', subtitle: ' ', slogan: '旧字段' }, style: '国潮', extra: '多留白' }),
    { materialId: 'banner', sizeIndex: 7, values: { title: '湿地观鸟' }, style: '国潮', extra: '多留白' })
})

test('生成前写回清单：带版本号；表单里清空的字段发空字符串', () => {
  assert.deepEqual(sheetPatchFromForm(ITEM, { ...form, values: { title: '候鸟季', date: '' }, picked: 'custom', size: { w: 720, h: 70, unit: 'cm' } }),
    { expectedRevision: 3, customSize: { w: 720, h: 70, unit: 'cm' }, values: { title: '候鸟季', date: '' }, style: '', extra: '' })
})

test('请求走同源代理；后端拒绝时把原因和错误码带回来', async () => {
  const ok = fake(() => ({ json: SHEET }))
  assert.equal((await getSheet('p_1', undefined, ok.impl)).items.length, 2)
  assert.deepEqual(ok.seen[0], { url: '/study/api/projects/p_1/studio/sheet', method: 'GET', body: undefined })
  const conflict = fake(() => ({ status: 409, json: { error: 'sheet_conflict', message: '这一行已经是第 4 版，你依据的是第 3 版。请重新读取物料清单后再改。' } }))
  await assert.rejects(patchSheetItem('p_1', 'pm_1', { expectedRevision: 3, values: {} }, undefined, conflict.impl),
    (e: unknown) => e instanceof SheetError && e.status === 409 && e.code === 'sheet_conflict' && /第 4 版/.test(e.message))
  assert.equal(conflict.seen[0]!.url, '/study/api/projects/p_1/studio/sheet/items/pm_1')
  const prompt = fake(() => ({ json: { prompt: '角色：……', aspectRatio: '7:1', exactRatio: false, visualSpecRevision: 2, notes: [], item: ITEM } }))
  await sheetItemPrompt('p_1', 'pm_1', { model: 'minimax-H3' }, undefined, prompt.impl)
  assert.deepEqual(prompt.seen[0], { url: '/study/api/projects/p_1/studio/sheet/items/pm_1/prompt', method: 'POST', body: { model: 'minimax-H3' } })
})

test('界面里的清单缓存：换项目清空、打开的行被删后不再算打开、读失败如实记下', async () => {
  let current: Sheet = SHEET
  let broken = false
  const { impl } = fake(() => broken ? { status: 502, json: {} } : { json: current })
  const store = createSheetStore(impl)
  await store.load('p_1')
  store.open('pm_1')
  assert.equal(store.active()?.name, '研学条幅')
  store.put('p_1', { ...ITEM, confirmed: true, state: 'ready', stateLabel: '可以生成' })
  assert.equal(store.active()?.state, 'ready')
  current = { ...SHEET, items: [SHEET.items[1]!] }
  await store.reload()
  assert.equal(store.getSnapshot().activeRowId, null)
  broken = true
  await store.reload()
  assert.equal(store.getSnapshot().error, '研学后端暂时不可用，请稍后再试')
  assert.equal(store.getSnapshot().sheet?.items.length, 1, '读失败时保留上一次读到的内容')
  broken = false; current = { ...SHEET, projectId: 'p_2', items: [] }
  await store.load('p_2')
  assert.deepEqual([store.getSnapshot().projectId, store.getSnapshot().sheet?.items.length, store.getSnapshot().error], ['p_2', 0, null])
  await store.load(null)
  assert.equal(store.getSnapshot().sheet, null)
})

test('Agent 工具：读到的清单写清每行的状态、内容来源和下一步', async () => {
  const calls: unknown[][] = []
  const api = {
    materials: async () => [],
    studioMaterials: async () => ({ materials: [], styles: [] }),
    studioPrompt: async () => { throw new Error('unused') },
    sheet: async (...args: unknown[]) => { calls.push(['sheet', ...args.slice(0, 1)]); return SHEET },
    sheetAdd: async (...args: unknown[]) => { calls.push(['add', ...args.slice(0, 2)]); return { added: [ITEM], sheet: SHEET } },
    sheetUpdate: async (...args: unknown[]) => { calls.push(['update', ...args.slice(0, 3)]); return { changed: true, item: ITEM } },
    sheetPrompt: async (...args: unknown[]) => { calls.push(['prompt', ...args.slice(0, 3)]); throw new Error('unused') },
  }
  const tool = (name: string) => studioTools(api as any).find(t => t.name === name) as any
  const exec = { signal: new AbortController().signal }
  const text = tool('study_sheet_get').output.render({}, await tool('study_sheet_get').execute({ projectId: 'p_1' }, exec))[0].text
  assert.equal(text, describeSheet(SHEET))
  assert.match(text, /物料清单共 2 行：待确认 1、待补内容 0、可以生成 0、已发起生成 0、需要重新生成 0、已归档 0、工作台不支持 1。/)
  assert.match(text, /- pm_1 · 研学条幅 ×2 · 800 × 70 cm · 第 3 版 · 待确认/)
  assert.match(text, /内容：title「湿地观鸟」（助手填）；date「2027年4月12日」（项目资料）/)
  assert.match(text, /下一步：等用户在物料清单里确认；确认前不能生成，不要替用户确认/)
  assert.match(text, /- pm_2 · 车贴 ×1：图像工作台还没有这种物料的规格/)
  const added = tool('study_sheet_add').output.render({}, await tool('study_sheet_add').execute({ projectId: 'p_1', items: [{ materialId: 'banner' }] }, exec))[0].text
  assert.match(added, /已提议 1 种物料，都是「待确认」：请用户在图像工作台的物料清单里确认。/)
  await tool('study_sheet_update').execute({ projectId: 'p_1', rowId: 'pm_1', expectedRevision: 3, values: { subtitle: '走进自然' } }, exec)
  assert.deepEqual(calls, [['sheet', 'p_1'], ['add', 'p_1', [{ materialId: 'banner' }]], ['update', 'p_1', 'pm_1', { expectedRevision: 3, values: { subtitle: '走进自然' } }]])
  assert.match(describeSheet({ ...SHEET, items: [], counts: { ...SHEET.counts, total: 0 } }), /物料清单还是空的/)
})

test('Agent 入口的每个请求都带 x-yx-actor: agent 和租户凭据', async () => {
  const seen: { method: string; url: string; actor: unknown; auth: unknown }[] = []
  const server = createServer((req, res) => {
    req.resume()
    req.on('end', () => {
      seen.push({ method: req.method ?? '', url: req.url ?? '', actor: req.headers['x-yx-actor'], auth: req.headers.authorization })
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify(SHEET))
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  try {
    const api = new StudyApi({ baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, tenantToken: 'tenant-token' })
    await api.sheet('p_1')
    await api.sheetAdd('p_1', [{ materialId: 'banner' }])
    await api.sheetUpdate('p_1', 'pm_1', { expectedRevision: 3 })
    await api.sheetPrompt('p_1', 'pm_1', {})
    assert.deepEqual(seen.map(r => [r.method, r.url]), [
      ['GET', '/api/projects/p_1/studio/sheet'], ['POST', '/api/projects/p_1/studio/sheet/items'],
      ['PATCH', '/api/projects/p_1/studio/sheet/items/pm_1'], ['POST', '/api/projects/p_1/studio/sheet/items/pm_1/prompt'],
    ])
    for (const r of seen) assert.deepEqual([r.actor, r.auth], ['agent', 'Bearer tenant-token'])
  } finally {
    await new Promise(resolve => server.close(resolve))
  }
})

test('旧项目的延迟确认不能写入新项目，刷新也不能替换打开时的表单版本', async () => {
  let current = SHEET
  const store = createSheetStore(fake(() => ({ json: current })).impl)
  await store.load('p_1')
  store.open(ITEM.rowId)
  current = { ...SHEET, items: [{ ...ITEM, revision: 4 }] }
  await store.reload()
  assert.equal(store.getSnapshot().openedRevision, 3)
  assert.equal(store.active()?.revision, 4)
  store.open(ITEM.rowId)
  assert.equal(store.getSnapshot().openedRevision, 4)
  current = { ...SHEET, projectId: 'p_2', items: [] }
  await store.load('p_2')
  store.put('p_1', { ...ITEM, revision: 5, confirmed: true })
  assert.deepEqual(store.getSnapshot().sheet?.items, [])
  assert.equal(store.getSnapshot().openedRevision, null)
})

test('Agent 读到的清单写清楚有没有用户批准的生成批次、还能发起几张', () => {
  const none = describeSheet(SHEET)
  assert.match(none, /还没有用户批准的生成批次：助手现在不能发起生成。/)
  const ready = { ...ITEM, confirmed: true, state: 'ready' as const, stateLabel: '可以生成', next: 'generate' }
  assert.match(describeSheet({ ...SHEET, items: [ready] }), /下一步：内容齐了。要生成得先有用户批准的批次/)
  const run = { id: 'run_1', total: 2, claimed: 1, archived: 0, remaining: 1, outdated: 0 }
  const approved = describeSheet({ ...SHEET, run, items: [{ ...ready, run: { id: 'run_1', claimed: false, valid: true } }, { ...ready, rowId: 'pm_9', run: { id: 'run_1', claimed: true, valid: true } }] })
  assert.match(approved, /用户批准的生成批次：共 2 张，已发起 1，还可以发起 1，已归档 0。只能做批次里的行，每行一次。/)
  assert.match(approved, /生成批次：用户已批准：用户在当前对话里明确让生成（如「开始吧」）即可用 study_generate_approved_image 执行一次/)
  assert.match(approved, /生成批次：已按用户的批准派发过生成，不要再生成第二次/)
  assert.doesNotMatch(approved, /要生成得先有用户批准的批次/)
  assert.match(describeSheet({ ...SHEET, run: { ...run, outdated: 1 }, items: [{ ...ready, run: { id: 'run_1', claimed: false, valid: false } }] }), /批准失效，请用户重新批准/)
})

test('静默重读：内容变了才更新，不显示读取中；读失败不报错、保留原内容；换了项目的旧结果不采用', async () => {
  let current: Sheet = SHEET
  let broken = false
  let calls = 0
  const { impl } = fake(() => { calls += 1; return broken ? { status: 502, json: {} } : { json: current } })
  const store = createSheetStore(impl)
  await store.load('p_1')
  let renders = 0
  store.subscribe(() => { renders += 1 })
  await store.refresh()
  assert.deepEqual([calls, renders], [2, 0], '内容没变，不触发重绘')
  current = { ...SHEET, items: [{ ...ITEM, revision: 4, values: { title: '助手刚改的' } }, SHEET.items[1]!] }
  await store.refresh()
  assert.deepEqual([renders, store.getSnapshot().sheet?.items[0]?.values?.title, store.getSnapshot().loading], [1, '助手刚改的', false])
  broken = true
  await store.refresh()
  assert.deepEqual([store.getSnapshot().error, store.getSnapshot().sheet?.items.length], [null, 2])
  broken = false
  current = { ...SHEET, projectId: 'p_2', items: [] }
  await store.refresh()
  assert.equal(store.getSnapshot().sheet?.items.length, 2, '别的项目的清单不采用')
})

test('物料专家只读清单与有效预览，不返回整份批次和派单参数', async () => {
  const item = {...ITEM, run:{valid:true, claimed:false, id:'private_batch'}, assetId:'private_asset'}
  const preview = {item, rowId:item.rowId, size:item.size, prompt:'核对文字', imageGenArgs:{prompt:'private_args'}}
  const api = {sheet:async()=>({...SHEET, items:[item]}), sheetPrompt:async()=>preview}
  const tools = studioTools(api as any, () => true)
  const read = (name:string) => (tools.find(t=>t.name===name) as any)
    .execute({projectId:'p_1',rowId:item.rowId},{agent:{}})
  const sheet = await read('study_sheet_get')
  assert.match(sheet.expertText, /湿地观鸟/)
  const result = await read('study_sheet_prompt')
  assert.match(result.expertText, /核对文字/)
  assert.doesNotMatch(JSON.stringify([sheet,result]), /private_|study_register_asset|generate_image/)
  item.run.valid = false
  await assert.rejects(read('study_sheet_prompt'), /有效批准/)
})
