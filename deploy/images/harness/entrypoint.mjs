#!/usr/bin/env node
/**
 * 用户 Harness 实例入口（TASK-1.2）。
 *
 * 职责：
 *   1. 校验 Spawner 注入的环境变量，拒绝真实上游密钥；
 *   2. 从环境变量派生运行配置（模型/生图虚拟密钥、界面语言、profile 符号链接）；
 *   3. 以固定参数启动 `dsh study-lite`（端口 3180，绑定容器主网卡 IP）；
 *   4. 从 stdout 捕获 launch token，写入 $DSH_HOME/run/launch-token（0400），
 *      并把 stdout 里的 token 替换为 [redacted]（SPIKE-02：token 无法固定指定）；
 *   5. 收到 SIGTERM/SIGINT 时转发给子进程，10 秒后强杀；退出时清理 token 文件。
 *
 * 约定的 Spawner 读取位置（容器内）：
 *   /data/dsh-home/run/launch-token   0400，launch token 明文（每次启动变化）
 *   /data/dsh-home/run/bind-host      实例监听的具体 IP
 *   /data/dsh-home/run/ready          就绪后写入（内容为 ISO 时间）
 *
 * 禁止把 token 写进普通日志或数据库；本脚本只写 /data 下的 0400 文件。
 */

import { spawn, execFileSync } from 'node:child_process'
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { composeProfilePatch, extractUserLayer } from './user-layer.mjs'
import { applyBuiltinPluginControls } from './plugin-controls.mjs'
import { channelAspects, chooseEditModel, loadImageCapabilities, sizesTable } from './image-capabilities.mjs'

const DSH_HOME = process.env.DSH_HOME || '/data/dsh-home'
const DATA_DIR = '/data'
const RUN_DIR = join(DSH_HOME, 'run')
const TOKEN_FILE = join(RUN_DIR, 'launch-token')
const HOST_FILE = join(RUN_DIR, 'bind-host')
const READY_FILE = join(RUN_DIR, 'ready')
const PROFILE_NAME = 'study-lite'
const PROFILE_LINK = join(DSH_HOME, 'profiles', PROFILE_NAME)
const IMAGE_PROFILE = '/opt/harness/deploy/profiles/study-lite'
const DSH_BIN = '/opt/harness/runtime/node_modules/.bin/dsh'
const PORT = '3180'

const REQUIRED = [
  'YX_GATEWAY_BASE_URL',
  'YX_IMAGE_GATEWAY_BASE_URL',
  'YX_STUDY_API_BASE',
]

const FORBIDDEN = [
  'MINIMAX_API_KEY', // 真实上游密钥只能存在网关
  'LITELLM_MASTER_KEY',
  'TENANT_TOKEN_SECRET',
  'YX_TENANT_TOKEN_SECRET', // Spawner 实际使用的拼写；防御深度黑名单要覆盖两种写法
  'YX_BROWSER_PROOF_KEY',
  'YX_STUDENT_A5_BROWSER_PROOF_KEY',
  'YX_A5_BROWSER_PROOF_KEY', // compose 外层叠加编排用的变量名
  'YX_A5_DISPATCH_SECRET',
  'YX_STUDENT_A5_DISPATCH_SECRET',
  'OPENAI_API_KEY',
  'AWS_ACCESS_KEY_ID',
  'AWS_SECRET_ACCESS_KEY',
  'ALIYUN_ACCESS_KEY_ID',
  'ALIYUN_ACCESS_KEY_SECRET',
  'COS_SECRET_ID',
  'COS_SECRET_KEY',
  'YX_HANDBOOK_ADMIN_TOKEN', // 渲染服务 /admin/revoke 共享令牌
  'YX_HANDBOOK_PRIVATE_KEY_FILE', // 手册签名私钥路径（私钥只在渲染服务卷里）
]

function fail(message) {
  process.stderr.write(`[entrypoint] ${message}\n`)
  process.exit(78) // EX_CONFIG
}

// ── 1. 环境校验 ──────────────────────────────────────────────────────────────
const forbiddenSeen = FORBIDDEN.filter((name) => (process.env[name] ?? '').trim() !== '')
if (forbiddenSeen.length > 0) {
  fail(`检测到禁止进入实例的真实密钥变量：${forbiddenSeen.join(', ')}（值不打印）。请只注入网关虚拟密钥。`)
}

const missing = REQUIRED.filter((name) => (process.env[name] ?? '').trim() === '')
const virtualKey = (process.env.YX_GATEWAY_VIRTUAL_KEY ?? '').trim()
const modelKey = (process.env.MINIMAX_CN_API_KEY ?? '').trim()
const imageKey = (process.env.DSH_IMAGE_GEN_OPENAI_COMPAT_KEY ?? '').trim()
if (!virtualKey && !modelKey) missing.push('YX_GATEWAY_VIRTUAL_KEY（或 MINIMAX_CN_API_KEY）')
if (!virtualKey && !imageKey) missing.push('YX_GATEWAY_VIRTUAL_KEY（或 DSH_IMAGE_GEN_OPENAI_COMPAT_KEY）')
if (missing.length > 0) fail(`缺少必填环境变量：${missing.join(', ')}（值不打印）。`)

