/** 图像工作台点「生成」时向后端要提示词：发什么、失败时怎么说。用假的 fetch，不发真实请求。 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PASSTHROUGH_PREFIX } from '../src/passthrough.ts'
import { StudioPromptError, requestStudioPrompt, studioPromptBody } from '../src/client/studio/core-api.ts'
import { MATERIAL_BY_ID } from '../src/client/studio/materials.ts'

const banner = MATERIAL_BY_ID.get('banner')!
const base = { materialId: 'banner', picked: 0 as number | 'custom', size: banner.sizes[0]!, values: { title: '湿地观鸟' }, style: '', extra: '', projectId: null, model: '', ratios: [] as string[], scenePlan: null }

test('浏览器能经同源代理访问 /study/api/studio/*', () => {
  assert.ok(PASSTHROUGH_PREFIX.test('/study/api/studio/prompt'))
  assert.ok(PASSTHROUGH_PREFIX.test('/study/api/studio/materials'))
  assert.ok(!PASSTHROUGH_PREFIX.test('/study/api/studiox'))
})

test('请求体：只带填了的、这种物料自己的字段；不让后端再带入项目资料', () => {
  assert.deepEqual(studioPromptBody({ ...base, values: { title: '湿地观鸟', subtitle: '  ', slogan: '旧版本留下的' } }),
    { materialId: 'banner', sizeIndex: 0, values: { title: '湿地观鸟' }, fillFromProject: false })
})

test('请求体：预设尺寸发序号，自定义尺寸发宽高；项目、模型、比例表、风格、补充要求、画面方案有才带', () => {
  const plan = { mainVisual: '白鹭起飞', coreElements: ['白鹭'], primaryColor: '绿', secondaryColor: '蓝', titleDirection: '上部', mood: '明亮', styleSummary: '水彩' }
  assert.deepEqual(studioPromptBody({ ...base, picked: 'custom', size: { w: 720, h: 70, unit: 'cm' }, style: '国潮', extra: '多留白', projectId: 'p_1', model: 'minimax-H3', ratios: ['1:1', '3:1'], scenePlan: plan }), {
    materialId: 'banner', customSize: { w: 720, h: 70, unit: 'cm' }, values: { title: '湿地观鸟' },
    style: '国潮', extra: '多留白', projectId: 'p_1', model: 'minimax-H3', ratios: ['1:1', '3:1'], scenePlan: plan, fillFromProject: false,
  })
})

test('成功：拿到后端拼的提示词和出图比例', async () => {
  const seen: { url: string; init: RequestInit }[] = []
  const reply = await requestStudioPrompt(studioPromptBody(base), undefined, async (url, init) => {
    seen.push({ url: String(url), init: init! })
    return new Response(JSON.stringify({ prompt: '角色：……', aspectRatio: '7:1', exactRatio: true, visualSpecRevision: 3, notes: [] }), { status: 200 })
  })
  assert.equal(seen[0]!.url, '/study/api/studio/prompt')
  assert.equal(seen[0]!.init.method, 'POST')
  assert.deepEqual(JSON.parse(String(seen[0]!.init.body)), { materialId: 'banner', sizeIndex: 0, values: { title: '湿地观鸟' }, fillFromProject: false })
  assert.deepEqual([reply.prompt, reply.aspectRatio, reply.visualSpecRevision], ['角色：……', '7:1', 3])
})

test('失败：后端的原因原样给用户；断网、5xx、没有提示词都说人话；取消原样抛出', async () => {
  const fail = (impl: typeof fetch) => requestStudioPrompt(studioPromptBody(base), undefined, impl).then(() => assert.fail('应该失败'), (error: unknown) => error as Error)
  const rejected = await fail(async () => new Response(JSON.stringify({ error: 'field_too_long', message: '活动主标题最多 30 个字，现在是 31 个' }), { status: 400 }))
  assert.ok(rejected instanceof StudioPromptError)
  assert.equal(rejected.message, '活动主标题最多 30 个字，现在是 31 个')
  assert.equal((await fail(async () => { throw new TypeError('Failed to fetch') })).message, '连不上研学后端，请检查网络后再试')
  assert.equal((await fail(async () => new Response('<html>bad gateway</html>', { status: 502 }))).message, '研学后端暂时不可用，请稍后再试')
  assert.equal((await fail(async () => new Response(JSON.stringify({ prompt: '' }), { status: 200 }))).message, '研学后端没有返回提示词，请稍后再试')
  const aborted = await fail(async () => { throw Object.assign(new Error('aborted'), { name: 'AbortError' }) })
  assert.equal(aborted.name, 'AbortError')
})
