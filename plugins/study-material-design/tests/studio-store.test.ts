/** 物料工作台的本地状态：各物料各自记住、刷新不丢、历史能载回当时的填写内容。 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEFAULT_STATE, applyGeneration, findGeneration, hasDraft, loadState, rememberGeneration, saveState, type StudioState } from '../src/client/studio/store.ts'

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