// study-lite 的 pi-ai 路由与 dsh-image-gen 都只认各自固定的变量名，
// 统一映射到同一个用户虚拟密钥。
const effectiveModelKey = virtualKey || modelKey
const effectiveImageKey = virtualKey || imageKey
process.env.MINIMAX_CN_API_KEY = effectiveModelKey
process.env.DSH_IMAGE_GEN_OPENAI_COMPAT_KEY = effectiveImageKey

// ── 2. 目录与 profile 链接 ───────────────────────────────────────────────────
for (const dir of [DATA_DIR, DSH_HOME, RUN_DIR, join(DSH_HOME, 'profiles'), '/data/workspace', '/data/home', '/data/manual', '/data/tenant']) {
  mkdirSync(dir, { recursive: true })
  try { chmodSync(dir, 0o700) } catch { /* 卷根或已存在目录无法 chmod 时忽略 */ }
}

if (!existsSync(IMAGE_PROFILE)) fail(`镜像内缺少 profile：${IMAGE_PROFILE}`)

// 必须在重建 profile 之前读取：用户层（cordis.patch.yml）在下一次启动会被
// 镜像内容覆盖，先留一份，稍后由 applyPlatformConfig 接到新 profile 后面。
// 注意留的是「上次的整个文件」，必须经 extractUserLayer 只取真正的用户层：
// 早期实现把整份文件接回去，导致每次重启整份复制、旧镜像默认值排在最后，
// 把新默认值（如抓取代理）覆盖回旧值。判定逻辑见 ./user-layer.mjs。
let savedProfilePatch = ''
try {
  savedProfilePatch = readFileSync(join(PROFILE_LINK, 'cordis.patch.yml'), 'utf8')
} catch { /* 首次启动 */ }

let imageProfilePatch = ''
try {
  imageProfilePatch = readFileSync(join(IMAGE_PROFILE, 'cordis.patch.yml'), 'utf8')
} catch { /* 下面按空处理；profile 缺失已在上面 fail */ }
const extractedUserLayer = extractUserLayer(savedProfilePatch, imageProfilePatch)
let savedUserPatch = extractedUserLayer.userLayer

// 先核验镜像与平台目录。拒绝试点时不能覆盖原卷上的模型选择和用户设置。
const PLATFORM_CONFIG_URL = (process.env.YX_PLATFORM_CONFIG_URL ?? '').trim()
const PLATFORM_CONFIG_TOKEN = (process.env.YX_PLATFORM_CONFIG_TOKEN ?? '').trim()
const profileManifest = JSON.parse(readFileSync(join(IMAGE_PROFILE, 'package.json'), 'utf8'))
const { assertExpertCatalog } = await import('./plugin-controls.mjs')
const imageMode = readFileSync(new URL('./study-profile', import.meta.url), 'utf8').trim()
if (imageMode !== process.env.YX_EXPERT_PROFILE) fail('运行配置与镜像版本不一致')
const production = imageMode === 'study-production'
const fetched = await fetchCatalog()
assertExpertCatalog(profileManifest, fetched)
let productionArchives
if (production) {
  const { checkProductionTenant, downloadProductionPlugins, productionBase } = await import('./production.mjs')
  const file = '/data/tenant/token'
  await checkProductionTenant(process.env, existsSync(file) ? readFileSync(file, 'utf8').trim() : null)
  productionArchives = await downloadProductionPlugins(fetched, PLATFORM_CONFIG_TOKEN)
  imageProfilePatch = productionBase(imageProfilePatch, savedProfilePatch, fetched)
}

// profile 由镜像提供，但 dsh 每次启动都会重写 <profile>/cordis.yml（Loader 的
// include 根），所以 profile 目录本身必须可写，不能整体指向只读 /opt。
// 另外 dsh 的模块路由按「真实路径在 profile 目录内」判定 profile 作用域；如果把
// node_modules 做成指向 /opt 的符号链接，dsh-image-gen 的真实路径跑到作用域外，
// 它对 @deepseek-ai/cordis 的导入就不会被重定向到运行时副本。因此把整个 profile
// （含 node_modules，约 40 MB）复制进 /data，每次启动重建；link: 插件目录再改成
// 指向 /opt 的绝对链接（它们本来就属安装作用域）。
try { rmSync(PROFILE_LINK, { recursive: true, force: true }) } catch { /* ignore */ }
cpSync(IMAGE_PROFILE, PROFILE_LINK, { recursive: true })
if (production) writeFileSync(join(PROFILE_LINK, 'cordis.patch.yml'), imageProfilePatch, { mode: 0o600 })

