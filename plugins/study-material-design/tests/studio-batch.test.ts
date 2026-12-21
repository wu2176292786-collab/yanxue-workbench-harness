import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { saveBatchDraft, eligible, entryFor, problems, runBatch, type BatchHost, type BatchRun } from '../src/client/studio/batch.ts'
import { MATERIAL_BY_ID } from '../src/client/studio/materials.ts'
import { DEFAULT_STATE } from '../src/client/studio/store.ts'

const facts = { theme: '湿地观察' }
const entry = (id: string) => entryFor(MATERIAL_BY_ID.get(id)!, DEFAULT_STATE, facts)
const hero = { assetId: 'a', url: '/hero', specRevision: 0, setAt: 1 }

function fixture(t: TestContext) {
  const scope = new AbortController()
  const batch = new AbortController()
  const sent: string[] = []
  const checked: string[] = []
  const prices = [10, 10]
  const host: BatchHost = {
    referenceModel: 'edit', quality: 'high', generating: false, configured: true, canReference: true, error: null, selected: null,
    generate(prompt, _, options) {
      assert.equal(options.reference, opts.reference)
      assert.equal(options.count, 1)
      assert.equal(options.projectId, 'p')
      sent.push(prompt)
      host.selected = { projectId: 'p', id: 'image-' + sent.length, prompt }
    },
  }
  const opts: BatchRun = {
    entries: [entry('banner'), entry('backdrop')], signal: AbortSignal.any([scope.signal, batch.signal]),
    scope: { projectId: 'p', facts, epoch: 1, storage: undefined, signal: scope.signal },
    state: DEFAULT_STATE, visual: { hero, spec: null }, reference: new File(['ref'], 'hero.png'),
    price: 10, ratios: ['3:2'], host: () => host, progress() {},
  }
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url.endsWith('/pricing')) return Response.json({ pricing: { imageModels: [{ model: 'edit', creditsPerImage: prices.shift() }] } })
    if (url.endsWith('/visual')) return Response.json({ hero, spec: null })
    if (url.endsWith('/studio/sheet')) return Response.json({ projectId: 'p', items: [] })
    assert.equal(url, '/study/api/studio/prompt')
    const body = JSON.parse(String(init.body))
    assert.equal(body.model, 'edit')
    checked.push(body.materialId)
    return Response.json({ prompt: body.materialId, aspectRatio: '3:2', visualSpecRevision: null })
  })
  return { opts, sent, checked, host, prices, scope, batch }
}

test('同类不同队伍按行区分，已归档行除外，份数不复制设计稿', () => {
  const flag = MATERIAL_BY_ID.get('flag')!
  const row = { rowId: 'r', name: '队旗', projectMaterialId: 'm', supported: true, quantity: 6, assetId: null,
    revision: 1, materialId: flag.id, values: { title: '白鹭队' }, size: { ...flag.sizes[0]!, index: 0, text: '', ratio: '3:2' } }
  assert.ok(eligible(row))
  assert.ok(!eligible({ ...row, assetId: 'done' }))
  const draft = entryFor(flag, DEFAULT_STATE, facts, row)
  assert.notEqual(draft.key, entryFor(flag, DEFAULT_STATE, facts, { ...row, rowId: 'other' }).key)
  assert.match(problems(draft).join(), /队色/)
  draft.values.teamColor = '蓝色'
  assert.deepEqual(problems(draft), [])
  assert.ok(problems({ ...draft, size: { w: 8192, h: 8192, unit: 'px' } }).length)
})

test('全批预检后逐项使用同一张主视觉，只发一次', async t => {
  const { opts, sent, checked } = fixture(t)
  opts.progress = () => assert.deepEqual(checked, ['banner', 'backdrop'])
  await runBatch(opts)
  assert.deepEqual(sent, checked)
})

