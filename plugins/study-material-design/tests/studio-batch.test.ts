import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { archiveResult, eligible, entryFor, problems, runBatch, type BatchHost, type BatchRun } from '../src/client/studio/batch.ts'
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

test('归档：先存进素材中心再把清单行标成已归档；不在清单里的、格式不对的如实拒绝；上传失败不标行', async () => {
  const banner = MATERIAL_BY_ID.get('banner')!
  const row = { rowId: 'pm_1', name: '研学条幅', projectMaterialId: 'banner', supported: true, quantity: 1, assetId: null,
    revision: 3, materialId: 'banner', values: { title: '湿地观鸟' }, size: { ...banner.sizes[0]!, index: 0, text: '', ratio: '' } }
  const inSheet = entryFor(banner, DEFAULT_STATE, facts, row)
  const steps: unknown[] = []
  const deps = {
    upload: async (blob: Blob, name: string, projectId: string, _s?: AbortSignal, tags?: string[]) => { steps.push(['upload', name, projectId, tags, blob.type]); return { id: 'a_1', url: '/x' } },
    complete: async (projectId: string, rowId: string, assetId: string) => { steps.push(['complete', projectId, rowId, assetId]) },
  }
  const png = new Blob(['x'], { type: 'image/png' })
  assert.deepEqual(await archiveResult('p', inSheet, png, undefined, deps), { assetId: 'a_1', check: null })
  assert.deepEqual(steps, [['upload', '研学条幅-湿地观鸟.png', 'p', ['研学条幅'], 'image/png'], ['complete', 'p', 'pm_1', 'a_1']])
  await assert.rejects(archiveResult('p', entry('banner'), png, undefined, deps), /不在物料清单里/)
  await assert.rejects(archiveResult('p', inSheet, new Blob(['x'], { type: 'image/webp' }), undefined, deps), /只收 PNG \/ JPEG/)
  steps.length = 0
  await assert.rejects(archiveResult('p', inSheet, png, undefined, { ...deps, upload: async () => { throw Error('素材中心暂时不可用') } }), /素材中心暂时不可用/)
  assert.deepEqual(steps, [], '没存进素材中心，就不把这一行标成已归档')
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