for (const [name, spec] of Object.entries(profileManifest.dependencies ?? {})) {
  if (typeof spec !== 'string' || !spec.startsWith('link:')) continue
  const target = resolve(IMAGE_PROFILE, spec.slice('link:'.length))
  const destination = join(PROFILE_LINK, 'node_modules', name)
  if (!existsSync(target)) fail(`profile 依赖指向的插件不存在：${target}`)
  rmSync(destination, { recursive: true, force: true })
  symlinkSync(target, destination, 'dir')
}

// ── 2b. 平台级模型 / 插件分发（2026-12-04）──────────────────────────────
//
// 老板在管理台加的模型和插件放在 Spawner 的 catalog 里，实例启动时经内网
// 拉取（不依赖公网，也不含真实上游密钥）。拉取失败时退回镜像内置配置，
// 绝不能因为分发服务抖动让用户的工作台起不来。
const PLATFORM_DIR = join(DSH_HOME, 'platform')
// 平台模型配置以「profile bundle」层下发，不能用 `--patch` overlay：
// overlay 优先级高于 profile 自己的 cordis.patch.yml，用户在主输入栏切换
// 生图模型时，dsh 的 settings 写入会因「更高层覆盖了该配置」被拒绝。
// bundle 层低于 profile 用户层，既保留管理台目录的下发，又允许用户在界面里改。
const PLATFORM_BUNDLE_NAME = 'yx-platform-config'
const PLATFORM_BUNDLE_DIR = join(PLATFORM_DIR, 'bundle')
const PLATFORM_BUNDLE_PATCH = join(PLATFORM_BUNDLE_DIR, 'cordis.patch.yml')
const PLATFORM_BUNDLE_MANIFEST = join(PLATFORM_BUNDLE_DIR, 'package.json')
const PLATFORM_REVISION_FILE = join(PLATFORM_DIR, 'catalog-revision')
const PLATFORM_PLUGIN_DIR = join(PLATFORM_DIR, 'plugins')
const FALLBACK_GATEWAY_BASE = 'https://api.minimaxi.com/anthropic'
const FALLBACK_IMAGE_BASE = 'http://gateway:4000/v1'
// 拉取失败时仍要能生图/对话，所以镜像里留一份与初始 catalog 等价的最小目录。
const FALLBACK_CATALOG = {
  revision: 'fallback',
  imageEditModel: 'gpt-image-2.6-sunburst',
  models: [
    { kind: 'text', id: 'MiniMax-M2.7', name: 'MiniMax-M2.7', contextWindow: 204800, maxTokens: 131072, input: ['text'] },
    { kind: 'text', id: 'MiniMax-M2.7-highspeed', name: 'MiniMax-M2.7-highspeed', contextWindow: 204800, maxTokens: 131072, input: ['text'] },
    { kind: 'text', id: 'MiniMax-M3', name: 'MiniMax-M3', contextWindow: 1000000, maxTokens: 524288, input: ['text', 'image'] },
    { kind: 'text', id: 'MiniMax-M3.1-Flash', name: 'MiniMax-M3.1-Flash', contextWindow: 1000000, maxTokens: 524288, input: ['text', 'image'] },
    { kind: 'image', id: 'gpt-image-2.6-flare', name: 'GPT Image 2.6 Flare' },
    { kind: 'image', id: 'gpt-image-2.6-sunburst', name: 'GPT Image 2.6 Sunburst' },
  ],
}

function platformLog(message) {
  process.stderr.write(`[entrypoint] ${message}\n`)
}

async function fetchCatalog() {
  if (!PLATFORM_CONFIG_URL || !PLATFORM_CONFIG_TOKEN) return null
  try {
    const response = await fetch(PLATFORM_CONFIG_URL, {
      ...(production && { redirect: 'error' }),
      headers: { authorization: `Bearer ${PLATFORM_CONFIG_TOKEN}` },
      signal: AbortSignal.timeout(8000),
    })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const catalog = await response.json()
    if (!catalog || !Array.isArray(catalog.models)) throw new Error('目录格式不正确')
    return catalog
  } catch (error) {
    if (production) throw Error('生产实例无法验证平台目录')
    platformLog(`平台配置拉取失败，使用镜像内置模型：${String(error?.message ?? error)}`)
    return null
  }
}

