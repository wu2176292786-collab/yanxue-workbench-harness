/**
 * 图像工作台和研学后端之间的接口：请求怎么发、失败时给用户看什么话。
 *
 * 不触网：把 globalThis.fetch 换成只记录请求并按约定作答的桩。
 * 重点是失败路径——断网时浏览器抛的是英文 TypeError，不能原样显示在界面上。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { VisualApiError, fetchHeroBlob, getVisual, requestScenePlan, saveSpec, setHero, uploadImage, type VisualHero } from '../src/client/studio/visual.ts'

type Stub = (input: string, init?: RequestInit) => Promise<Response>
const realFetch = globalThis.fetch
function withFetch(stub: Stub, fn: () => Promise<void>) {
  const calls: { url: string; init?: RequestInit }[] = []
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => { calls.push({ url: String(input), init }); return await stub(String(input), init) }) as typeof fetch
  return fn().finally(() => { globalThis.fetch = realFetch }).then(() => calls)
}
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const rejects = async (fn: () => Promise<unknown>): Promise<VisualApiError> => {
  try { await fn() } catch (error) { assert.ok(error instanceof VisualApiError, `应该抛 VisualApiError，实际是 ${String(error)}`); return error }
  assert.fail('不应该成功')
}

const HERO: VisualHero = { assetId: 'a_1', url: '/api/files/uploads-assets/a_1.png', specRevision: 1, setAt: 1 }

test('请求发到 /study/api/projects/:id/visual 下，带同源凭据和 JSON 体', async () => {
  const calls = await withFetch(async () => json(200, { spec: null, hero: null }), async () => {
    await getVisual('p_1')
    await requestScenePlan('p_1', { brief: { materialId: 'banner', name: '研学条幅', ratio: '50 : 7', directive: '构图', craft: null, drawn: [], reserved: [] }, values: { title: '湿地' } })
    await setHero('p_1', 'a_1')
  })
  assert.deepEqual(calls.map(c => c.url), [
    '/study/api/projects/p_1/visual',
    '/study/api/projects/p_1/visual/scene-plan',
    '/study/api/projects/p_1/visual/hero',
  ])
  assert.equal(calls[1]!.init?.method, 'POST')
  assert.equal(JSON.parse(String(calls[1]!.init?.body)).values.title, '湿地')
  assert.equal(calls[2]!.init?.method, 'PUT')
  assert.deepEqual(JSON.parse(String(calls[2]!.init?.body)), { assetId: 'a_1' })
  for (const call of calls) assert.equal((call.init?.credentials ?? (call.init as RequestInit | undefined)?.credentials), 'same-origin')
})

test('后端说的原因原样带给用户；版本冲突带状态码', async () => {
  await withFetch(async () => json(409, { message: '视觉规范已经被改过，请刷新后重试', code: 'revision_conflict' }), async () => {
    const error = await rejects(() => saveSpec('p_1', 1, { primaryColor: '红', secondaryColor: '白', accentColor: '蓝', illustrationStyle: '扁平', coreElements: ['a', 'b', 'c'], titleStyle: '粗黑体', forbiddenElements: [] }))
    assert.equal(error.message, '视觉规范已经被改过，请刷新后重试')
    assert.equal(error.status, 409)
  })
})

test('断网时给用户看的是中文原因，不是浏览器的英文报错', async () => {
  const down = async () => { throw new TypeError('Failed to fetch') }
  await withFetch(down, async () => {
    for (const call of [() => getVisual('p_1'), () => requestScenePlan('p_1', { brief: { materialId: 'banner', name: '研学条幅', ratio: '50 : 7', directive: '构图', craft: null, drawn: [], reserved: [] }, values: {} }), () => fetchHeroBlob(HERO), () => uploadImage(new Blob(['x'], { type: 'image/png' }), 'a.png', 'p_1')]) {
      const error = await rejects(call)
      assert.equal(error.message, '连不上研学后端，请检查网络后再试')
      assert.doesNotMatch(error.message, /Failed to fetch/)
    }
  })
})

test('主动取消（AbortError）原样抛出，不当成断网', async () => {
  await withFetch(async () => { const error = new Error('aborted'); error.name = 'AbortError'; throw error }, async () => {
    await assert.rejects(() => getVisual('p_1', AbortSignal.abort()), (error: Error) => error.name === 'AbortError')
  })
})

test('网关返回的不是 JSON 的 5xx：说「后端暂时不可用」，不显示状态码', async () => {
  await withFetch(async () => new Response('<html>Bad Gateway</html>', { status: 502 }), async () => {
    const error = await rejects(() => getVisual('p_1'))
    assert.equal(error.message, '研学后端暂时不可用，请稍后再试')
    assert.equal(error.status, 502)
  })
  await withFetch(async () => new Response('Not Found', { status: 404 }), async () => {
    assert.equal((await rejects(() => getVisual('p_1'))).message, '请求失败（404）')
  })
})

test('项目主视觉：读到了就是图片本身；读不到说清楚原因', async () => {
  const png = new Blob([Buffer.from('89504e470d0a1a0a', 'hex')], { type: 'image/png' })
  const calls = await withFetch(async url => (url === '/study/files/api/files/uploads-assets/a_1.png' ? new Response(png, { status: 200 }) : new Response('missing', { status: 404 })), async () => {
    const blob = await fetchHeroBlob(HERO)
    assert.equal(blob.type, 'image/png')
    assert.equal(blob.size, 8)
    const error = await rejects(() => fetchHeroBlob({ ...HERO, url: '/api/files/uploads-assets/a_gone.png' }))
    assert.equal(error.message, '项目主视觉的素材读不到（可能已被删除或移到回收站）')
  })
  assert.deepEqual(calls.map(c => c.url), ['/study/files/api/files/uploads-assets/a_1.png', '/study/files/api/files/uploads-assets/a_gone.png'])
})

test('把图登记进素材中心：multipart 带文件、文件名、项目和标签', async () => {
  const calls = await withFetch(async () => json(201, { asset: { id: 'a_9', url: '/api/files/uploads-assets/a_9.png' } }), async () => {
    const asset = await uploadImage(new Blob(['png'], { type: 'image/png' }), '项目主视觉-1.png', 'p_1')
    assert.deepEqual(asset, { id: 'a_9', url: '/api/files/uploads-assets/a_9.png' })
  })
  const body = calls[0]!.init?.body as FormData
  assert.equal(calls[0]!.url, '/study/api/assets/upload')
  assert.equal(calls[0]!.init?.method, 'POST')
  assert.ok(body instanceof FormData)
  assert.equal((body.get('file') as File).name, '项目主视觉-1.png')
  assert.equal(body.get('filename'), '项目主视觉-1.png')
  assert.equal(body.get('projectId'), 'p_1')
  assert.deepEqual(JSON.parse(String(body.get('tags'))), ['项目主视觉'])
})
