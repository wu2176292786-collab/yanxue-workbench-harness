import assert from 'node:assert/strict'
import { test } from 'node:test'
import { apply } from '../src/host/index.ts'
import { planningApi } from '../src/client/api.ts'

function fixture() {
  const tools = new Map<string, any>()
  const requests: any[] = []
  apply({
    tools: { register: (t: any) => tools.set(t.name, t) },
    skills: { register: () => () => {} }, effect: (fn: () => void) => fn(), on() {},
  } as any, { studyApiBase: 'http://backend.test', fetchImpl: async (url, init) => {
    const path = new URL(String(url)).pathname
    requests.push({ path, method: init?.method, actor: new Headers(init?.headers).get('x-yx-actor'), body: JSON.parse(String(init?.body ?? 'null')) })
    if (path.endsWith('/artifacts')) return Response.json({ message: '手册正文已变更' }, { status: 409 })
    return Response.json({ audience: path.split('/').at(-1), revision: 8, version: 3, ready: false, keys: ['schedule'], chapters: {} })
  } })
  return { requests, run: (name: string, args: any) => tools.get('study_planning_' + name).execute({ projectId: 'p_abc', ...args }, {}) }
}

test('分别读取两版；助手只能提交指定章节，不透传本人核对或身份', async () => {
  const { run, requests } = fixture()
  for (const audience of ['student','teacher']) {
    const x = await run('get_handbook', { audience })
    assert.equal(JSON.parse(x.text).version, 3)
    assert.equal(requests.at(-1).path, '/api/projects/p_abc/planning/handbooks/' + audience)
    assert.equal(requests.at(-1).method, 'GET')
    const args = { audience, chapter: 'schedule', content: '参观', expectedRevision: 8, keep: ['schedule'], actor: 'user' }
    await run('write_handbook', args); await run('write_handbook', args)
    const r = requests.at(-1)
    assert.equal(r.method, 'PATCH'); assert.equal(r.actor, 'agent')
    assert.deepEqual(r.body, { expectedRevision: 8, chapters: { schedule: '参观' }, idempotencyKey: requests.at(-2).body.idempotencyKey })
  }
  assert.notEqual(requests.at(-1).body.idempotencyKey, requests[1].body.idempotencyKey)
  await assert.rejects(run('get_handbook', { audience: '../student' }), /请选择|audience/)
  await assert.rejects(run('write_handbook', { audience: 'student', chapter: 'schedule', expectedRevision: 8, content: '  ' }), /正文/)
  assert.equal(requests.length, 6)
})

test('登记文件不可缺真实地址或双版本，不吞掉登记失败', async () => {
  const { run, requests } = fixture()
  const args = { type: 'teacher_handbook', title: '教师', expectedRevision: 9, inputRevision: 8, url: '/study-deck/files/t.pptx' }
  await assert.rejects(run('record_artifact', { ...args, url: '' }), /下载地址/)
  await assert.rejects(run('record_artifact', args), /版本/)
  assert.equal(requests.length, 0)
  await assert.rejects(run('record_artifact', { ...args, handbookVersion: 3 }), /正文已变更/)
  assert.equal(requests[0].body.handbookVersion, 3)
  assert.equal(requests[0].body.inputRevision, 8)
  assert.equal(requests[0].body.expectedRevision, 9)
})

test('手册界面使用同源项目接口，只有用户提交保留原文，冲突不自动重试', async t => {
  const mock = t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, '/study/api/projects/p_abc/planning/handbooks/teacher')
    assert.equal(init.credentials, 'same-origin')
    assert.equal(new Headers(init.headers).has('x-yx-actor'), false)
    if (init.method === 'GET') return Response.json({ version: 3 })
    assert.deepEqual(JSON.parse(String(init.body)), { expectedRevision: 8, chapters: {}, keep: ['schedule'] })
    return Response.json({ error: 'revision_conflict', message: '版本冲突' }, { status: 409 })
  })
  assert.equal((await planningApi.handbook('p_abc','teacher')).version, 3)
  await assert.rejects(planningApi.saveHandbook('p_abc','teacher',{ expectedRevision: 8, chapters: {}, keep: ['schedule'] }), /版本冲突/)
  assert.equal(mock.mock.callCount(), 2)
})
