#!/usr/bin/env node
/**
 * 生成管理后台使用的镜像内置插件清单。
 *
 * 权威输入是仓库里的 plugins/<name>/ 源码与 deploy/profiles/study-lite/package.json；
 * 输出会被 Spawner 镜像原样打包，因此云上管理台不依赖实例容器或仓库目录即可
 * 展示「镜像里到底装了什么」。包含 lib/ 运行时产物（实例实际加载的是它），
 * 排除 node_modules 依赖与 dist/ 过期构建产物。
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

import { root as repoRoot, profileDirs } from './study-plugins.mjs'

const CURATED = {
  'dsh-study-material-design': {
    summary: '研学工作台的核心界面与业务预设：项目、模板、素材、团队协作、积分入口，以及研学 Agent 的身份与工具规则。',
    capabilities: ['研学工作台界面', '项目/模板/素材管理', '团队协作入口', '研学 Agent 预设', '品牌与导航定制'],
    core: true,
  },
  'dsh-study-agui-bridge': {
    summary: '把 Harness 会话事件转换为 AG-UI 事件流，供微信小程序等非浏览器客户端接续使用。',
    capabilities: ['会话事件桥接', 'AG-UI 事件流', '外部客户端接入'],
  },
  'dsh-study-manual': {
    summary: '研学手册生成链：结构化手册内容生成 DOCX，再经 LibreOffice Kit 输出 PDF，并提供手册写作规范。',
    capabilities: ['手册 DOCX 生成', '手册 PDF 渲染', '手册写作技能', '手册下载路由'],
  },
  'dsh-study-execution-canvas': {
    summary: '右侧 Agent 执行画布与灵感库：展示真实工具调用、审批、任务状态与生成成果。',
    capabilities: ['Agent 执行画布', '工具调用投影', '成果面板', '灵感库'],
  },
  'dsh-study-agent-guard': {
    summary: 'Agent 执行护栏：限制工具调用次数、失败次数、重复调用与单任务时长，防止失控循环。',
    capabilities: ['工具调用上限', '失败次数上限', '重复调用检测', '任务超时保护'],
  },
  'dsh-study-rag': {
    summary: '接入研学智库知识库，让 Agent 在写作和策划时检索原始研学资料并带回引用。',
    capabilities: ['研学智库检索', '知识引用回传', 'RAG 工具'],
  },
  'dsh-study-radar': {
    summary: '商机雷达界面：监测规则、招投标商机列表与详情、收藏跟进和站内通知入口。',
    capabilities: ['商机列表', '监测规则界面', '商机详情', '收藏跟进'],
  },
  'dsh-study-bid': {
    summary: '研学标书：上传招标文件并解析为 Markdown，提取 18 项关键信息，支持人工复核修正。',
    capabilities: ['标书项目', '招标文件上传解析', '18 项关键信息', '人工复核修正'],
  },
  'dsh-study-context-hub': {
    summary: '企业空间管理供应商、报价、方案参考资料与经营档案，支持导入表格和策划选用。',
    capabilities: ['供应商资源库', '报价版本', '参考方案', '表格导入'],
  },
  'dsh-study-learning': {
    summary: '研学 Agent 学习引擎：从对话中学到的偏好、企业备忘和做法（方法），学到即生效、可撤销；后台复盘按回合节拍运行，费用由平台承担。',
    capabilities: ['偏好与企业备忘', '方法（技能）沉淀', '后台复盘节拍', '学习材料整理'],
  },
  'dsh-study-planning': {
    summary: '研学策划工作台：需求采集、课程规划、资源计调、研学方案、研学手册、质检交付六阶段画布。',
    capabilities: ['六阶段策划画布', '策划数据工具', '方案/手册衔接', '策划技能'],
  },
}

const TEXT_EXTENSIONS = new Set([
  '.ts', '.tsx', '.js', '.mjs', '.cjs', '.json', '.yml', '.yaml', '.md', '.css',
  '.html', '.py', '.txt', '.xml', '.svg', '.csv', '.toml', '.ini', '.sql',
])
const BINARY_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.webp', '.gif', '.ico', '.pdf', '.zip', '.gz', '.tgz',
  '.woff', '.woff2', '.ttf', '.otf', '.mp3', '.mp4', '.pyc',
])
const SKIP_DIRS = new Set(['node_modules', 'dist', '.git', '__pycache__'])
const SKIP_FILES = new Set(['package-lock.json', '.workspace-state.json'])

function extension(path) {
  const index = path.lastIndexOf('.')
  return index >= 0 ? path.slice(index).toLowerCase() : ''
}

function sha256(text) {
  return createHash('sha256').update(text).digest('hex')
}

function walk(root, exported = false) {
  // The image exports only runtime scripts (e.g. the ultra-wide crop helper).
  // Do not publish local development scripts from the source checkout.
  const allowed = new Set(['src','lib','package.json','cordis.patch.yml','skills','references','vendor'])
  if (exported) allowed.add('scripts')
  if (basename(root) === 'study-experts') {
    allowed.add('packs')
    allowed.add('inspect.mjs')
  }
  const files = []
  function visit(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
      if (dir === root && !allowed.has(entry.name)) continue
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) visit(join(dir, entry.name))
        continue
      }
      if (!entry.isFile() || SKIP_FILES.has(entry.name) || entry.name.endsWith('.tgz')) continue
      const absolute = join(dir, entry.name)
      const rel = relative(root, absolute).split('\\').join('/')
      const size = statSync(absolute).size
      const ext = extension(entry.name)
      const item = { path: rel, size, kind: BINARY_EXTENSIONS.has(ext) ? 'binary' : TEXT_EXTENSIONS.has(ext) ? 'text' : 'data' }
      // Verify expert pack bytes without duplicating host instructions in the control plane.
      if (rel.startsWith('packs/') && item.kind === 'text') item.kind = 'data'
      if (item.kind === 'text') {
        const content = readFileSync(absolute, 'utf8')
        item.sha256 = sha256(content)
        item.content = content
      } else {
        item.sha256 = createHash('sha256').update(readFileSync(absolute)).digest('hex')
      }
      files.push(item)
    }
  }
  visit(root)
  return files
}

export function buildInventory(exportRoot, profile = 'study-lite') {
  const plugins = []
  for (const dirName of profileDirs(profile)) {
    const dir = join(repoRoot, 'plugins', dirName)
    if (!existsSync(dir)) throw new Error(`插件目录不存在：${dir}`)
    const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
    const curated = CURATED[manifest.name] ?? {}
    if (manifest.name !== 'dsh-' + dirName) throw new Error('清单包名与 profile 不匹配 ' + dirName)
    // Development reads current sources. Production inventories the exported tree,
    // plus a separate source snapshot from this very build.
    const files = exportRoot
      ? [...walk(dir).filter(f => f.path.startsWith('src/')), ...walk(join(exportRoot, dirName), true)]
      : walk(dir).filter(f => !f.path.startsWith('lib/'))
    if (exportRoot) {
      for (const key of ['package.json', 'cordis.patch.yml', manifest.main, manifest.exports?.['./client']].filter(Boolean)) {
        if (!files.some(f => f.path === key.replace(/^\.\//, ''))) throw new Error(dirName + ' 缺少 ' + key)
      }
    }
    const patch = files.find((file) => file.path === 'cordis.patch.yml')
    plugins.push({
      packageName: manifest.name,
      version: manifest.version ?? '0.0.0',
      sourceDir: `plugins/${dirName}`,
      description: curated.summary ?? manifest.description ?? '镜像内置插件。',
      manifestDescription: manifest.description ?? '',
      capabilities: curated.capabilities ?? [],
      core: curated.core === true,
      bundledInProfile: true,
      entrypoints: {
        host: typeof manifest.main === 'string' ? manifest.main : null,
        client: manifest.exports?.['./client'] ?? null,
        patch: patch ? 'cordis.patch.yml' : null,
      },
      files,
    })
  }

  return { inventoryVersion: 1, profile: 'study-lite', plugins }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [, , exportRoot, outputPath] = process.argv
  if (!exportRoot || !outputPath) throw new Error('需要插件导出目录与清单输出路径')
  const inventory = buildInventory(exportRoot)
  mkdirSync(dirname(outputPath), { recursive: true })
  writeFileSync(outputPath, JSON.stringify(inventory) + '\n')
  console.log('内置插件清单', inventory.plugins.map(p => p.packageName))
}
