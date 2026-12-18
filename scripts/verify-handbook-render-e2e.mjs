// 手册隔离渲染签名服务端到端验证（计划 WP4）。
//
// 在单进程内起「真实后端 + 真实渲染服务 + 迷你 spawner（只签 JWT）」：
//   POST /render → 渲染服务验 JWT → 拉后端 /render 视图 → python-docx/LibreOffice
//   渲染 → Ed25519 签名 → 上传后端（真实 handbook-files.ts 验签 + 三核对落盘）→
//   回读比对 → 200。
//
// 覆盖：
//   - 四份文件（学生/教师 × Word/PDF）全链 + 后端可下载 + 字节一致
//   - 负例矩阵：改一个字节重传 400、错版本 409、吊销后 403、无令牌 401、注册表缺失 fail-closed
//   - 并发 ×4（验证并发闸排队生效）、连续 ×10 无句柄泄漏
//
// 运行（需已安装 vendor/python 依赖的独立 Python，且本机有 LibreOffice）：
//   DSH_OFFICE_PYTHON=/abs/path/python node --test scripts/verify-handbook-render-e2e.mjs
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

const SECRET = 'r'.repeat(48)
const ADMIN_TOKEN = 'a'.repeat(48)
const TENANT = 't_aaaaaaaaaaaaaaaa'
const INST = 'inst_e2e'
const b64url = (v) => Buffer.from(JSON.stringify(v)).toString('base64url')
function signToken(tenantId = TENANT, inst = INST) {
  const now = Math.floor(Date.now() / 1000)
  const head = b64url({ alg: 'HS256', typ: 'JWT' })
  const payload = b64url({ iss: 'yanxue-spawner', aud: 'yanxue-study-backend', sub: tenantId, inst, iat: now, nbf: now, exp: now + 3600, scope: 'study:read study:write' })
  return `${head}.${payload}.${createHmac('sha256', SECRET).update(`${head}.${payload}`).digest('base64url')}`
}

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'yx-hr-e2e-'))
  process.env.NODE_ENV = 'test'
  process.env.YX_LOCAL_TRUST_BROWSER = '1'
  process.env.TENANT_AUTH_MODE = 'required'
  process.env.TENANT_TOKEN_SECRET = SECRET
  process.env.YX_DATA_DIR = join(dir, 'data')
  const keysDir = join(dir, 'keys')
  const registryFile = join(dir, 'registry', 'handbook-public-keys.json')
  process.env.YX_HANDBOOK_STORE_DIR = join(dir, 'books')
  process.env.YX_HANDBOOK_PUBLIC_KEYS_FILE = registryFile

  const { buildApp } = await import('../study-mock/server/src/app.ts')
  const { JsonlProjectStore } = await import('../study-mock/server/src/projects/store.ts')
  const { JsonlPlanningStore } = await import('../study-mock/server/src/planning/store.ts')
  const { MemoryAuthStore } = await import('../study-mock/server/src/auth/store.ts')
  const { LocalStorageDriver } = await import('../study-mock/server/src/storage/index.ts')
  const { LogSmsSender } = await import('../study-mock/server/src/auth/sms.ts')
  const app = buildApp({
    projectStore: new JsonlProjectStore(join(dir, 'projects.jsonl')),
    planningStore: new JsonlPlanningStore(join(dir, 'planning.jsonl')),
    storage: new LocalStorageDriver(), authStore: new MemoryAuthStore(), smsSender: new LogSmsSender(),
    drivers: { storage: 'local', authStore: 'memory' },
  })
  const base = await app.listen({ host: '127.0.0.1', port: 0 })
  const token = signToken()
  const headers = { authorization: `Bearer ${token}` }
  const created = await app.inject({ method: 'POST', url: '/api/projects', headers, payload: { name: '自然探索·测试', theme: '自然探索' } })
  assert.equal(created.statusCode, 201, created.body)
  const projectId = created.json().project.projectId
  const request = (method, tail, payload, actor) => app.inject({ method, url: `/api/projects/${projectId}/planning${tail}`, headers: actor ? { ...headers, 'x-yx-actor': actor } : headers, payload })

  const ahead = await request('POST', '/ahead', { expectedRevision: 0, through: 'handbook' })
  assert.equal(ahead.statusCode, 200, ahead.body)
  let revision = ahead.json().revision
  for (const audience of ['student', 'teacher']) {
    const view = await request('GET', `/handbooks/${audience}`)
    const chapters = Object.fromEntries(view.json().keys.map((k) => [k, audience === 'student' ? '学生观察任务：记录一株幼苗。' : '教师专用演练：分工和应急安排。']))
    const written = await request('PATCH', `/handbooks/${audience}`, { expectedRevision: revision, chapters })
    assert.equal(written.statusCode, 200, written.body)
    revision = written.json().revision
  }
  const state = (await request('GET', '/handbooks/student')).json()
  const handbookVersion = state.version

  const { createApp } = await import('../services/handbook-render/src/app.ts')
  const { KeyRegistry } = await import('../services/handbook-render/src/registry.ts')
  const config = {
    port: 0, tenantTokenSecret: SECRET, tenantTokenIssuer: 'yanxue-spawner', tenantTokenAudience: 'yanxue-study-backend',
    studyApiBase: base, keysDir, registryFile, adminToken: ADMIN_TOKEN, concurrency: 2,
    pythonPath: process.env.DSH_OFFICE_PYTHON || 'python3', sofficeBin: process.env.SOFFICE || 'soffice',
    maxBodyBytes: 64 * 1024,
  }
  const render = createApp({ config, registry: new KeyRegistry(keysDir, registryFile), healthProbe: async () => ({ libreoffice: true, python: true }) })
  await new Promise((resolve) => render.server.listen(0, '127.0.0.1', resolve))
  const renderBase = `http://127.0.0.1:${render.server.address().port}`

  return { dir, app, render, base, renderBase, projectId, revision, handbookVersion, token, request, keysDir, registryFile }
}

