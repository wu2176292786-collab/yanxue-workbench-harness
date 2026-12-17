import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Readable } from 'node:stream'
import { zstdCompressSync } from 'node:zlib'
import { apply } from '../src/index.ts'

const a = 'p_aaaaaaaaaaaaaaaaaaaa', b = 'p_bbbbbbbbbbbbbbbbbbbb'
const detail = (id: string) => Response.json({ project: { projectId: id, name: id, status: 'active' }, materials: [] })
const error = (status: number) => Response.json({ error: 'backend', message: 'backend error' }, { status })

// Run real host handlers against a fake data backend. No sockets or model calls.
function setup(t: TestContext, current: string | null, backend: (key: string) => Response | Promise<Response>) {
  const home = mkdtempSync(join(tmpdir(), 'yx-workspace-'))
  const stateFile = join(home, 'workspace.json')
  writeFileSync(stateFile, JSON.stringify({ projectId: current, links: { [a]: ['session-a'], [b]: ['session-b'] } }))
  const state = () => JSON.parse(readFileSync(stateFile, 'utf8'))
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = home
  t.after(() => {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    rmSync(home, { recursive: true, force: true })
  })
  const calls: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
    const key = `${init.method} ${url.pathname}${url.search}`
    calls.push(key)
    if (key === 'GET /api/materials') return Response.json({ materials: [] })
    return backend(key)
  })
  let handler: Function
  const tools = new Map()
  const mount = () => apply({
    inject() {}, effect: (f: Function) => f(), tools: { register: (tool: any) => tools.set(tool.name, tool) },
    systemPrompt: { context() {} }, skills: { register() {} },
    webServer: { register: (route: any) => { handler = route.handler } },
  } as any, { studyApiBase: 'https://offline.invalid', stateFile })
  mount()
  const send = async (method: string, path: string, body?: object) => {
    const req = Object.assign(Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []), {
      method, url: `/study/api/${path}`, headers: body ? { 'content-type': 'application/json' } : {},
    })
    let status = 0, data: any
    await handler(req, { writeHead: (code: number) => { status = code }, end: (payload: Buffer | string) => { data = JSON.parse(String(payload)) } })
    return { status, data }
  }
  const focus = (projectId: string, sessionId?: string) => send('POST', 'workspace-focus', { projectId, sessionId })
  return { home, state, send, focus, calls, mount, tools }
}

test('工作区读取失败只有 404 会回退，最后一个项目已删除时清空选择', async t => {
  let code = 401
  const host = setup(t, a, key => key === 'GET /api/projects?limit=20' ? Response.json({ projects: [] }) : error(code))
  for (code of [401, 403, 500, 503]) {
    assert.equal((await host.send('GET', 'workspace')).status, code)
    assert.equal(host.state().projectId, a)
  }
  assert.deepEqual(host.calls, Array(4).fill(`GET /api/projects/${a}`))
  code = 404
  assert.deepEqual((await host.send('GET', 'workspace')).data, { projectId: null, facts: null, materials: [], materialNames: {}, total: 0 })
  assert.equal(host.state().projectId, null)
})

test('焦点校验失败不改选择或绑会话，慢请求不能覆盖后一次切换', async t => {
  const delayed = Promise.withResolvers<Response>(), started = Promise.withResolvers<void>()
  const host = setup(t, a, key => {
    if (key === `GET /api/projects/${a}`) { started.resolve(); return delayed.promise }
    if (key === `GET /api/projects/${b}`) return detail(b)
    return error(404)
  })
  const initial = host.state()
  assert.equal((await host.focus('not-valid')).status, 400)
  assert.equal((await host.focus('p_unknown', 'session-x')).status, 404)
  assert.deepEqual(host.state(), initial)
  const slow = host.focus(a, 'session-slow')
  await started.promise
  assert.equal((await host.focus(b, 'session-new')).status, 200)
  delayed.resolve(detail(a))
  assert.equal((await slow).status, 409)
  assert.deepEqual(host.state(), { projectId: b, links: { [a]: ['session-a'], [b]: ['session-new', 'session-b'] } })
})

test('旧工作区的回填晚于切换时，响应和磁盘都保留新选择', async t => {
  const delayed = Promise.withResolvers<Response>(), started = Promise.withResolvers<void>()
  const host = setup(t, null, key => {
    if (key === 'GET /api/projects?limit=20') return Response.json({ projects: [{ projectId: a, status: 'active' }] })
    if (key === `GET /api/projects/${a}`) { started.resolve(); return delayed.promise }
    return detail(b)
  })
  const slow = host.send('GET', 'workspace')
  await started.promise
  assert.equal((await host.focus(b)).status, 200)
  delayed.resolve(detail(a))
  assert.equal((await slow).data.projectId, b)
  assert.equal(host.state().projectId, b)
})

test('回退候选在列表和详情请求之间被删除时重新读取，最后一项消失后不保留失效指针', async t => {
  let listed = false
  const host = setup(t, a, key => {
    if (key !== 'GET /api/projects?limit=20') return error(404)
    const projects = listed ? [] : [{ projectId: b, status: 'active' }]
    listed = true
    return Response.json({ projects })
  })
  const result = await host.send('GET', 'workspace')
  assert.equal(result.status, 200)
  assert.equal(result.data.projectId, null)
  assert.equal(host.state().projectId, null)
})

