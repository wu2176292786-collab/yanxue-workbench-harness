import { assertProductionCatalog } from './production.mjs'

/**
 * 平台下发的内置插件控制。实例不改镜像文件，只在每次启动重建出来的
 * 可写 profile 副本里摘除被平台停用的 bundle；因此镜像本身保持只读，
 * 而发布动作能通过滚动重建对所有在线工作台一致生效。
 */
export function applyBuiltinPluginControls(profilePackage, catalog) {
  const disabled = Array.isArray(catalog?.disabledPlugins) ? catalog.disabledPlugins : []
  const wanted = new Set(disabled.filter((name) => typeof name === 'string' && name.length > 0))
  if (wanted.size === 0) return []

  profilePackage.dependencies ??= {}
  profilePackage.dsh ??= {}
  profilePackage.dsh.profile ??= {}
  profilePackage.dsh.profile.bundles = Array.isArray(profilePackage.dsh.profile.bundles)
    ? profilePackage.dsh.profile.bundles
    : []

  const before = new Set(profilePackage.dsh.profile.bundles)
  profilePackage.dsh.profile.bundles = profilePackage.dsh.profile.bundles.filter((name) => !wanted.has(name))
  const removed = []
  for (const name of wanted) {
    if (before.has(name)) removed.push(name)
    if (Object.prototype.hasOwnProperty.call(profilePackage.dependencies, name)) {
      delete profilePackage.dependencies[name]
    }
  }
  return removed.sort()
}

// A pilot cannot attest a downloaded override by its name or version alone.
export function assertExpertCatalog(profile, catalog, env = process.env) {
  const pilot = env.YX_EXPERT_PROFILE === 'study-experts'
  const production = env.YX_EXPERT_PROFILE === 'study-production'
  if (production ? env.YX_STUDY_PRODUCTION !== '1' : env.YX_STUDY_PRODUCTION !== undefined)
    throw Error('生产镜像与调度器配置不一致')
  const pilotInput = env.YX_EXPERT_PILOT_TOKEN !== undefined || env.YX_EXPERT_PILOT_BINDINGS !== undefined ||
    env.YX_STUDY_API_BASE === 'http://study-pilot:8896'
  if ((!pilot && pilotInput) || (pilot && env.YX_TENANT_TOKEN !== undefined))
    throw new Error('镜像与隔离凭据配置不一致')
  const required = ['experts', 'material-design', 'planning', 'execution-canvas', 'manual'].map(n => 'dsh-study-' + n)
  const bundles = profile.dsh?.profile?.bundles ?? []
  if (!bundles.includes('dsh-study-experts')) {
    if (pilot || production) throw new Error('工作台镜像未加载专家插件')
    return
  }
  if (!catalog || !Array.isArray(catalog.plugins)) throw new Error('无法验证试点插件目录')
  if (production) assertProductionCatalog(catalog, env)
  for (const name of required) {
    if (!profile.dependencies?.[name] || !bundles.includes(name) || catalog.disabledPlugins?.includes(name))
      throw new Error('试点插件缺失或已停用 ' + name)
    if (catalog.plugins.some(p => p.name === name || p.replacesBuiltin === name))
      throw new Error('试点插件被替换 ' + name)
  }
  if (production) return
  if (env.YX_EXPERT_PROFILE !== 'study-experts' || env.YX_STUDY_API_BASE !== 'http://study-pilot:8896' ||
      !env.YX_EXPERT_PILOT_TOKEN?.trim()) throw new Error('试点镜像必须使用隔离服务和独立租户凭据')
}

// This read requires tenant authentication but neither lists projects nor starts a job.
export async function checkPilotService(env) {
  const token = env.YX_EXPERT_PILOT_TOKEN?.trim()
  if (env.YX_EXPERT_PROFILE !== 'study-experts') return
  const base = 'http://study-pilot:8896'
  if (env.YX_STUDY_API_BASE !== base || !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token ?? ''))
    throw new Error('隔离项目服务配置不完整')
  try {
    const response = await fetch(base + '/api/studio/background/pending', {
      headers: { authorization: 'Bearer ' + token, 'x-yx-actor': 'agent' },
      redirect: 'error',
      signal: AbortSignal.timeout(3000),
    })
    if (response.status === 200) {
      const status = await response.json()
      if (status.active === false && Array.isArray(status.jobs) && !status.jobs.length) return
    }
  } catch { /* never log credentials, response bodies or underlying transport errors */ }
  throw new Error('隔离项目服务不可用、鉴权失败或存在后台任务，停止试点启动')
}

// The persistent tenant volume may still contain a valid credential for the regular backend.
export async function installPilotToken(env, mkdir, write) {
  const directory = '/tmp/yx-pilot-tenant'
  const target = directory + '/token'
  if (env.YX_EXPERT_PROFILE !== 'study-experts' || env.YX_TENANT_TOKEN_FILE?.trim())
    throw new Error('试点凭据路径不可自定义')
  await checkPilotService(env)
  mkdir(directory, { mode: 0o700 })
  write(target, env.YX_EXPERT_PILOT_TOKEN.trim())
  delete env.YX_EXPERT_PILOT_TOKEN
  env.YX_TENANT_TOKEN_FILE = target
}
