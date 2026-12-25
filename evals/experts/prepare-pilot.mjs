// Offline, single use. Only a completed manifest marks the new directory ready for inspection.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { isolatedService } from './fixture-service.mjs'

const [dir, tenant, instance] = process.argv.slice(2)
assert.ok(dir && isAbsolute(dir), '需要全新的绝对目录')
assert.match(tenant, /^t_[a-z0-9]{12,32}$/)
assert.match(instance, /^inst_[a-z0-9]{12,32}$/)
assert.ok(!existsSync(new URL('../../study-mock/server/config.local.json', import.meta.url)), '请使用不含本地服务配置的副本')
process.umask(0o077)
for (const key of Object.keys(process.env)) {
  if (!['PATH', 'HOME', 'TMPDIR', 'LANG', 'PLAYWRIGHT_BROWSERS_PATH'].includes(key)) delete process.env[key]
}
mkdirSync(dir, { mode: 0o700 })
const data = join(dir, 'data')
mkdirSync(data)
const service = await isolatedService(data, tenant, instance)
let summary
try {
  const { pairedProjects } = await import('./paired-projects.mjs')
  const pairs = await pairedProjects(service.call, service.stores)
  await service.restart()
  await pairs.verify()
  const pending = await service.call('GET', '/api/studio/background/pending', undefined, 200, false)
  assert.deepEqual(pending, { active: false, jobs: [] })
  summary = pairs.rows.map(({ state, ...row }) => row)
} finally {
  await service.close()
}
unlinkSync(join(data, 'keys.json'))
writeFileSync(join(dir, 'manifest.json'), JSON.stringify(summary, null, 2), { flag: 'wx', mode: 0o600 })
console.log(JSON.stringify({ projects: summary.length, pairs: summary.length / 2 }))