test('删除当前项目后，旧请求和历史日志都不能恢复它，保留其余项目及对话', async t => {
  const delayed = Promise.withResolvers<Response>(), started = Promise.withResolvers<void>()
  const host = setup(t, a, key => {
    if (key === `GET /api/projects/${a}`) { started.resolve(); return delayed.promise }
    if (key === `DELETE /api/projects/${a}`) return Response.json({ ok: true, deleted: a })
    if (key === 'GET /api/projects?limit=20') return Response.json({ projects: [{ projectId: 'p_old', status: 'archived' }, { projectId: b, status: 'active' }] })
    return detail(b)
  })
  const dir = join(host.home, 'sessions', 'test', 'session-history')
  mkdirSync(dir, { recursive: true })
  const file = join(dir, 'session.v4.jsonl.zstd')
  const log = zstdCompressSync(Buffer.from(`${a} ${b}`))
  writeFileSync(file, log)
  assert.deepEqual((await host.send('GET', 'project-sessions')).data.links[a], ['session-a', 'session-history'])
  const old = host.focus(a, 'session-stale')
  await started.promise
  const deleted = await host.send('DELETE', `projects/${a}`)
  assert.deepEqual(deleted, { status: 200, data: { ok: true, deleted: a } })
  delayed.resolve(detail(a))
  assert.equal((await old).status, 404)
  assert.equal(host.state().projectId, null)
  assert.deepEqual(host.state().links, { [b]: ['session-b'] })
  host.mount()
  assert.deepEqual((await host.send('GET', 'project-sessions')).data.links, { [b]: ['session-b', 'session-history'] })
  assert.deepEqual(readFileSync(file), log)
  assert.deepEqual(host.calls, [`GET /api/projects/${a}`, `DELETE /api/projects/${a}`])
  assert.equal((await host.send('GET', 'workspace')).data.projectId, b)
  assert.equal(host.state().projectId, b)
})

test('删除失败或只删除物料不影响选择和关联，删除非当前项目也不切换', async t => {
  const host = setup(t, a, key => key === `DELETE /api/projects/${a}` ? error(403) : Response.json({ ok: true, deleted: b }))
  const initial = host.state()
  assert.equal((await host.send('DELETE', `projects/${a}`)).status, 403)
  assert.equal((await host.send('DELETE', `projects/${a}/materials/pm_1`)).status, 200)
  assert.deepEqual(host.state(), initial)
  assert.equal((await host.send('DELETE', `projects/${b}`)).status, 200)
  assert.equal(host.state().projectId, a)
  assert.deepEqual(host.state().links, { [a]: ['session-a'] })
})

test('Agent 新建项目会选中并关联会话，查阅其他项目不产生归属（feature-test 问题 3）', async t => {
  // 读取不产生归属：Agent 常为参考读旧项目，若读取即关联，对话会被判给被参考的
  // 项目；归属只在创建、写物料、用户从项目进入对话时建立。这里验证读 a 之后
  // session-agent 只挂在新建项目 b 上，a 的关联保持原样。
  const host = setup(t, a, key => key === 'POST /api/projects' ? detail(b) : detail(a))
  const exec = { agent: { session: { id: 'session-agent' } } }
  await host.tools.get('study_create_project').execute({ name: '示例' }, exec)
  await host.tools.get('study_get_project').execute({ projectId: a }, exec)
  assert.deepEqual(host.state(), { projectId: b, links: { [a]: ['session-a'], [b]: ['session-agent', 'session-b'] } })
})


test('助手保存图片只入库，按唯一清单行关联，不提供代验收工具', async t => {
  const host = setup(t, a, key => {
    if (key === `GET /api/projects/${a}`) return Response.json({ project: { projectId: a }, materials: [
      { id: 'pm_1', materialId: 'poster', status: 'pending' },
      { id: 'pm_2', materialId: 'poster', status: 'pending' },
    ] })
    if (key === 'POST /api/assets/upload') return Response.json({ asset: { id: 'a_123', filename: '海报.png', width: 1, height: 1 } })
    return error(500)
  })
  assert.ok(!host.tools.has('study_complete_material'))
  const tool = host.tools.get('study_register_asset')
  const filePath = join(host.home, 'poster.png')
  writeFileSync(filePath, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jWZkAAAAASUVORK5CYII=', 'base64'))
  const args = { projectId: a, filePath, materialId: 'poster' }
  await assert.rejects(tool.execute(args, {}), /指定唯一/)
  assert.deepEqual(host.calls, [`GET /api/projects/${a}`])
  const result = await tool.execute({ ...args, materialRowId: 'pm_2' }, {})
  assert.equal(result.materialRowId, 'pm_2')
  assert.equal(result.asset.id, 'a_123')
  assert.match(tool.output.render(args, result)[0].text, /尚未验收/)
  assert.deepEqual(host.calls.slice(1), [`GET /api/projects/${a}`, 'POST /api/assets/upload'])
  await tool.execute({ filePath }, {})
  assert.deepEqual(host.calls.slice(3), ['POST /api/assets/upload'])
})