function buildModelPatch(catalog) {
  const textModels = catalog.models.filter((model) => model?.kind === 'text' && model.id)
  const imageModels = catalog.models.filter((model) => model?.kind === 'image' && model.id)
  if (textModels.length === 0) return null
  const gatewayBase = (process.env.YX_GATEWAY_BASE_URL ?? '').trim() || FALLBACK_GATEWAY_BASE
  const imageBase = (process.env.YX_IMAGE_GATEWAY_BASE_URL ?? '').trim() || FALLBACK_IMAGE_BASE
  const entries = [
    {
      id: 'llm-pi-ai',
      config: {
        providers: {
          'minimax-cn': {
            models: textModels.map((model) => ({
              id: model.id,
              name: model.name ?? model.id,
              contextWindow: model.contextWindow ?? 128000,
              maxTokens: model.maxTokens ?? 8192,
              input: Array.isArray(model.input) && model.input.length ? model.input : ['text'],
            })),
            baseURL: gatewayBase,
            apiKeyEnv: 'MINIMAX_CN_API_KEY',
            retryPolicy: {
              mode: 'normal',
              maxRetries: 2,
              backoff: { initialDelayMs: 500, maxDelayMs: 8000, jitterRatio: 0.1 },
            },
          },
        },
      },
    },
  ]
  if (imageModels.length > 0) {
    const ids = imageModels.map((model) => model.id)
    // 读不到能力表就抛：applyPlatformConfig 会记一行日志并退回镜像内置配置，
    // 实例照常启动，但不会下发一份凭记忆写的比例表。
    const capabilities = loadImageCapabilities()
    // 默认生图模型保持网关配置里的既有默认（imageEditModel），不能因为目录顺序
    // 变化把用户默认生图模型悄悄换掉；管理台新增的生图模型只进可选列表。
    const defaultModel = catalog.imageEditModel && ids.includes(catalog.imageEditModel)
      ? catalog.imageEditModel
      : ids[ids.length - 1]
    // 图生图（「改一下」、带主视觉参考的生成）单独选：默认跟随平台目录，可用
    // YX_IMAGE_EDIT_MODEL 按实例覆盖（sunburst 上游拥堵时切到别的模型）。
    const edit = chooseEditModel(capabilities, ids, catalog.imageEditModel, process.env.YX_IMAGE_EDIT_MODEL)
    if (edit.warning) platformLog(edit.warning)
    // 比例表来自全仓库唯一的一份生图能力表（study-mock/server/src/image-model-capabilities.json，
    // 镜像构建时拷到本脚本同目录）。插件 0.12.5 一个渠道只能有一张表，而下拉里可以在多个
    // 模型间切换，所以这里取「目录里每个生图模型都接受」的比例：任何一项被某个模型 400 拒绝，
    // 用户点生成就直接报错。留空时插件只开放 1:1 / 3:2 / 2:3，条幅、易拉宝就没有接近的比例可用。
    const aspects = channelAspects(capabilities, ids)
    const offered = new Set(aspects.map((aspect) => aspect.label))
    const dropped = capabilities.aspects.filter((aspect) => !offered.has(aspect.label)).map((aspect) => aspect.label)
    const unlisted = ids.filter((id) => !capabilities.models[id])
    platformLog(`生图比例表：${aspects.map((aspect) => `${aspect.label}=${aspect.size}`).join(' ')}${dropped.length ? `；未开放 ${dropped.join('、')}` : ''}${unlisted.length ? `；能力表里没有 ${unlisted.join('、')}（只开放 1:1 / 3:2 / 2:3）` : ''}`)
    // 注意：patch 对同一 id 的 config 是整体替换，必须把镜像 profile 里的
    // 全部 image-gen 字段原样带上，否则会丢配置。
    entries.push({
      id: 'image-gen',
      config: {
        provider: 'openai-compat',
        openaiCompatLabel: 'OpenAI 兼容',
        openaiCompatBaseURL: imageBase,
        openaiCompatModel: defaultModel,
        openaiCompatModels: ids,
        openaiCompatActiveChannel: 'default',
        openaiCompatSupportsGif: false,
        openaiCompatEditModel: edit.model,
        openaiCompatQuality: '',
        openaiCompatQualityOptions: ['auto', 'low', 'medium', 'high'],
        openaiCompatExtraBody: {},
        openaiCompatEditSizeMode: 'auto',
        openaiCompatEditFormat: 'multipart',
        openaiCompatEditExtra: {},
        // 比例与像素由上面的能力表算出（sizesTable 把每个比例变成 { '1K': '宽x高' }）。
        openaiCompatSizes: sizesTable(aspects),
        // 主输入栏显示生图胶囊 + 图像工作台图标：用户在输入框那行切换
        // flare/sunburst 是既定使用习惯；胶囊中文标签已由构建期补丁改为「生图」，
        // 菜单只列已配置的网关模型，不暴露未配置的直连 provider。
        showProviderPill: true,
      },
    })
  }
  return JSON.stringify(entries, null, 2)
}

/** 去掉用户层里由平台目录管理的条目（image-gen / llm-pi-ai）。目录 revision
 * 变了就调用：让管理台新增/下线的模型生效，而不是被用户上次保存的整段
 * 配置挡住。 */
function stripManagedEntries(text) {
  const managed = new Set(['image-gen', 'llm-pi-ai'])
  const output = []
  let skipping = false
  for (const line of text.split('\n')) {
    if (/^-\s/.test(line)) {
      const match = line.match(/^- id:\s*['"]?([^'"\s]+)['"]?\s*$/)
      skipping = match !== null && managed.has(match[1])
    }
    if (!skipping) output.push(line)
  }
  return output.join('\n')
}

