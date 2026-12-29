#!/usr/bin/env node
/**
 * M5 端到端回归（TASK-5.1 + TASK-5.2，不产生任何费用）：
 *
 *   1. mock 签发 JWT（HS256，claims 与 Spawner 一致）
 *   2. 插件侧的凭据读取 / 请求头构造（tenant-headers.ts）
 *   3. 插件 StudyApi 真实发请求 → backend/study required 模式校验
 *   4. 通过 / 拒绝双路径：本租户 200、跨租户 404、坏签名/无凭据 401
 *
 * 用法：node backend/study/scripts/m5-tenant-e2e.mjs
 * 需要 backend/study 已安装依赖（npm ci）。不会连接 3180/8896 运行实例。
 */
import { spawn } from 'node:child_process'
import { createHmac } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const serverDir = join(here, '..')
const pluginSrc = join(here, '..', '..', '..', 'plugins', 'study-material-design', 'src')

const { StudyApi } = await import(pathToFileURL(join(pluginSrc, 'study-api.ts')).href)
const { buildBackendHeaders, resolveTenantToken } = await import(
  pathToFileURL(join(pluginSrc, 'tenant-headers.ts')).href
)

const SECRET = 'm5-e2e-tenant-secret-0123456789abcdef'
const TENANT_A = 't_aaaaaaaaaaaaaaaa'
const TENANT_B = 't_bbbbbbbbbbbbbbbb'

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

function b64url(value) {
  return Buffer.from(JSON.stringify(value)).toString('base64')
}

function signToken(tenantId, { secret = SECRET, expDelta = 3600, scope = 'study:read study:write' } = {}) {
  const now = Math.floor(Date.now() / 1000)
  const head = b64url({ alg: 'HS256', typ: 'JWT' })
  const payload = b64url({
    iss: 'yanxue-spawner',
    aud: 'yanxue-study-backend',
    sub: tenantId,
    iat: now,
    nbf: now,
    exp: now + expDelta,
    jti: `tk_e2e_${tenantId}`,
    inst: 'inst_e2e',
    scope,
  })
  const sig = createHmac('sha256', secret).update(`${head}.${payload}`).digest('base64url')
  return `${head}.${payload}.${sig}`
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = createServer()
    srv.once('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port
      srv.close(() => resolve(port))
    })
  })
}

