import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { test, type TestContext } from 'node:test'
import { apply } from '../src/index.ts'

// Exercise the registered Host handler, with no network or model calls.
function setup(t: TestContext) {
  let handler: Function
  const calls: {path: string; method: string; headers: Headers; body: string}[] = []
  t.mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
    if (url.pathname === '/api/materials') return Response.json({ materials: [] })
    calls.push({ path: url.pathname + url.search, method: init.method!, headers: new Headers(init.headers), body: String(init.body ?? '') })
    if (url.pathname.endsWith('/rollback')) return Response.json({ error: 'revision_conflict' }, { status: 409 })
    return Response.json({ ok: true })
  })
  apply({
    on() {}, inject() {}, effect: (f: Function) => f(), tools: { register() {} },
    systemPrompt: { context() {} }, skills: { register() {} },
    webServer: { register(route: any) { handler = route.handler } },
  } as any, { studyApiBase: 'https://offline.invalid' })
  const send = async (path: string, body = '', client = 'pilot-v1') => {
    const headers = { 'x-yx-learning-client': client, ...(body && { 'content-type': 'application/json' }) }
    const req = Object.assign(Readable.from(body ? [Buffer.from(body)] : []), {
      method: body ? 'POST' : 'GET', url: '/study/api/' + path, headers,
    })
    let status = 0, result: any, responseHeaders: Record<string,string> = {}
    await handler(req, {
      writeHead(code: number, h: Record<string,string>) { status = code; responseHeaders = h },
      end(data: Buffer | string) { result = JSON.parse(String(data)) },
    })
    return { status, result, responseHeaders }
  }
  return { calls, send }
}

test('学到的内容：设置、候选和个人记录可读取，不缓存', async t => {
  const {calls, send} = setup(t)
  for (const suffix of ['settings','snapshot','candidates?cursor=ca_1','memory','ledger?limit=100','reviews']) {
    const {status, result, responseHeaders} = await send('learning/' + suffix)
    assert.equal(status, 200, result.message)
    const req = calls.at(-1)!
    assert.equal(req.path, '/api/learning/' + suffix)
    assert.equal(req.method, 'GET')
    assert.equal(req.headers.get('x-yx-learning-client'), 'pilot-v1')
    assert.equal(responseHeaders['cache-control'], 'private, no-store')
  }
})

test('采纳、拒绝、撤销保留原始正文和版本冲突，失败也不缓存', async t => {
  const {calls, send} = setup(t)
  for (const [path, body, expected] of [
    ['candidates/ca_1/decision','{ "decision": "accept", "version": 3 }',200],
    ['candidates/ca_2/decision','{ "decision": "reject", "reason": "duplicate" }',200],
    ['ledger/lg_1/rollback?scope=shared','{ "reason": "correction" }',409],
  ] as const) {
    const {status,result,responseHeaders} = await send('learning/' + path, body)
    assert.equal(status, expected, result.message)
    const req = calls.at(-1)!
    assert.equal(req.path,'/api/learning/' + path)
    assert.equal(req.method,'POST')
    assert.equal(req.body,body)
    assert.equal(responseHeaders['cache-control'],'private, no-store')
    if (expected === 409) assert.equal(result.error,'revision_conflict')
  }
})

test('学习客户端版本标识不扩散到其他业务，未匹配的操作仍返回 404', async t => {
  const {calls, send} = setup(t)
  assert.equal((await send('learnings/settings')).status,404)
  assert.equal(calls.length,0)
  await send('context/overview')
  await send('learning/settings','','other')
  assert.equal(calls.length,2)
  for (const req of calls) assert.equal(req.headers.has('x-yx-learning-client'),false)
})