test('缺主视觉、重复项、第二项不完整及清单行已失效均不出图', async t => {
  const { opts, sent } = fixture(t)
  const [a, b] = opts.entries
  await assert.rejects(runBatch({ ...opts, visual: { hero: null, spec: null } }), /主视觉/)
  await assert.rejects(runBatch({ ...opts, entries: [a!, a!] }), /重复/)
  await assert.rejects(runBatch({ ...opts, entries: [a!, { ...b!, values: {} }] }), /补齐/)
  b!.row = { name: '背景板', rowId: 'gone', supported: true, quantity: 1, assetId: null, revision: 2, projectMaterialId: 'm' }
  await assert.rejects(runBatch(opts), /已变化/)
  assert.deepEqual(sent, [])
})

test('单价上涨时停止后续任务', async t => {
  const { opts, prices, sent } = fixture(t)
  prices[1] = 15
  await assert.rejects(runBatch(opts), /单价/)
  assert.deepEqual(sent, ['banner'])
})

for (const reason of ['切换项目', '停止后续任务']) {
  test(reason + '不再发第二张', async t => {
    const { opts, scope, batch, sent } = fixture(t)
    opts.progress = (_, status) => {
      if (status.startsWith('已生成')) (reason === '切换项目' ? scope : batch).abort()
    }
    await assert.rejects(runBatch(opts), { name: 'AbortError' })
    assert.deepEqual(sent, ['banner'])
  })
}

test('其他项目的画布结果不算成功，出错不重试', async t => {
  const { opts, host, sent } = fixture(t)
  host.generate = prompt => {
    sent.push(prompt)
    host.selected = { projectId: 'wrong', id: 'image', prompt }
    host.error = '任务失败'
  }
  await assert.rejects(runBatch(opts), /任务失败/)
  assert.deepEqual(sent, ['banner'])
})

for (const failure of ['保存失败', '宿主报错']) {
  test(failure + '时保留可下载的当前稿，并且不再收费生成下一项', async t => {
    const { opts, host, sent } = fixture(t)
    const original = host.generate
    const output = new Blob(['image'])
    host.selectedBlob = async () => output
    host.generate = (...args) => {
      original(...args)
      if (failure === '保存失败') host.selected!.historyFailed = true
      else host.error = '宿主报错'
    }
    let retained
    opts.progress = (_, _status, blob) => { if (blob) retained = blob }
    await assert.rejects(runBatch(opts), new RegExp(failure))
    assert.deepEqual(sent, ['banner'])
    assert.equal(retained, output)
  })
}

test('批量出稿按清单行存入素材中心，提交验收前不修改完成状态', async () => {
  const banner = MATERIAL_BY_ID.get('banner')!
  const row = { rowId: 'pm_1', name: '研学条幅', projectMaterialId: 'banner', supported: true, quantity: 1, assetId: null,
    revision: 3, materialId: 'banner', values: { title: '湿地观鸟' }, size: { ...banner.sizes[0]!, index: 0, text: '', ratio: '' } }
  const inSheet = entryFor(banner, DEFAULT_STATE, facts, row)
  const steps: unknown[] = []
  const upload = async (blob: Blob, name: string, projectId: string, _s?: AbortSignal, tags?: string[], target?: unknown) => {
    steps.push(['upload', name, projectId, tags, blob.type, target]); return { id: 'a_1', url: '/x' }
  }
  const png = new Blob(['x'], { type: 'image/png' })
  const composited = new Blob(['composed'], { type: 'image/png' })
  const composeCalls: unknown[] = []
  const compose = async (projectId: string, rowId: string, image: Blob) => { composeCalls.push([projectId, rowId, image.type]); return composited }
  assert.deepEqual(await saveBatchDraft('p', inSheet, png, undefined, upload, compose), { id: 'a_1', url: '/x' })
  assert.deepEqual(composeCalls, [['p', 'pm_1', 'image/png']], '底图先送后端叠文字，再入素材中心')
  assert.deepEqual(steps, [['upload', '研学条幅-湿地观鸟.png', 'p', ['研学条幅'], 'image/png', { materialRowId: 'pm_1', materialId: 'banner' }]])
  await assert.rejects(saveBatchDraft('p', entry('banner'), png, undefined, upload, compose), /不在物料清单里/)
  await assert.rejects(saveBatchDraft('p', inSheet, new Blob(['x'], { type: 'image/webp' }), undefined, upload, compose), /只收 PNG \/ JPEG/)
  steps.length = 0
  await assert.rejects(saveBatchDraft('p', inSheet, png, undefined, async () => { throw Error('素材中心暂时不可用') }, compose), /素材中心暂时不可用/)
  assert.deepEqual(steps, [], '没存进素材中心，就不把这一行标成已归档')
  // 合成返回 null = 这一行没有可叠的文字，原图直接入素材中心
  steps.length = 0; composeCalls.length = 0
  await saveBatchDraft('p', inSheet, png, undefined, upload, async () => null)
  assert.equal(steps.length, 1, '无文字层时原图照常归档')
  // 合成失败如实抛出——无字底图不能当成品归档；且失败发生在上传之前
  steps.length = 0
  await assert.rejects(saveBatchDraft('p', inSheet, png, undefined, upload, async () => { throw Error('文字合成服务缺少字体文件') }), /字体文件/)
  assert.deepEqual(steps, [], '合成失败就不上传——无字底图不能进素材中心')
})

