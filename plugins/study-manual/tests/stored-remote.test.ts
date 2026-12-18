import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { offlineLocalMode, remoteRenderBase, storedSourceRemote } from '../src/stored-source.ts'
import { storedOffice } from '../src/stored-office.ts'
import { OfficeRuntime } from '../src/office-runtime.ts'

const args = { projectId: 'p_fixture', audience: 'student' as const, expectedRevision: 3, handbookVersion: 2, format: 'docx' as const }

function withEnv(extra: Record<string, string | undefined>, fn: () => Promise<void>) {
  return async () => {
    const prev = process.env
    process.env = { ...prev, ...extra }
    for (const [k, v] of Object.entries(extra)) if (v === undefined) delete process.env[k]
    try { await fn() } finally { process.env = prev }
  }
}

test('远程路径：POST $YX_HANDBOOK_RENDER_BASE/render（转发租户凭据）→ 返回与本地 publish 同形的结果', withEnv({
  YX_HANDBOOK_RENDER_BASE: 'http://handbook-render:8081/', YX_TENANT_TOKEN: 'a.b.c',
}, async () => {
  assert.equal(remoteRenderBase(), 'http://handbook-render:8081')
  let captured: { url: string; init: RequestInit } | undefined
  const fetchImpl: typeof fetch = async (url, init) => {
    captured = { url: String(url), init: init ?? {} }
    return Response.json({
      ok: true, fileName: 'p_fixture-student-v2-r3-aaaa-123.docx', edition: 'v2-r3-' + 'a'.repeat(32),
      digest: 'b'.repeat(64) + '.docx', title: '自然探索 · 学生研学手册', inputRevision: 3, handbookVersion: 2, format: 'docx', bytes: 2048,
    })
  }
  const result = await storedSourceRemote(args, { fetchImpl })
  assert.equal(captured!.url, 'http://handbook-render:8081/render')
  assert.equal(captured!.init.method, 'POST')
  const headers = new Headers(captured!.init.headers)
  assert.equal(headers.get('authorization'), 'Bearer a.b.c')
  assert.equal(headers.get('x-yx-actor'), 'agent')
  assert.equal(headers.get('content-type'), 'application/json')
  assert.deepEqual(JSON.parse(String(captured!.init.body)), {
    projectId: 'p_fixture', audience: 'student', expectedRevision: 3, handbookVersion: 2, format: 'docx',
  })
  assert.equal(result.projectId, 'p_fixture')
  assert.equal(result.type, 'student_handbook')
  assert.equal(result.inputRevision, 3)
  assert.equal(result.handbookVersion, 2)
  assert.equal(result.format, 'docx')
  assert.equal(result.title, '自然探索 · 学生研学手册')
  assert.equal(result.url, '/study/api/projects/p_fixture/planning/handbooks/student/files/v2-r3-' + 'a'.repeat(32) + '/' + 'b'.repeat(64) + '.docx')
}))

test('远程路径：409/403 原文转述；网络失败报「手册制作服务暂时不可用」', withEnv({
  YX_HANDBOOK_RENDER_BASE: 'http://handbook-render:8081', YX_TENANT_TOKEN: 'a.b.c',
}, async () => {
  const err = (status: number, body: unknown) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch
  await assert.rejects(() => storedSourceRemote(args, { fetchImpl: err(409, { error: 'handbook_version', message: '手册内容已更新，请重新制作' }) }), /手册内容已更新，请重新制作/)
  await assert.rejects(() => storedSourceRemote(args, { fetchImpl: err(403, { error: 'handbook_untrusted', message: '文件来源未经核验，请从工作台重新制作' }) }), /文件来源未经核验/)
  await assert.rejects(() => storedSourceRemote(args, { fetchImpl: err(500, { error: 'render_failed', message: '' }) }), /手册制作服务暂时不可用，请稍后重试/)
  await assert.rejects(() => storedSourceRemote(args, { fetchImpl: (async () => { throw new TypeError('fetch failed') }) as typeof fetch }), /手册制作服务暂时不可用，请稍后重试/)
  await assert.rejects(() => storedSourceRemote(args, { fetchImpl: err(200, { ok: false }) }), /无法识别的结果/)
}))

test('storedOffice：远程模式直接走服务，不碰本地 runtime/私钥', withEnv({
  YX_HANDBOOK_RENDER_BASE: 'http://handbook-render:8081', YX_TENANT_TOKEN: 'a.b.c', DSH_OFFICE_PYTHON: undefined,
}, async () => {
  const fetchImpl: typeof fetch = async () => Response.json({
    ok: true, fileName: 'n', edition: 'v2-r3-' + 'a'.repeat(32), digest: 'b'.repeat(64) + '.docx',
    title: 'T', inputRevision: 3, handbookVersion: 2, format: 'docx', bytes: 10,
  })
  const runtime = new OfficeRuntime({ pythonPath: '/nonexistent/python' })
  const result = await storedOffice({ ...args }, runtime, { fetchImpl })
  assert.equal(result.format, 'docx')
  assert.equal(result.inputRevision, 3)
}))

test('storedOffice：离线（DSH_OFFICE_PYTHON 且无渲染地址）走本地路径；都没有则报「尚未开通」', withEnv({
  YX_HANDBOOK_RENDER_BASE: undefined, DSH_OFFICE_PYTHON: undefined, YX_HANDBOOK_PRIVATE_KEY_FILE: undefined, YX_TENANT_TOKEN: 'a.b.c',
}, async () => {
  assert.equal(remoteRenderBase(), undefined)
  assert.equal(offlineLocalMode(), false)
  const runtime = new OfficeRuntime({ pythonPath: '/nonexistent/python' })
  await assert.rejects(() => storedOffice({ ...args }, runtime, {}), /尚未开通手册文件核验/)
}))

test('storedOffice：只有 DSH_OFFICE_PYTHON 显式设置时才算离线本地模式', withEnv({
  YX_HANDBOOK_RENDER_BASE: undefined, DSH_OFFICE_PYTHON: '/opt/office/python', YX_HANDBOOK_PRIVATE_KEY_FILE: undefined, YX_TENANT_TOKEN: 'a.b.c',
}, async () => {
  assert.equal(offlineLocalMode(), true)
  const runtime = new OfficeRuntime({ pythonPath: '/nonexistent/python' })
  // 本地路径会先校验私钥（缺失 → 尚未开通）
  await assert.rejects(() => storedOffice({ ...args }, runtime, {}), /尚未开通手册文件核验/)
}))

test('远程模式优先：即使同时设置了 DSH_OFFICE_PYTHON 也走服务', withEnv({
  YX_HANDBOOK_RENDER_BASE: 'http://handbook-render:8081', DSH_OFFICE_PYTHON: '/opt/office/python', YX_TENANT_TOKEN: 'a.b.c',
}, async () => {
  assert.equal(offlineLocalMode(), false)
  let called = false
  const fetchImpl: typeof fetch = async () => { called = true; return Response.json({
    ok: true, fileName: 'n', edition: 'v2-r3-' + 'a'.repeat(32), digest: 'b'.repeat(64) + '.docx',
    title: 'T', inputRevision: 3, handbookVersion: 2, format: 'docx', bytes: 10,
  }) }
  const runtime = new OfficeRuntime({ pythonPath: '/nonexistent/python' })
  const result = await storedOffice({ ...args }, runtime, { fetchImpl })
  assert.equal(called, true)
  assert.equal(result.format, 'docx')
}))
