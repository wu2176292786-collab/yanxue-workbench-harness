// Dedicated process. Never import the shared server entrypoint or run its migrations.
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'

const check = (condition, message) => { if (!condition) throw new Error(message) }
const [root, file] = process.argv.slice(2)
check(isAbsolute(root) && realpathSync(root) === root && isAbsolute(file), '需要独立的绝对路径')
check(!existsSync(new URL('../config.local.json', import.meta.url)) && !process.env.DATABASE_URL,
  '试点不能加载本地配置或共享数据库')
const dir = join(root, 'data')
check(realpathSync(dir) === dir && statSync(dir).isDirectory(), '缺少试点数据目录')
check(!readdirSync(root, { recursive: true, withFileTypes: true }).some(entry => entry.isSymbolicLink()),
  '试点目录不能引用外部数据')
check(!realpathSync(file).startsWith(root + '/') && statSync(file).isFile() && !(statSync(file).mode & 0o077), '需要卷外私有配置文件')
const { tenant, instance, tenantKey, proofKey, digest } = JSON.parse(readFileSync(file, 'utf8'))
check([tenantKey, proofKey].every(k => typeof k === 'string' && /^[a-f0-9]{64}$/.test(k)) &&
  tenantKey !== proofKey, '需要独立的租户和浏览器密钥')
const text = readFileSync(join(root, 'manifest.json'), 'utf8')
check(createHash('sha256').update(text).digest('hex') === digest, '试点清单摘要不一致')
const manifest = JSON.parse(text)
check(/^t_[a-z0-9]{12,32}$/.test(tenant) && /^inst_[a-z0-9]{12,32}$/.test(instance) &&
  manifest.tenantId === tenant && manifest.instanceId === instance, '试点归属不符')
const ids = new Set(manifest.rows.map(row => row.projectId))
check(ids.size === 28 && manifest.rows.length === 28 &&
  [...ids].every(id => /^p_[A-Za-z0-9]{1,40}$/.test(id)), '试点项目不完整')

process.umask(0o077)
for (const key of Object.keys(process.env)) {
  if (!['PATH', 'LANG', 'TMPDIR'].includes(key)) delete process.env[key]
}
Object.assign(process.env, {
  NODE_ENV: 'production', TENANT_AUTH_MODE: 'required', TENANT_TOKEN_SECRET: tenantKey,
  YX_BROWSER_PROOF_KEY: proofKey, YX_DATA_DIR: dir, YX_LOCAL_TRUST_BROWSER: '0',
  YX_HANDBOOK_STORE_DIR: join(dir, 'books'), AUTH_REQUIRED: 'false',
})
const { buildApp } = await import('./app.ts')
const { config } = await import('./config.ts')
const { bearerTokenOf, verifyTenantToken } = await import('./tenant/auth.ts')
const { JsonlProjectStore } = await import('./projects/store.ts')
const { JsonlPlanningStore } = await import('./planning/store.ts')
const { JsonlAssetStore } = await import('./assets/store.ts')
const { MemoryAuthStore } = await import('./auth/store.ts')
const { LocalStorageDriver } = await import('./storage/index.ts')
const { LogSmsSender } = await import('./auth/sms.ts')
const projectStore = new JsonlProjectStore(join(dir, 'projects.jsonl'))
const { projects, total } = await projectStore.listProjects({ tenantId: tenant })
check(total === 28 && projects.every(p => ids.has(p.projectId)), '试点目录与项目不符')
const app = buildApp({
  projectStore, planningStore: new JsonlPlanningStore(join(dir, 'planning.jsonl')),
  assetStore: new JsonlAssetStore(join(dir, 'assets.jsonl')),
  storage: new LocalStorageDriver(), authStore: new MemoryAuthStore(), smsSender: new LogSmsSender(),
  drivers: { storage: 'local', authStore: 'memory' },
})
const reads = new Set(['/api/studio/background/pending', '/api/workspace/draft-reminders', '/api/projects', '/api/materials'])
function allowed(method, path) {
  if (method === 'GET' && reads.has(path)) return true
  const match = /^\/api\/projects\/(p_[A-Za-z0-9]+)(\/.*)?$/.exec(path)
  if (!match || !ids.has(match[1])) return false
  const tail = match[2] ?? ''
  if (method === 'GET') return !tail || tail === '/studio/sheet' ||
    /^\/planning(?:\/[a-zA-Z0-9_-]+)*$/.test(tail)
  if (method === 'PATCH') return tail === '/planning' || tail === '/planning/handbooks/student'
  return method === 'POST' && /^\/planning\/(suggestions|review|course-drafts\/save)$/.test(tail)
}
app.addHook('onRequest', async (req, reply) => {
  const bearer = bearerTokenOf(req.headers.authorization)
  const auth = bearer.ok && bearer.token && verifyTenantToken(bearer.token, config.tenantAuth)
  if (!auth?.ok || auth.claims.sub !== tenant || auth.claims.inst !== instance)
    return reply.code(401).send({ error: 'pilot_unauthorized' })
  if (!allowed(req.method, req.url.split('?')[0]))
    return reply.code(403).send({ error: 'pilot_scope' })
})
const host = process.argv[4] === '--internal-container' ? '0.0.0.0' : '127.0.0.1'
const address = await app.listen({ host, port: process.send ? 0 : 8896 })
process.send?.(address)
process.once('SIGTERM', async () => { await app.close(); process.disconnect?.() })