test('勾选正开在表单里的那一行：以表单里刚填的内容为准；没打开的行用清单上的内容', () => {
  const flag = MATERIAL_BY_ID.get('flag')!
  const row = { rowId: 'r', name: '队旗', projectMaterialId: 'flag', supported: true, quantity: 1, assetId: null,
    revision: 1, materialId: flag.id, values: { camp: '湿地营', slogan: '旧口号' }, style: '', extra: '', size: { ...flag.sizes[0]!, index: 0, text: '', ratio: '3:2' } }
  const state = { ...DEFAULT_STATE, values: { flag: { title: '白鹭队', teamColor: '橙色', slogan: ' ' } }, style: '国潮', extras: { flag: '多留白' } }
  const opened = entryFor(flag, state, facts, row, true)
  assert.deepEqual(opened.values, { camp: '湿地营', title: '白鹭队', teamColor: '橙色' })
  assert.deepEqual([opened.style, opened.extra], ['国潮', '多留白'])
  assert.deepEqual(problems(opened), [])
  const closed = entryFor(flag, state, facts, row)
  assert.deepEqual(closed.values, { camp: '湿地营', slogan: '旧口号' })
  assert.match(problems(closed).join(), /队名/)
})

import { canPrint, previewPrint } from '../src/client/studio/print-api.ts'
test('印刷选稿只接入已开启的实体物料，旧部署与已归档行不重复制作', () => {
  const row = { rowId:'m1', supported:true, materialId:'banner', projectMaterialId:'banner', name:'条幅',
    quantity:1, assetId:null, artworkEnabled:true }
  assert.equal(canPrint(row, 'cm'), true)
  assert.equal(canPrint(row, 'px'), false)
  assert.equal(canPrint({ ...row, materialId:'social' }, 'cm'), false)
  assert.equal(canPrint({ ...row, assetId:'a_1' }, 'cm'), false)
  assert.equal(canPrint({ ...row, artworkEnabled:false }, 'cm'), false)
  assert.equal(canPrint(undefined, 'mm'), false)
})
test('预览拒绝其他项目、其他行、旧版本或模式错配的响应', async () => {
  const target = { projectId:'p1',rowId:'m1',revision:2 }
  const input = new Blob(['fixture'], {type:'image/png'})
  const signal = new AbortController().signal
  for(const patch of [{projectId:'p2'}, {rowId:'m2'}, {revision:3}, {mode:'ink'}]){
    await assert.rejects(previewPrint(target,input,'standard',signal,async () =>
      Response.json({...target,mode:'standard',proofId:'0'.repeat(64),...patch})), /清单不符/)
  }
})