/** 把提取出的用户层接在当前镜像 profile patch 之后：同 id 的条目后者覆盖
 * 前者，正好是「镜像/平台默认 + 用户选择」的语义。历史损坏文件会被丢弃并
 * 留一份备份，绝不把旧的镜像副本当成用户选择复活。 */
function restoreUserPatch(catalog) {
  const legacy = extractedUserLayer.reason === 'legacy-duplicated' || extractedUserLayer.reason === 'legacy-unknown'
  if (legacy) {
    // profile 目录每次启动都会被镜像内容覆盖，备份必须放到 $DSH_HOME 下才留得住。
    const backupDir = join(DSH_HOME, 'profile-legacy-backups')
    const backup = join(backupDir, `cordis.patch.yml.${new Date().toISOString().replace(/[:.]/gu, '-')}.bak`)
    try {
      mkdirSync(backupDir, { recursive: true, mode: 0o700 })
      writeFileSync(backup, savedProfilePatch, { mode: 0o600 })
      platformLog(`检测到旧版整份复制的 profile patch（${extractedUserLayer.reason}），已丢弃并备份到 ${backup}`)
    } catch { /* 备份失败不阻断启动 */ }
  }
  if (!savedUserPatch.trim()) return
  let previousRevision = ''
  try { previousRevision = readFileSync(PLATFORM_REVISION_FILE, 'utf8').trim() } catch { /* 未知 */ }
  const revision = catalog === null ? undefined : String(catalog.revision ?? '')
  // 目录拉取失败或没有 revision 时保留用户选择；拿到新 revision 才按平台目录刷新。
  const userPatch = revision === undefined || revision === '' || revision === previousRevision
    ? savedUserPatch
    : stripManagedEntries(savedUserPatch)
  if (!userPatch.trim()) return
  const base = readFileSync(join(PROFILE_LINK, 'cordis.patch.yml'), 'utf8')
  writeFileSync(join(PROFILE_LINK, 'cordis.patch.yml'), composeProfilePatch(base, userPatch), { mode: 0o600 })
}

function safeTarEntries(archive) {
  const listing = execFileSync('tar', ['-tzf', archive], { encoding: 'utf8', timeout: 20000 })
  const entries = listing.split('\n').map((line) => line.trim()).filter(Boolean)
  for (const entry of entries) {
    if (entry.startsWith('/') || entry.split('/').some((segment) => segment === '..')) return null
  }
  return entries
}

function applyBuiltinControls(catalog) {
  const profilePackagePath = join(PROFILE_LINK, 'package.json')
  const profilePackage = JSON.parse(readFileSync(profilePackagePath, 'utf8'))
  const removed = applyBuiltinPluginControls(profilePackage, catalog)
  if (removed.length === 0) return
  for (const name of removed) {
    rmSync(join(PROFILE_LINK, 'node_modules', name), { recursive: true, force: true })
  }
  writeFileSync(profilePackagePath, `${JSON.stringify(profilePackage, null, 2)}\n`, { mode: 0o600 })
  platformLog(`内置插件已按平台目录摘除：${removed.join(', ')}`)
}

