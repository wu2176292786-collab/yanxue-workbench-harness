import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync, spawn } from 'node:child_process'
import { mkdtempSync, realpathSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomBytes } from 'node:crypto'
import { signTenantToken } from '../../services/spawner/src/tenant-token.ts'
import { signBrowser } from '../../services/spawner/src/proxy/browser-proof.ts'

test('独立试点只读入本轮 28 个项目，核对租户、实例、签名与写入范围', { timeout: 60000 }, async t => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'exp09-isolated-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const data = join(root, 'fixtures')
  const tenant = 't_0123456789abcdef'
  const instance = 'inst_0123456789abcdef'
  const entry = fileURLToPath(new URL('../../study-mock/server/src/exp09-pilot.mjs', import.meta.url))
  const file = join(root, 'config.json')
  const secret = () => randomBytes(32).toString('hex')
  const config = { tenant, instance, tenantKey: secret(), proofKey: secret() }
  const args = [entry, data, file]
  const env = { PATH: process.env.PATH, HOME: root }
  const prepare = spawnSync(process.execPath, [fileURLToPath(new URL('./prepare-pilot.mjs', import.meta.url)),
    data, tenant, instance], { encoding: 'utf8', env: process.env })
  assert.equal(prepare.status, 0, prepare.stderr)
  config.digest = JSON.parse(prepare.stdout).manifestDigest
  const save = overrides => writeFileSync(file, JSON.stringify({ ...config, ...overrides }), { mode: 0o600 })
  for (const bad of [{ proofKey: config.tenantKey }, { digest: secret() }, { instance: 'inst_abcdef0123456789' }]) {
    save(bad)
    assert.equal(spawnSync(process.execPath, args, { env, timeout: 4000 }).status, 1)
  }
  save({})
  assert.equal(spawnSync(process.execPath, args, {
    env: { ...env, DATABASE_URL: 'postgres://invalid' }, timeout: 4000,
  }).status, 1)
  const child = spawn(process.execPath, args, { env, stdio: ['ignore', 'ignore', 'inherit', 'ipc'] })
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const stopped = once(child, 'exit')
      child.kill()
      await stopped
    }
  })
  const [base] = await Promise.race([once(child, 'message'), once(child, 'exit').then(() => { throw Error('试点启动失败') })])
  const issue = (instanceId = instance, tenantId = tenant, key = config.tenantKey) => signTenantToken({
    tenantId, instanceId, config: { tenantTokenSecret: key, tenantTokenTtlSeconds: 600,
      tenantTokenIssuer: 'yanxue-spawner', tenantTokenAudience: 'yanxue-study-backend' },
  }).token
  const get = (path, token = issue(), headers = {}, method = 'GET') =>
    fetch(base + path, { method, headers: { authorization: 'Bearer ' + token, ...headers } })
  const projects = '/api/projects'
  const materials = '/api/materials'
  assert.equal((await get(materials, issue('inst_aaaaaaaaaaaaaaaa'))).status, 401)
  const catalog = await get(materials)
  assert.equal(catalog.status, 200)
  assert.ok((await catalog.json()).materials.some(m => m.id && m.name))
  assert.equal((await get(materials, issue(), {}, 'POST')).status, 403)
  assert.equal((await get('/api/image-capabilities')).status, 403)
  for (const token of [issue('inst_aaaaaaaaaaaaaaaa'), issue(instance, 't_aaaaaaaaaaaaaaaa'), issue(instance, tenant, secret())])
    assert.equal((await get(projects, token)).status, 401)
  const list = await get(projects)
  assert.equal(list.status, 200)
  const { rows } = JSON.parse(readFileSync(join(data, 'manifest.json')))
  for (const { projectId } of rows) assert.equal((await get(projects + '/' + projectId)).status, 200)
  const planning = projects + '/' + rows[0].projectId + '/planning'
  const before = await (await get(planning)).json()
  const changed = await fetch(base + planning, {
    method: 'PATCH', headers: { authorization: 'Bearer ' + issue(), 'content-type': 'application/json', 'x-yx-actor': 'agent' },
    body: JSON.stringify({ expectedRevision: before.revision, requirements: { students: 99 } }),
  })
  assert.equal(changed.status, 409)
  assert.equal((await changed.json()).error, 'confirmed_field')
  const suggestion = await fetch(base + planning + '/suggestions', {
    method: 'POST', headers: { authorization: 'Bearer ' + issue(), 'content-type': 'application/json', 'x-yx-actor': 'agent' },
    body: JSON.stringify({ expectedRevision: before.revision, suggestions: [{
      kind: 'requirement', field: 'students', value: 99, sourceRef: '合成回归', excerpt: '建议人数99人',
    }] }),
  })
  assert.equal(suggestion.status, 200, await suggestion.text())
  const after = await (await get(planning)).json()
  assert.equal(after.requirements.students.value, 240)
  assert.equal(after.suggestions.length, 1)
  const path = '/api/workspace/draft-reminders'
  const proof = key => ({ 'x-yx-browser-proof': signBrowser(key, tenant, instance, 'GET', path, '', Buffer.alloc(0)) })
  assert.equal((await get(path, issue(), proof(secret()))).status, 403)
  const signed = proof(config.proofKey)
  assert.equal((await get(path, issue(), signed)).status, 200)
  assert.equal((await get(path, issue(), signed)).status, 403)
  for (const route of [projects, projects + '/' + rows[0].projectId + '/planning/stages/delivery/confirm',
    projects + '/' + rows[0].projectId + '/studio/sheet/dispatch', '/api/auth/send-code'])
    assert.equal((await get(route, issue(), {}, 'POST')).status, 403)
})
