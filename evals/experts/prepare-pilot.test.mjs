import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

test('仅在全新隔离目录构造 28 个项目，重启核验后输出私有清单，拒绝覆盖', async t => {
  const root = mkdtempSync(join(tmpdir(), 'exp09-prepare-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const dir = join(root, 'pilot')
  const prepare = () => spawnSync(process.execPath, [
    fileURLToPath(new URL('./prepare-pilot.mjs', import.meta.url)),
    dir, 't_aaaaaaaaaaaaaaaa', 'inst_aaaaaaaaaaaaaaaa',
  ], { encoding: 'utf8', env: { ...process.env, DATABASE_URL: 'postgres://invalid' } })
  const first = prepare()
  assert.equal(first.status, 0, first.stderr)
  const { manifestDigest, ...counts } = JSON.parse(first.stdout)
  assert.deepEqual(counts, { projects: 28, pairs: 14 })
  assert.match(manifestDigest, /^[0-9a-f]{64}$/)
  const file = join(dir, 'manifest.json')
  assert.equal(statSync(file).mode & 0o777, 0o600)
  const original = readFileSync(file, 'utf8')
  const { rows } = JSON.parse(original)
  assert.equal(new Set(rows.map(r => r.projectId)).size, 28)
  assert.equal(new Set(rows.map(r => r.digest)).size, 14)
  assert.notEqual(prepare().status, 0)
  assert.equal(readFileSync(file, 'utf8'), original)
  const { isolatedService } = await import('./fixture-service.mjs')
  const tenantId = 't_aaaaaaaaaaaaaaaa'
  const instanceId = 'inst_aaaaaaaaaaaaaaaa'
  const fresh = mkdtempSync(join(root, 'reopened-'))
  const service = await isolatedService(fresh, tenantId, instanceId)
  t.after(service.close)
  cpSync(join(dir, 'data'), fresh, { recursive: true })
  await service.restart()
  const { preparedProjects } = await import('./paired-projects.mjs')
  const reopen = (text, scope = { tenantId, instanceId }) =>
    preparedProjects(service.call, scope, text, manifestDigest)
  assert.throws(() => reopen(original + ' '), /摘要/)
  assert.throws(() => reopen(original, { tenantId, instanceId: 'inst_bbbbbbbbbbbbbbbb' }), /归属/)
  const pairs = reopen(original)
  const sessions = new Map(rows.map(r => [r.run, crypto.randomUUID()]))
  await assert.rejects(pairs.bindRuns(sessions, Date.now() - 1), /绑定有效期/)
  const bindings = await pairs.bindRuns(sessions, Date.now() + 60000)
  assert.equal(bindings.length, 28)
  const path = '/api/projects/' + rows[0].projectId + '/planning'
  await service.call('PATCH', path, { expectedRevision: 1, requirements: { students: 99 } })
  await assert.rejects(pairs.bindRuns(sessions, Date.now() + 60000), /业务回读不一致/)
})

test('从准备回执导出 28 个独立任务位与空表，不向执行者提供复核答案', async () => {
  const { plan, slots } = await import('./pilot.mjs')
  const { createHash } = await import('node:crypto')
  const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
  const manifest = {
    planDigest: hash(plan()), rows: plan().flatMap(q => q.runs.map(({ run }, i) => ({
      id: q.id, run, projectId: 'p_' + hash(run).slice(0, 16), digest: hash(q.id),
      ...(q.id.startsWith('material-') && { authorizationRef: 'historic-' + i + q.id }),
    }))),
  }
  const doc = slots(JSON.stringify(manifest), hash(manifest))
  assert.equal(doc.slots.length, 28)
  assert.equal(doc.records.flatMap(p => p.runs).filter(r => r.outcome === null).length, 28)
  assert.doesNotMatch(JSON.stringify(doc), /expected|rubric|critical/)
  assert.equal(doc.authorizedCredits, 400)
  assert.ok(doc.slots.every(s => s.task === null && s.session === null && s.authorizationRef === null))
  assert.equal(doc.slots[0].run, 'resource-coordinator/C')
  assert.equal(doc.slots[27].run, 'material-designer-09/C')
  assert.throws(() => slots(JSON.stringify(manifest), hash({})), /摘要/)
  manifest.rows[1].digest = hash('different')
  assert.throws(() => slots(JSON.stringify(manifest), hash(manifest)), /输入/)
})
