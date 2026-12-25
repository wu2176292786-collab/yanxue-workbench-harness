import { createHash } from 'node:crypto'

const overlays = new Set(['trip-workflow', 'photo-deck', 'ontology', 'context-hub'].map(n => 'dsh-study-' + n))

function httpBase(value) {
  if (!URL.canParse(value)) return null
  const url = new URL(value)
  return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash ? url : null
}

export function assertProductionCatalog(catalog, env) {
  const config = httpBase(env.YX_PLATFORM_CONFIG_URL)
  const backend = httpBase(env.YX_STUDY_API_BASE)
  if (!config || !env.YX_PLATFORM_CONFIG_TOKEN?.trim() || !backend || backend.pathname !== '/' ||
      backend.hostname.replace(/\.$/, '') === 'study-pilot' ||
      env.YX_TENANT_TOKEN_FILE && env.YX_TENANT_TOKEN_FILE !== '/data/tenant/token')
    throw Error('生产工作台配置不完整')
  if (catalog.studyProfile !== 'study-production' || !Array.isArray(catalog.models) ||
      !catalog.models.some(m => m?.kind === 'text' && typeof m.id === 'string' && m.id.trim()) ||
      !Array.isArray(catalog.disabledPlugins) || catalog.disabledPlugins.length !== 0)
    throw Error('生产目录缺失或无可用文字模型')
  const seen = new Set()
  for (const plugin of catalog.plugins) {
    if (!overlays.has(plugin?.name) || seen.has(plugin.name) || plugin.replacesBuiltin ||
        typeof plugin.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(plugin.version) ||
        typeof plugin.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(plugin.sha256) ||
        typeof plugin.url !== 'string' || !plugin.url.startsWith(config.origin + '/') ||
        !/^\/internal\/plugins\/pp_[0-9a-f]{16}\.tgz$/.test(plugin.url.slice(config.origin.length))) throw Error('生产插件未通过目录验证')
    seen.add(plugin.name)
  }
}

export async function downloadProductionPlugins(catalog, token) {
  const archives = new Map()
  for (const plugin of catalog.plugins) {
    const response = await fetch(plugin.url, {
      redirect: 'error', headers: { authorization: 'Bearer ' + token }, signal: AbortSignal.timeout(15000),
    })
    if (!response.ok) throw Error('生产插件下载失败')
    const bytes = Buffer.from(await response.arrayBuffer())
    if (!bytes.length || bytes.length > 20 * 1024 * 1024 ||
        createHash('sha256').update(bytes).digest('hex') !== plugin.sha256) throw Error('生产插件摘要不符')
    archives.set(plugin.name, bytes)
  }
  return archives
}

function credential(token, env) {
  if (!/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token)) return null
  try {
    const c = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString())
    if (c.sub === env.YX_TENANT_ID && c.inst === env.YX_INSTANCE_ID &&
        Number.isSafeInteger(c.exp)) return c
  } catch { /* 不回显凭据 */ }
  return null
}

// 本机仅比对归属，签名和有效期由项目服务核验。预热容器在认领时才由调度器写入首签。
export async function checkProductionTenant(env, existing) {
  if (!env.YX_INSTANCE_ID?.trim() || !env.YX_TENANT_ID?.trim()) throw Error('生产实例缺少归属')
  if (env.YX_TENANT_ID === '__prewarm__') {
    if (env.YX_TENANT_TOKEN !== undefined || existing !== null) throw Error('预热卷不能带有租户凭据')
    return
  }
  const token = env.YX_TENANT_TOKEN?.trim()
  const initial = credential(token, env)
  if (!initial || initial.exp <= Date.now() / 1000) throw Error('生产实例首签过期或归属不符')
  const saved = credential(existing, env)
  if (existing !== null && !saved) throw Error('数据卷凭据归属不符')
  const selected = saved && saved.exp > initial.exp ? existing : token
  const response = await fetch(new URL('/api/studio/background/pending', env.YX_STUDY_API_BASE), {
    headers: { authorization: 'Bearer ' + selected, 'x-yx-actor': 'agent' },
    redirect: 'error', signal: AbortSignal.timeout(5000),
  })
  const state = response.status === 200 && await response.json().catch(() => null)
  if (typeof state?.active !== 'boolean' || !Array.isArray(state.jobs)) throw Error('生产项目服务未通过租户鉴权')
}

// 仅继承一个仍在本租户模型目录中的模型名。旧路由脚本及旧的网络设置不随卷迁移。
export function productionBase(base, saved, catalog) {
  const model = /^- id: agent-default-model\n(?:[ #][^\n]*\n)*?    provider: minimax-cn\n    model: ["']?([A-Za-z0-9][A-Za-z0-9._:-]{0,127})["']? *$/gm
  const available = new Set(catalog.models.filter(m => m.kind === 'text').map(m => m.id))
  const current = [...base.matchAll(model)][0]?.[1]
  const previous = [...saved.matchAll(model)].at(-1)?.[1]
  const selected = previous && available.has(previous) ? previous : available.has('yx-agent') ? 'yx-agent' : current
  if (!current || !selected || !available.has(selected)) throw Error('生产目录缺少工作台默认模型')
  if (current === selected) return base
  return base.replace(new RegExp(model.source, 'm'), entry =>
    entry.replace(/    model: .*$/, '    model: ' + JSON.stringify(selected)))
}