async function installPlugins(catalog) {
  const wanted = Array.isArray(catalog.plugins) ? catalog.plugins : []
  rmSync(PLATFORM_PLUGIN_DIR, { recursive: true, force: true })
  mkdirSync(PLATFORM_PLUGIN_DIR, { recursive: true, mode: 0o700 })
  if (wanted.length === 0) return 0

  // 分发插件通常只带自身代码；@deepseek-ai/* 等由镜像里的共享依赖提供，
  // 与内置 study 插件同一套解析路径。
  const sharedModules = '/opt/harness/plugins/node_modules'
  if (existsSync(sharedModules)) {
    try { symlinkSync(sharedModules, join(PLATFORM_PLUGIN_DIR, 'node_modules'), 'dir') } catch { /* ignore */ }
  }

  const profilePackagePath = join(PROFILE_LINK, 'package.json')
  const profilePackage = JSON.parse(readFileSync(profilePackagePath, 'utf8'))
  profilePackage.dependencies ??= {}
  profilePackage.dsh ??= {}
  profilePackage.dsh.profile ??= {}
  profilePackage.dsh.profile.bundles ??= []

  let installed = 0
  for (const plugin of wanted) {
    const name = typeof plugin?.name === 'string' ? plugin.name : ''
    if (!name || !/^[A-Za-z0-9@][A-Za-z0-9._:@/-]{0,127}$/.test(name)) continue
    const archive = join(tmpdir(), `yx-plugin-${process.pid}-${installed}.tgz`)
    try {
      let buffer
      if (production) {
        buffer = productionArchives.get(name)
      } else {
        const response = await fetch(plugin.url, {
          headers: { authorization: `Bearer ${PLATFORM_CONFIG_TOKEN}` },
          signal: AbortSignal.timeout(15000),
        })
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        buffer = Buffer.from(await response.arrayBuffer())
      }
      if (buffer.length === 0 || buffer.length > 20 * 1024 * 1024) throw new Error('包大小异常')
      writeFileSync(archive, buffer, { mode: 0o600 })
      const entries = safeTarEntries(archive)
      if (!entries) throw new Error('包内路径不安全')

      const destination = join(PLATFORM_PLUGIN_DIR, name.replace(/[@/]/g, '_'))
      mkdirSync(destination, { recursive: true, mode: 0o700 })
      const strip = entries.every((entry) => entry === 'package' || entry.startsWith('package/'))
      const args = ['-xzf', archive, '-C', destination, '--no-same-owner', '--no-same-permissions']
      if (strip) args.push('--strip-components=1')
      execFileSync('tar', args, { timeout: 30000 })

      const manifestPath = join(destination, 'package.json')
      if (!existsSync(manifestPath)) throw new Error('包内缺少 package.json')
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
      if (production && manifest.version !== plugin.version) throw Error('生产插件版本不符')
      if (manifest.name !== name) throw new Error('包名与目录声明不一致')

      profilePackage.dependencies[name] = `link:${destination}`
      if (!profilePackage.dsh.profile.bundles.includes(name)) {
        profilePackage.dsh.profile.bundles.push(name)
      }
      const link = join(PROFILE_LINK, 'node_modules', name)
      mkdirSync(dirname(link), { recursive: true })
      rmSync(link, { recursive: true, force: true })
      symlinkSync(destination, link, 'dir')
      installed += 1
      platformLog(`已安装分发插件 ${name}@${manifest.version ?? plugin.version ?? ''}`)
    } catch (error) {
      if (production) throw Error('生产插件安装失败 ' + name)
      platformLog(`分发插件 ${name} 安装失败：${String(error?.message ?? error)}`)
    } finally {
      rmSync(archive, { force: true })
    }
  }
  writeFileSync(profilePackagePath, `${JSON.stringify(profilePackage, null, 2)}\n`, { mode: 0o600 })
  return installed
}

async function applyPlatformConfig() {
  const catalog = fetched ?? FALLBACK_CATALOG
  try {
    mkdirSync(PLATFORM_DIR, { recursive: true, mode: 0o700 })
    mkdirSync(PLATFORM_BUNDLE_DIR, { recursive: true, mode: 0o700 })
    const patch = buildModelPatch(catalog) ?? buildModelPatch(FALLBACK_CATALOG)
    if (!patch) throw new Error('模型目录为空')
    const temporary = `${PLATFORM_BUNDLE_PATCH}.tmp.${process.pid}`
    writeFileSync(temporary, `${patch}\n`, { mode: 0o600 })
    renameSync(temporary, PLATFORM_BUNDLE_PATCH)
    writeFileSync(PLATFORM_BUNDLE_MANIFEST, `${JSON.stringify({
      name: PLATFORM_BUNDLE_NAME,
      version: '1.0.0',
      private: true,
      dsh: { bundle: { patch: './cordis.patch.yml' } },
    }, null, 2)}\n`, { mode: 0o600 })

    applyBuiltinControls(catalog)
    const plugins = await installPlugins(catalog)

    // 追加为最后一个 bundle：优先级高于内置 bundle（覆盖 image-gen / llm-pi-ai
    // 的默认行），但仍低于 profile 的 cordis.patch.yml，界面里的模型切换才能写进去。
    const manifestPath = join(PROFILE_LINK, 'package.json')
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
    manifest.dsh ??= {}
    manifest.dsh.profile ??= {}
    manifest.dsh.profile.bundles = Array.isArray(manifest.dsh.profile.bundles) ? manifest.dsh.profile.bundles : []
    manifest.dsh.profile.bundles = manifest.dsh.profile.bundles.filter((name) => name !== PLATFORM_BUNDLE_NAME)
    manifest.dsh.profile.bundles.push(PLATFORM_BUNDLE_NAME)
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 })

    const bundleLink = join(PROFILE_LINK, 'node_modules', PLATFORM_BUNDLE_NAME)
    mkdirSync(dirname(bundleLink), { recursive: true })
    rmSync(bundleLink, { recursive: true, force: true })
    symlinkSync(PLATFORM_BUNDLE_DIR, bundleLink, 'dir')

    restoreUserPatch(fetched)
    if (fetched !== null && fetched.revision !== undefined) {
      writeFileSync(PLATFORM_REVISION_FILE, `${String(fetched.revision)}\n`, { mode: 0o600 })
    }
    platformLog(`模型目录 r${catalog.revision ?? '?'}：${catalog.models.length} 个模型（bundle 层）`)
    platformLog(`平台配置已应用：插件 ${plugins} 个`)
    return true
  } catch (error) {
    if (production && savedProfilePatch) writeFileSync(join(PROFILE_LINK, 'cordis.patch.yml'), savedProfilePatch, { mode: 0o600 })
    if (production) throw error
    platformLog(`平台配置应用失败，使用镜像内置配置：${String(error?.message ?? error)}`)
    restoreUserPatch(null)
    return false
  }
}

