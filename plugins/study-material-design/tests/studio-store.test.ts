/** 物料工作台的本地状态：各物料各自记住、刷新不丢、历史能载回当时的填写内容。 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEFAULT_STATE, applyGeneration, findGeneration, hasDraft, loadState, projectStorage, rememberGeneration, reviveForm, saveState, type StudioState } from '../src/client/studio/store.ts'

const KNOWN = new Set(['banner', 'poster', 'certificate'])
const memory = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v) }, raw: m } }

test('填过的内容按物料分别保存，刷新后还在；搜索词和当前页签不保存', () => {
  const storage = memory()
  const state: StudioState = { ...DEFAULT_STATE, materialId: 'poster', values: { banner: { title: '走进自然' }, poster: { title: '春日研学营', date: '4月15日' } }, sizeIndex: { banner: 2, poster: 'custom' },
    custom: { poster: { w: '70', h: '100', unit: 'cm' } }, style: '国潮水墨', query: '海报', view: 'canvas', libraryOpen: false, preferInfinite: true }
  saveState(storage, state)
  const back = loadState(storage, KNOWN)
  assert.equal(back.materialId, 'poster')
  assert.deepEqual(back.values, state.values)
  assert.deepEqual(back.sizeIndex, { banner: 2, poster: 'custom' })
  assert.deepEqual(back.custom.poster, { w: '70', h: '100', unit: 'cm' })
  assert.equal(back.style, '国潮水墨')
  assert.equal(back.libraryOpen, false)
  assert.equal(back.preferInfinite, true)
  assert.equal(back.query, '')
  assert.equal(back.view, 'settings')
  assert.equal(hasDraft(back, 'banner'), true)
  assert.equal(hasDraft(back, 'certificate'), false)
})

test('存储里的坏数据不会让界面崩：未知物料、错误类型都丢掉，回到默认', () => {
  const storage = memory()
  assert.deepEqual(loadState(storage, KNOWN), DEFAULT_STATE)
  storage.setItem('yx-ms:state:v1', '{not json')
  assert.deepEqual(loadState(storage, KNOWN), DEFAULT_STATE)
  storage.setItem('yx-ms:state:v1', JSON.stringify({ materialId: 'removed-material', values: { banner: { title: 5, ok: 'x' }, ghost: { a: 'b' } }, sizeIndex: { banner: -1, poster: 'weird' }, custom: { poster: { w: 1, h: '2', unit: 'inch' } }, style: 42 }))
  const back = loadState(storage, KNOWN)
  assert.equal(back.materialId, 'banner', '物料已下线时回到默认物料')
  assert.deepEqual(back.values, { banner: { ok: 'x' } })
  assert.deepEqual(back.sizeIndex, {})
  assert.deepEqual(back.custom, {})
  assert.equal(back.style, '')
  assert.equal(loadState(undefined, KNOWN).materialId, 'banner', '没有本地存储也能用')
})

test('历史：记下生成时的填写内容，按提示词找回；只带回那一种物料，不动其他物料的草稿', () => {
  const storage = memory()
  const then: StudioState = { ...DEFAULT_STATE, materialId: 'banner', values: { banner: { title: '走进自然' }, poster: { title: '别的草稿' } }, sizeIndex: { banner: 1 }, style: '手绘' }
  rememberGeneration(storage, 'PROMPT-A', then, 1000)
  rememberGeneration(storage, 'PROMPT-A', { ...then, values: { banner: { title: '走进自然 2' } } }, 2000)
  assert.equal(JSON.parse(storage.raw.get('yx-ms:history:v1')!).length, 1, '同一段提示词只留一条')
  const record = findGeneration(storage, 'PROMPT-A', KNOWN)!
  assert.equal(record.materialId, 'banner')
  assert.deepEqual(record.values, { banner: { title: '走进自然 2' } }, '别的物料的草稿没有被记进去')
  assert.equal(findGeneration(storage, '不是物料面板生成的图', KNOWN), null)

  const now: StudioState = { ...DEFAULT_STATE, materialId: 'poster', values: { banner: { title: '现在的条幅草稿' }, poster: { title: '现在的海报草稿' } }, style: '科技感' }
  const applied = applyGeneration(now, record)
  assert.equal(applied.materialId, 'banner')
  assert.deepEqual(applied.values, { banner: { title: '走进自然 2' }, poster: { title: '现在的海报草稿' } })
  assert.equal(applied.sizeIndex.banner, 1)
  assert.equal(applied.style, '手绘')

  // 自定义创建（没有物料）不记录；最多保留 60 条
  rememberGeneration(storage, 'CUSTOM', { ...then, materialId: null }, 3000)
  assert.equal(findGeneration(storage, 'CUSTOM', KNOWN), null)
  for (let i = 0; i < 70; i += 1) rememberGeneration(storage, `P${i}`, then, 4000 + i)
  assert.equal(JSON.parse(storage.raw.get('yx-ms:history:v1')!).length, 60)
  assert.equal(findGeneration(storage, 'PROMPT-A', KNOWN), null, '最早的被挤掉')
})

test('智能构思和参考主视觉默认开着；用户关掉后记住，存储里没有这两项时也回到默认', () => {
  assert.equal(DEFAULT_STATE.smart, true)
  assert.equal(DEFAULT_STATE.useHero, true)
  const storage = memory()
  const back = loadState(storage, KNOWN)
  assert.equal(back.smart, true)
  assert.equal(back.useHero, true)
  saveState(storage, { ...DEFAULT_STATE, smart: false, useHero: false })
  const off = loadState(storage, KNOWN)
  assert.equal(off.smart, false)
  assert.equal(off.useHero, false)
  // 旧版本存下来的状态没有这两项：不能因此变成关闭。
  const { smart: _smart, useHero: _useHero, ...legacy } = DEFAULT_STATE
  storage.setItem('yx-ms:state:v1', JSON.stringify(legacy))
  assert.equal(loadState(storage, KNOWN).smart, true)
})

test('历史记着这张图是按第几版视觉规范做的；没规范的图记为 null', () => {
  const storage = memory()
  const state: StudioState = { ...DEFAULT_STATE, materialId: 'banner', values: { banner: { title: '走进自然' } } }
  rememberGeneration(storage, 'WITH-SPEC', state, 1000, 3)
  rememberGeneration(storage, 'NO-SPEC', state, 2000)
  assert.equal(findGeneration(storage, 'WITH-SPEC', KNOWN)!.specRevision, 3)
  assert.equal(findGeneration(storage, 'NO-SPEC', KNOWN)!.specRevision, null)
  // 坏数据（旧记录、被手改过）不会变成一个假的版本号。
  const raw = JSON.parse(storage.raw.get('yx-ms:history:v1')!)
  raw[0].specRevision = 'v3'
  storage.setItem('yx-ms:history:v1', JSON.stringify(raw))
  assert.equal(findGeneration(storage, 'NO-SPEC', KNOWN)!.specRevision, null)
})


test('项目草稿与历史严格隔离，不认领旧版全局记录；补充要求仅跟随自身物料', () => {
  const raw = memory()
  const a = projectStorage(raw, 'p_a')
  const b = projectStorage(raw, 'p_b')
  const banner = { ...DEFAULT_STATE, extras: { banner: '横幅不要照片', poster: '海报竖版' }, values: { banner: { title: '甲校' } } }
  saveState(raw, banner)
  rememberGeneration(raw, '旧版全局记录', banner, 1)
  assert.deepEqual(loadState(a, KNOWN), DEFAULT_STATE)
  assert.equal(findGeneration(a, '旧版全局记录', KNOWN), null)
  saveState(a, banner)
  rememberGeneration(a, '同名图', banner, 2)
  assert.deepEqual(loadState(a, KNOWN).extras, banner.extras)
  assert.deepEqual(loadState(b, KNOWN), DEFAULT_STATE)
  assert.equal(projectStorage(raw, null), undefined)
  assert.equal(findGeneration(b, '同名图', KNOWN), null)
  const record = findGeneration(a, '同名图', KNOWN)!
  assert.deepEqual(record.extras, { banner: '横幅不要照片' })
  assert.deepEqual(applyGeneration({ ...banner, extras: { poster: '新版海报', banner: '' } }, record).extras, { banner: '横幅不要照片', poster: '新版海报' })
  assert.equal(hasDraft({ ...DEFAULT_STATE, extras: { banner: '试试' } }, 'banner'), true)
})

test('A→B→C 切换：刷新前保存 A，清空旧项目上下文，丢弃迟到 B 回调及旧作用域写入', async () => {
  const { createWorkspaceStore } = await import('../src/client/studio/workspace.ts')
  const storage = memory()
  const host = Object.assign(new EventTarget(), { localStorage: storage })
  const original = globalThis.fetch
  const responses: Array<(value: Response) => void> = []
  globalThis.fetch = async () => new Promise<Response>(resolve => responses.push(resolve))
  Object.defineProperty(globalThis, 'window', { configurable: true, value: host })
  const change = () => host.dispatchEvent(new Event('study:workspace-changed'))
  const reply = async (n: number, id: string) => {
    responses[n]!(Response.json({ projectId: id, facts: { projectId: id, name: id } }))
    await new Promise(resolve => setImmediate(resolve))
  }
  const store = createWorkspaceStore(KNOWN)
  const unsubscribe = store.subscribe(() => {})
  try {
    await reply(0, 'A')
    const a = store.getSnapshot().scope!
    store.update({ values: { banner: { title: '甲校' } }, extras: { poster: '海报' } }, a)
    change()
    assert.ok(a.signal.aborted)
    assert.equal(store.getSnapshot().scope, null)
    assert.deepEqual(store.getSnapshot().state.values, {})
    change()
    await reply(2, 'C')
    await reply(1, 'B')
    store.update({ extras: { banner: '旧回调' } }, a)
    assert.equal(store.getSnapshot().scope!.projectId, 'C')
    assert.deepEqual(store.getSnapshot().state.extras, {})
    change()
    await reply(3, 'A')
    assert.equal(store.getSnapshot().state.values.banner?.title, '甲校')
    assert.equal(store.getSnapshot().state.extras.poster, '海报')
    assert.notEqual(store.getSnapshot().scope, a)
    change()
    responses[4]!(Response.json({ projectId: 'B', facts: { projectId: 'A' } }))
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(store.getSnapshot().scope, null)
    assert.ok(store.getSnapshot().failed)
  } finally {
    unsubscribe()
    globalThis.fetch = original
    Reflect.deleteProperty(globalThis, 'window')
  }
})

test('物料编号统一之前按旧编号存的草稿和历史：照样认得，换成现在的编号', () => {
  const known = new Set(['sign', 'tent-card', 'checkin', 'social', 'banner'])
  const revived = reviveForm({
    materialId: 'handheld', sizeIndex: { handheld: 1, tentcard: 'custom' }, custom: { tentcard: { w: '21', h: '10', unit: 'cm' } },
    values: { handheld: { title: '探索队' }, taskcard: { title: '观鸟任务' }, socialposter: { title: '春日研学' }, banner: { title: '湿地观鸟' } },
    extras: { handheld: '多留白' },
  }, known)
  assert.equal(revived.materialId, 'sign')
  assert.deepEqual(revived.sizeIndex, { sign: 1, 'tent-card': 'custom' })
  assert.deepEqual(revived.custom, { 'tent-card': { w: '21', h: '10', unit: 'cm' } })
  assert.deepEqual(Object.keys(revived.values!).sort(), ['banner', 'checkin', 'sign', 'social'])
  assert.deepEqual(revived.extras, { sign: '多留白' })
})
