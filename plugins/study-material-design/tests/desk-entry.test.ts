import assert from 'node:assert/strict'
import { test } from 'node:test'
import { deskEnabled } from '../src/client/desk/api.ts'

test('服务器明确开启才使用项目设计台，旧服务、断网和关闭均保留图像工作台', async t => {
  const responses = [Response.json({ enabled: true }), Response.json({ enabled: false }), new Response(null, { status: 404 })]
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, '/study/api/studio/desk')
    assert.equal(init.cache, 'no-store')
    const next = responses.shift()
    if (!next) throw new TypeError('offline')
    return next
  })
  assert.equal(await deskEnabled(), true)
  for (let i = 0; i < 3; i++) assert.equal(await deskEnabled(), false)
})

test('侧栏依据工作区进入当前项目，显式旧链接或撤权后不能替换为另一个项目', async t => {
  const { loadDesk } = await import('../src/client/desk/api.ts')
  const calls: string[] = []
  const project = { projectId: 'p_A', name: '甲' }
  const mock: Record<string, unknown> = {
    '/study/api/studio/desk/projects': { projects: [{ projectId: 'p_C', name: '丙' }, project] },
    '/study/api/workspace': { projectId: 'p_A' },
    '/study/api/projects/p_A/studio/desk': { projectId:'p_A', project, revision: 0, state: {} },
  }
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls.push(url)
    assert.equal(init.cache, 'no-store')
    return Response.json(mock[url])
  })
  assert.equal((await loadDesk()).doc?.project.name, '甲')
  await assert.rejects(loadDesk('p_B'), /无权/)
  assert.equal(calls.length, 4)
  mock['/study/api/studio/desk/projects'] = { projects: [] }
  assert.equal((await loadDesk()).doc, null)
})

test('切换只同步工作区，保存带入编辑开始时版本，冲突原样返回', async t => {
  const { focusDesk, saveDesk } = await import('../src/client/desk/api.ts')
  const calls: unknown[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls.push([url, init.method, JSON.parse(String(init.body))])
    return url.endsWith('workspace-focus') ? Response.json({ok:true}) :
      Response.json({ error: 'conflict', message: '已更新' }, {status:409})
  })
  await focusDesk('p_A')
  await assert.rejects(saveDesk('p_A', 2, 'change', {title:'春游'}), {status:409, message:'已更新'})
  assert.deepEqual(calls, [
    ['/study/api/workspace-focus','POST',{projectId:'p_A'}],
    ['/study/api/projects/p_A/studio/desk','POST',{revision:2,command:'change',payload:{title:'春游'}}],
  ])
})