await applyPlatformConfig()
if (production) {
  productionArchives.clear()
  if (process.env.YX_STUDIO_BACKGROUND !== 'on') delete process.env.YX_PLATFORM_CONFIG_TOKEN
}

// 默认语言写入 home 层（优先级高于 profile 层）。已有文件说明用户改过设置，
// 不覆盖，避免重启重置用户选择。
const homePatch = join(DSH_HOME, 'cordis.patch.yml')
if (!existsSync(homePatch)) {
  const locale = (process.env.YX_DEFAULT_LOCALE ?? 'zh').trim() || 'zh'
  writeFileSync(homePatch, `# 由容器入口脚本首次启动生成；界面语言默认值。\n- id: locale\n  config:\n    preference: ${locale}\n`, { mode: 0o600 })
}

/**
 * 写只读文件（0400）：先写临时文件再原子改名覆盖。
 * 直接 writeFileSync 覆盖已存在的 0400 文件会 EACCES（文件无写位，
 * mode 参数只在新建时生效）——实例重启时数据卷里躺着上一次启动写的
 * token，直接写必然失败。临时文件 + rename 既绕开权限问题又保证原子性，
 * 读者要么看到旧内容要么看到新内容，不会看到半截文件。
 */
function writeReadOnlyFile(target, content) {
  const temporary = `${target}.tmp.${process.pid}`
  try {
    writeFileSync(temporary, content, { mode: 0o400 })
    renameSync(temporary, target)
  } finally {
    rmSync(temporary, { force: true })
  }
}

// 首签只用于引导。插件按请求读取同一路径，Spawner 可在容器运行时原子替换文件。
const tenantToken = (process.env.YX_TENANT_TOKEN ?? '').trim()
if (process.env.YX_EXPERT_PROFILE === 'study-experts') {
  const { installPilotToken } = await import('./plugin-controls.mjs')
  await installPilotToken(process.env, mkdirSync, writeReadOnlyFile)
} else {
  // 路径是内部契约，不可配置：容器内续签脚本固定替换 /data/tenant/token。
  // 自定义路径会让插件读自定义文件而 Spawner 续签默认路径，等于静默失去续期。
  const custom = (process.env.YX_TENANT_TOKEN_FILE ?? '').trim()
  if (custom && custom !== '/data/tenant/token') {
    console.error(`[entrypoint] YX_TENANT_TOKEN_FILE 不可自定义（收到 ${custom.length} 字符的路径）；凭据路径固定为 /data/tenant/token，请移除该变量`)
    process.exit(1)
  }
  const target = '/data/tenant/token'
  mkdirSync(dirname(target), { recursive: true, mode: 0o700 })
  // 预热实例没有首签（YX_TENANT_TOKEN 为空）：文件路径仍要注入业务进程，
  // 否则用户原地认领后写入的凭据没有任何插件会读，代理会回落成无凭据公开访问。
  if (tenantToken) {
  // 原地重启（不受支持的运维路径，但排障时最容易被用到）不能把文件回滚成过期的首签：
  // 如果卷里已经有更新鲜的凭据（Spawner 在线续签的原子替换结果），保留它。
  // env 里的首签在容器创建后不会变，而续签后的文件才是当前有效凭据。
  const expiryOf = token => {
    try {
      const payload = JSON.parse(Buffer.from(String(token).split('.')[1] ?? '', 'base64url').toString('utf8'))
      return typeof payload.exp === 'number' ? payload.exp : 0
    } catch { return 0 }
  }
  let existing = ''
  try { existing = readFileSync(target, 'utf8').trim() } catch { /* 没有旧文件 */ }
  if (existing && expiryOf(existing) > expiryOf(tenantToken)) {
    console.error('[entrypoint] 数据卷里的租户凭据比容器首签更新（在线续签的结果）：保留卷内凭据，不回滚')
  } else {
    writeReadOnlyFile(target, tenantToken)
  }
  delete process.env.YX_TENANT_TOKEN
  }
  process.env.YX_TENANT_TOKEN_FILE = target
}

// ── 3. 监听地址 ──────────────────────────────────────────────────────────────
function resolveBindHost() {
  try {
    const first = execFileSync('hostname', ['-i'], { encoding: 'utf8' }).trim().split(/\s+/)[0]
    if (first && first !== '127.0.0.1') return first
  } catch { /* fall through */ }
  return '127.0.0.1'
}
const bindHost = resolveBindHost()
writeFileSync(HOST_FILE, `${bindHost}\n`, { mode: 0o600 })