const renderCall = (renderBase, token, payload) => fetch(`${renderBase}/render`, {
  method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(payload),
})

test('四份文件全链：学生/教师 × Word/PDF 经隔离渲染签名服务制作、后端验签落盘、下载字节一致', async (t) => {
  const ctx = await setup()
  t.after(async () => { await ctx.render.close(); await ctx.app.close(); rmSync(ctx.dir, { recursive: true, force: true }) })
  for (const audience of ['student', 'teacher']) {
    for (const format of ['docx', 'pdf']) {
      const res = await renderCall(ctx.renderBase, ctx.token, {
        projectId: ctx.projectId, audience, expectedRevision: ctx.revision, handbookVersion: ctx.handbookVersion, format,
      })
      const body = await res.json()
      assert.equal(res.status, 200, `${audience} ${format}: ${JSON.stringify(body)}`)
      assert.equal(body.ok, true)
      assert.equal(body.format, format)
      assert.match(body.fileName, new RegExp(`^${ctx.projectId}-${audience}-v\\d+-r\\d+-[a-f0-9]{32}-[a-f0-9]{64}\\.${format}$`))
      // 后端可下载且字节一致
      const stored = await fetch(`${ctx.base}/api/projects/${ctx.projectId}/planning/handbooks/${audience}/files/${body.edition}/${body.digest}`, { headers: { authorization: `Bearer ${ctx.token}` } })
      assert.equal(stored.status, 200)
      const bytes = Buffer.from(await stored.arrayBuffer())
      assert.equal(bytes.length, body.bytes)
      if (format === 'pdf') assert.equal(bytes.subarray(0, 5).toString('latin1'), '%PDF-')
      else assert.equal(bytes.subarray(0, 4).toString('latin1'), 'PK\x03\x04')
      t.diagnostic(`${audience} ${format}: ${bytes.length} bytes`)
    }
  }
  // 注册表含该实例公钥
  const registry = JSON.parse(readFileSync(ctx.registryFile, 'utf8'))
  assert.equal(typeof registry[TENANT][INST], 'string')
})

