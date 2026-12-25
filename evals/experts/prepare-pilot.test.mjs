import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

test('仅在全新隔离目录构造 28 个项目，重启核验后输出私有清单，拒绝覆盖', t => {
  const root = mkdtempSync(join(tmpdir(), 'exp09-prepare-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const dir = join(root, 'pilot')
  const prepare = () => spawnSync(process.execPath, [
    fileURLToPath(new URL('./prepare-pilot.mjs', import.meta.url)),
    dir, 't_aaaaaaaaaaaaaaaa', 'inst_aaaaaaaaaaaaaaaa',
  ], { encoding: 'utf8', env: { ...process.env, DATABASE_URL: 'postgres://invalid' } })
  const first = prepare()
  assert.equal(first.status, 0, first.stderr)
  assert.deepEqual(JSON.parse(first.stdout), { projects: 28, pairs: 14 })
  const file = join(dir, 'manifest.json')
  assert.equal(statSync(file).mode & 0o777, 0o600)
  const original = readFileSync(file, 'utf8')
  const rows = JSON.parse(original)
  assert.equal(new Set(rows.map(r => r.projectId)).size, 28)
  assert.equal(new Set(rows.map(r => r.digest)).size, 14)
  assert.notEqual(prepare().status, 0)
  assert.equal(readFileSync(file, 'utf8'), original)
})