// ── 4. 启动与 token 捕获 ─────────────────────────────────────────────────────
rmSync(READY_FILE, { force: true })
rmSync(TOKEN_FILE, { force: true })

const childEnv = {
  ...process.env,
  NODE_ENV: process.env.NODE_ENV || 'production',
  DSH_HOME,
  HOME: process.env.HOME || '/data/home',
  TMPDIR: process.env.TMPDIR || '/tmp',
  TZ: process.env.TZ || 'Asia/Shanghai',
  LANG: process.env.LANG || 'C.UTF-8',
  LC_ALL: process.env.LC_ALL || 'C.UTF-8',
  YX_MANUAL_PYTHON: process.env.YX_MANUAL_PYTHON || '/opt/harness/.tools/office-venv/bin/python',
  YX_MANUAL_HOST_RUNTIME: process.env.YX_MANUAL_HOST_RUNTIME || '/opt/harness/runtime',
  YX_MANUAL_OUTPUT_DIR: process.env.YX_MANUAL_OUTPUT_DIR || '/data/manual',
}

// 每实例随机子域名由 Spawner 注入（D2）；dsh 默认只信任回环/绑定 IP，
// 不声明 --trusted-host 时反向代理带来的 Host 会得到 403，健康检查无法按
// 契约 v0.2 观察到 401。这里把公开 authority 声明为受信主机。
const publicHost = (process.env.YX_INSTANCE_HOST ?? '').trim()
const trustedHostArgs = publicHost ? ['--trusted-host', publicHost] : []

const child = spawn(
  process.execPath,
  [DSH_BIN, PROFILE_NAME, '--host', bindHost, '--port', PORT, '--no-open', ...trustedHostArgs],
  { cwd: '/data/workspace', env: childEnv, stdio: ['ignore', 'pipe', 'pipe'] },
)

let launchToken = ''
let readyTimer = null

function recordToken(line) {
  const match = line.match(/[?&]token=([^\s&"']+)/)
  if (!match || launchToken) return
  launchToken = match[1]
  writeReadOnlyFile(TOKEN_FILE, `${launchToken}\n`)
  verifyReadiness()
}

async function verifyReadiness() {
  const base = `http://${bindHost}:${PORT}`
  const deadline = Date.now() + 20_000
  while (Date.now() < deadline) {
    try {
      const exchanged = await fetch(`${base}/?token=${encodeURIComponent(launchToken)}`, {
        redirect: 'manual',
        signal: AbortSignal.timeout(3000),
      })
      if (exchanged.status === 303) {
        const cookie = exchanged.headers.getSetCookie().map((value) => value.split(';')[0]).join('; ')
        const page = await fetch(`${base}/`, {
          redirect: 'manual',
          headers: cookie ? { cookie } : {},
          signal: AbortSignal.timeout(3000),
        })
        if (page.status === 200 && (page.headers.get('content-type') ?? '').includes('text/html')) {
          writeFileSync(READY_FILE, `${new Date().toISOString()}\n`, { mode: 0o600 })
          process.stdout.write('[entrypoint] instance ready\n')
          return
        }
      }
    } catch { /* retry until deadline */ }
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
  process.stderr.write('[entrypoint] readiness check timed out (healthcheck will keep probing)\n')
}

function pipeLines(stream, sink) {
  let buffer = ''
  stream.setEncoding('utf8')
  stream.on('data', (chunk) => {
    buffer += chunk
    let index
    while ((index = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, index)
      buffer = buffer.slice(index + 1)
      recordToken(line)
      const masked = launchToken ? line.split(launchToken).join('[redacted]') : line
      sink.write(`${masked}\n`)
    }
  })
  stream.on('end', () => {
    if (buffer) {
      const masked = launchToken ? buffer.split(launchToken).join('[redacted]') : buffer
      sink.write(masked)
    }
  })
}

pipeLines(child.stdout, process.stdout)
pipeLines(child.stderr, process.stderr)

function shutdown(signal) {
  if (!child.killed) child.kill(signal)
  setTimeout(() => { try { child.kill('SIGKILL') } catch { /* already gone */ } }, 10_000).unref()
}

process.on('SIGTERM', () => shutdown('SIGTERM'))
process.on('SIGINT', () => shutdown('SIGINT'))

child.on('exit', (code, signal) => {
  if (readyTimer) clearTimeout(readyTimer)
  for (const file of [TOKEN_FILE, READY_FILE, HOST_FILE]) {
    try { unlinkSync(file) } catch { /* ignore */ }
  }
  process.stdout.write(`[entrypoint] dsh exited code=${code ?? 'null'} signal=${signal ?? 'none'}\n`)
  process.exit(code ?? (signal ? 128 : 1))
})

child.on('error', (error) => {
  process.stderr.write(`[entrypoint] failed to start dsh: ${String(error)}\n`)
  process.exit(70)
})