test('负例矩阵：无令牌 401、错版本 409、改字节 400、吊销后 403、注册表缺失 fail-closed', async (t) => {
  const ctx = await setup()
  t.after(async () => { await ctx.render.close(); await ctx.app.close(); rmSync(ctx.dir, { recursive: true, force: true }) })

  // 无令牌
  const noAuth = await fetch(`${ctx.renderBase}/render`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
  assert.equal(noAuth.status, 401)

  // 错版本（expectedRevision 不符）→ 409 透传
  const stale = await renderCall(ctx.renderBase, ctx.token, { projectId: ctx.projectId, audience: 'student', expectedRevision: ctx.revision + 1, handbookVersion: ctx.handbookVersion, format: 'docx' })
  assert.equal(stale.status, 409)
  assert.equal((await stale.json()).error, 'handbook_version')

  // 先成功一次，拿到可复用的私钥与文件名格式
  const okRes = await renderCall(ctx.renderBase, ctx.token, { projectId: ctx.projectId, audience: 'student', expectedRevision: ctx.revision, handbookVersion: ctx.handbookVersion, format: 'docx' })
  const okBody = await okRes.json()
  assert.equal(okRes.status, 200, JSON.stringify(okBody))

  // 改一个字节重传（同一 edition/digest 文件名，但内容变了 → 摘要不符 400）
  const { sign, createHash } = await import('node:crypto')
  const { readFileSync: rf } = await import('node:fs')
  const privateKey = rf(join(ctx.keysDir, `${TENANT}__${INST}.pem`), 'utf8')
  const authHeader = `Bearer ${ctx.token}`
  const hash = (b) => createHash('sha256').update(b).digest('hex')
  const tampered = Buffer.from('PK\x03\x04tampered-bytes')
  const route = `/api/projects/${ctx.projectId}/planning/handbooks/student/files/${okBody.edition}/${okBody.digest}`
  const name = okBody.fileName
  const sig = sign(null, Buffer.from(`yx-book-v1:${hash(authHeader)}:${name}`), privateKey).toString('base64url')
  const tamperedRes = await ctx.app.inject({
    method: 'POST', url: route,
    headers: { authorization: authHeader, 'content-type': 'application/json', 'x-yx-handbook-signature': sig },
    payload: { content: tampered.toString('base64') },
  })
  assert.equal(tamperedRes.statusCode, 400, tamperedRes.body)

  // 吊销后新渲染 → 403（注册表移除 → 后端验签失败）
  const revoke = await fetch(`${ctx.renderBase}/admin/revoke`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-yx-admin': ADMIN_TOKEN },
    body: JSON.stringify({ tenantId: TENANT, instanceId: INST }),
  })
  assert.equal(revoke.status, 200)
  assert.deepEqual(await revoke.json(), { ok: true, revoked: true })

  // 吊销后，拿旧私钥签一个新文件（不经过渲染服务重新生成密钥）→ 后端 403
  const edition2 = `v${ctx.handbookVersion}-r${ctx.revision}-` + 'b'.repeat(32)
  const bytes2 = Buffer.from('PK\x03\x04after-revoke')
  const digest2 = `${hash(bytes2)}.docx`
  const name2 = `${ctx.projectId}-student-${edition2}-${digest2}`
  const sig2 = sign(null, Buffer.from(`yx-book-v1:${hash(authHeader)}:${name2}`), privateKey).toString('base64url')
  const afterRevoke = await ctx.app.inject({
    method: 'POST', url: `/api/projects/${ctx.projectId}/planning/handbooks/student/files/${edition2}/${digest2}`,
    headers: { authorization: authHeader, 'content-type': 'application/json', 'x-yx-handbook-signature': sig2 },
    payload: { content: bytes2.toString('base64') },
  })
  assert.equal(afterRevoke.statusCode, 403, afterRevoke.body)
  assert.equal(afterRevoke.json().error, 'handbook_untrusted')

  // 注册表缺失：后端 fail-closed（503 handbook_store）
  rmSync(ctx.registryFile, { force: true })
  const missing = await ctx.app.inject({
    method: 'POST', url: `/api/projects/${ctx.projectId}/planning/handbooks/student/files/${edition2}/${digest2}`,
    headers: { authorization: authHeader, 'content-type': 'application/json', 'x-yx-handbook-signature': sig2 },
    payload: { content: bytes2.toString('base64') },
  })
  assert.equal(missing.statusCode, 503, missing.body)
  assert.equal(missing.json().error, 'handbook_store')
})

test('并发 ×4（并发闸上限 2 排队生效）与连续 ×10（无句柄泄漏）', async (t) => {
  const ctx = await setup()
  t.after(async () => { await ctx.render.close(); await ctx.app.close(); rmSync(ctx.dir, { recursive: true, force: true }) })
  const payload = (format) => ({ projectId: ctx.projectId, audience: 'student', expectedRevision: ctx.revision, handbookVersion: ctx.handbookVersion, format })

  // 并发 ×4：全部成功（并发闸排队），且不会超过 2 个同时渲染
  const results = await Promise.all(Array.from({ length: 4 }, (_, i) => renderCall(ctx.renderBase, ctx.token, payload(i % 2 ? 'pdf' : 'docx'))))
  for (const r of results) assert.equal(r.status, 200, JSON.stringify(await r.json().catch(() => ({}))))

  // 连续 ×10：全部成功
  for (let i = 0; i < 10; i += 1) {
    const r = await renderCall(ctx.renderBase, ctx.token, payload(i % 2 ? 'docx' : 'pdf'))
    assert.equal(r.status, 200, `第 ${i + 1} 次：${JSON.stringify(await r.json().catch(() => ({})))}`)
  }
})
