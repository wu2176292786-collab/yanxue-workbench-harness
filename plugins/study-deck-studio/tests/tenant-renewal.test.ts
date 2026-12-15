import assert from 'node:assert/strict'
import { mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import type { IncomingMessage } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import test, { type TestContext } from 'node:test'
import { verifiedDeckWrite } from '../src/browser.ts'
import { fetchHandbookRender, fetchPlanningSnapshot } from '../src/planning-client.ts'

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'yx-deck-renew-'))
  const file = join(dir, 'tenant')
  const env = process.env
  process.env = { ...env, YX_TENANT_TOKEN_FILE: file }
  delete process.env.YX_TENANT_TOKEN
  t.after(() => { process.env = env; rmSync(dir, { recursive: true, force: true }) })
  const calls: (string | null)[] = []
  const fetchImpl: typeof fetch = async (_url, opts) => {
    calls.push(new Headers(opts?.headers).get('authorization'))
    return Response.json({ verified: true })
  }
  function rotate(value: string) {
    writeFileSync(file + '.new', value + '\n', { mode: 0o400 })
    renameSync(file + '.new', file)
  }
  return { file, calls, fetchImpl, rotate }
}

test('策划与手册客户端优先读新文件，文件丢失或清空后禁止回退', async t => {
  const { file, calls, fetchImpl, rotate } = fixture(t)
  process.env.YX_TENANT_TOKEN = 'local-inline'
  rotate('fixture.first.signature')
  await fetchPlanningSnapshot('p_fixture', { fetchImpl })
  rotate('fixture.next.signature')
  await fetchHandbookRender('p_fixture', 'student', { fetchImpl })
  assert.deepEqual(calls, ['Bearer fixture.first.signature','Bearer fixture.next.signature'])
  rmSync(file)
  await assert.rejects(fetchPlanningSnapshot('p_fixture', { fetchImpl }), { code: 'planning_auth' })
  rotate(' ')
  await assert.rejects(fetchHandbookRender('p_fixture', 'teacher', { fetchImpl }), { code: 'planning_auth' })
  assert.equal(calls.length, 2)
  delete process.env.YX_TENANT_TOKEN_FILE
  await fetchPlanningSnapshot('p_fixture', { fetchImpl })
  assert.equal(calls.at(-1), 'Bearer local-inline')
})

test('PPT 写请求读取正文期间续期，验证浏览器证明时用新凭据', async t => {
  const { calls, fetchImpl, rotate } = fixture(t)
  t.mock.method(globalThis, 'fetch', fetchImpl)
  rotate('fixture.first.signature')
  const body = Readable.from((async function* () { yield Buffer.from('{'); rotate('fixture.next.signature'); yield Buffer.from('}') })())
  const req = Object.assign(body, { headers: { 'x-yx-browser-proof': 'fixture' }, method: 'POST', url: '/study-deck/api/test' }) as unknown as IncomingMessage
  assert.ok(await verifiedDeckWrite(req))
  assert.deepEqual(calls, ['Bearer fixture.next.signature'])
})