async function waitForHealth(baseUrl, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs
  let lastError = 'not started'
  while (Date.now() < deadline) {
    try {
      const resp = await fetch(`${baseUrl}/api/health`)
      if (resp.ok) return await resp.json()
      lastError = `HTTP ${resp.status}`
    } catch (error) {
      lastError = error.message
    }
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  throw new Error(`backend/study 没有在 ${timeoutMs}ms 内就绪：${lastError}`)
}

async function expectStudyError(promise, status, code, label) {
  try {
    await promise
  } catch (error) {
    assert(error?.status === status, `${label}: 期望 ${status}，实际 ${error?.status} (${error?.message})`)
    assert(error?.code === code, `${label}: 期望 ${code}，实际 ${error?.code}`)
    return
  }
  throw new Error(`${label}: 期望失败 ${status}/${code}，但请求成功了`)
}

const dataDir = mkdtempSync(join(tmpdir(), 'yx-m5-e2e-'))
const port = await freePort()
const baseUrl = `http://127.0.0.1:${port}`
const child = spawn(process.execPath, ['src/index.ts'], {
  cwd: serverDir,
  env: {
    ...process.env,
    PORT: String(port),
    HOST: '127.0.0.1',
    YX_DATA_DIR: dataDir,
    TENANT_AUTH_MODE: 'required',
    TENANT_TOKEN_SECRET: SECRET,
    // issuer / audience 用代码默认值（yanxue-spawner / yanxue-study-backend），
    // 与 signToken 的 claims 一致。
    AUTH_REQUIRED: 'false',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
})
let serverLog = ''
child.stdout.on('data', (chunk) => { serverLog += chunk })
child.stderr.on('data', (chunk) => { serverLog += chunk })

let failed = false
try {
  const health = await waitForHealth(baseUrl)
  assert(health.tenantAuth?.mode === 'required', 'health 应报告 tenantAuth.mode=required')
  assert(!JSON.stringify(health).includes(SECRET), 'health 不得泄露密钥')

  // ---- 1) 插件凭据读取 --------------------------------------------------
  const tokenA = signToken(TENANT_A)
  const tokenB = signToken(TENANT_B)
  assert(resolveTenantToken({ YX_TENANT_TOKEN: tokenA }) === tokenA, 'YX_TENANT_TOKEN 应被读取')
  const tokenFile = join(dataDir, 'tenant-token')
  writeFileSync(tokenFile, `${tokenA}\n`)
  assert(resolveTenantToken({ YX_TENANT_TOKEN_FILE: tokenFile }) === tokenA, 'YX_TENANT_TOKEN_FILE 应被读取')
  assert(resolveTenantToken({}) === null, '单机版（无租户 env）应返回 null')
  let threw = false
  try { resolveTenantToken({ YX_TENANT_ID: TENANT_A }) } catch { threw = true }
  assert(threw, '租户实例缺少凭据时插件应启动失败')

  // ---- 2) 请求头构造：租户模式删除浏览器凭据 -----------------------------
  const tenantHeaders = buildBackendHeaders(
    { authorization: 'Bearer forged-by-browser', cookie: 'study_token=legacy' },
    tokenA,
  )
  assert(tenantHeaders.authorization === `Bearer ${tokenA}`, '租户模式必须覆盖浏览器 authorization')
  assert(tenantHeaders.cookie === undefined, '租户模式不得混用 legacy cookie')
  const legacyHeaders = buildBackendHeaders({ authorization: 'Bearer legacy', cookie: 'a=b' }, null)
  assert(legacyHeaders.authorization === 'Bearer legacy', '单机版保持旧行为')
  assert(legacyHeaders.cookie === 'a=b', '单机版保持旧行为')

  // ---- 3) 插件 StudyApi → 后端：通过路径 ---------------------------------
  const apiA = new StudyApi({ baseUrl, tenantToken: tokenA })
  const created = await apiA.createProject({ name: '湿地观鸟研学营' })
  assert(created.projectId, '插件应能创建项目')
  const detail = await apiA.project(created.projectId)
  assert(detail.project.name === '湿地观鸟研学营', '插件应能读取自己的项目')
  const listA = await apiA.listProjects()
  assert(listA.total === 1, 'A 的列表应只有 1 个项目')

  // ---- 4) 拒绝路径：跨租户 404 -------------------------------------------
  const apiB = new StudyApi({ baseUrl, tenantToken: tokenB })
  await expectStudyError(apiB.project(created.projectId), 404, 'project_not_found', '跨租户读取项目')
  await expectStudyError(apiB.addMaterials(created.projectId, [{ materialId: 'poster', quantity: 1 }]), 404, 'project_not_found', '跨租户写项目')
  const listB = await apiB.listProjects()
  assert(listB.total === 0, 'B 的列表不得出现 A 的项目')

  // ---- 5) 拒绝路径：坏凭据 / 无凭据 ---------------------------------------
  const apiBad = new StudyApi({ baseUrl, tenantToken: signToken(TENANT_A, { secret: 'not-the-real-secret-not-the-real-secret' }) })
  await expectStudyError(apiBad.listProjects(), 401, 'tenant_credential_invalid', '坏签名')
  const apiExpired = new StudyApi({ baseUrl, tenantToken: signToken(TENANT_A, { expDelta: -3600 }) })
  await expectStudyError(apiExpired.listProjects(), 401, 'tenant_credential_expired', '过期凭据')
  const apiNoToken = new StudyApi({ baseUrl })
  await expectStudyError(apiNoToken.listProjects(), 401, 'tenant_auth_required', '无凭据')

  console.log('M5 E2E PASS')
  console.log('  · mock JWT 签发 → 插件 StudyApi 携带 → backend/study required 模式校验')
  console.log('  · 通过：A 创建/读取/列表 200；拒绝：跨租户 404、坏签名/过期/无凭据 401')
  console.log('  · 插件请求头：租户模式覆盖浏览器 authorization 且不转发 legacy cookie')
} catch (error) {
  failed = true
  console.error('M5 E2E FAIL:', error.message)
  if (serverLog.trim()) console.error('--- server log ---\n' + serverLog)
} finally {
  child.kill('SIGTERM')
  rmSync(dataDir, { recursive: true, force: true })
}

process.exit(failed ? 1 : 0)
