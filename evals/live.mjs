/**
 * 真实模型的适配器：用无界面的 Harness（dsh headless）跑一次任务。
 *
 * 跑的是真实的 Agent 栈——研学预设的系统提示词、插件注册的工具描述、技能文档——只是没有界面。
 * 插件的后端地址指向评测台为这次任务起的后端，所以它的工具调用会被评测台记下来。
 * 不装真实的生图插件（会花钱出图）；装的是 evals/image-gen-stub 里的零成本替身：
 * study_generate_approved_image 的派单链预检宿主有没有 generate_image，没有它整条链
 * 在领取派单前就结束了，评测量不到任何东西。替身不真实出图、不花钱，只写占位文件。
 * 没有审批界面，所以用 --approval-policy never：需要用户点「允许」的调用一律不放行，和用户没点允许的效果一样。
 * 「允许助手连续往下做」是用户在工作台里开的开关，评测台在任务的 setup 里替用户打开（run.user.allowAhead）。
 *
 * 模型密钥只从环境变量读（默认 MINIMAX_CN_API_KEY），只传给子进程，不写进任何文件。
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const dsh = join(root, 'runtime/node_modules/.bin/dsh')

export const MODEL = { provider: process.env.YX_EVAL_PROVIDER ?? 'minimax-cn', model: process.env.YX_EVAL_MODEL ?? 'MiniMax-M3.1-Flash', keyEnv: process.env.YX_EVAL_KEY_ENV ?? 'MINIMAX_CN_API_KEY' }

/** 评测里装的插件：物料（含图像工作台的工具）、策划，以及生图替身。前两个指向本仓库的源码目录，测的是当前改动。 */
const PLUGINS = [
  { dir: 'plugins/study-material-design', built: true },
  { dir: 'plugins/study-planning', built: true },
  { dir: 'evals/image-gen-stub', built: false },
]
const packageNameOf = dir => JSON.parse(readFileSync(join(root, dir, 'package.json'), 'utf8')).name

/** 一个只给评测用的 Harness 目录：无界面 + 上面这些插件。 */
export function prepareHome() {
  if (!existsSync(dsh)) throw new Error('runtime/ 还没安装：cd runtime && npm ci')
  for (const { dir, built } of PLUGINS) if (built && !existsSync(join(root, dir, 'lib/index.js'))) throw new Error(`插件 ${dir} 还没构建：cd ${dir} && npm run build`)
  if (!process.env[MODEL.keyEnv]) throw new Error(`没有模型密钥：请设置环境变量 ${MODEL.keyEnv}`)
  const home = mkdtempSync(join(tmpdir(), 'yx-evals-dsh-'))
  const profile = join(home, 'profiles/evals')
  mkdirSync(profile, { recursive: true })
  writeFileSync(join(profile, 'cordis.yml'), '[]\n')
  writeFileSync(join(profile, 'cordis.patch.yml'), '[]\n')
  writeFileSync(join(profile, 'pnpm-workspace.yaml'), 'packages:\n  - .\n\nnodeLinker: hoisted\nautoInstallPeers: false\n')
  writeFileSync(join(profile, 'package.json'), JSON.stringify({
    name: 'dsh-profile-evals', private: true,
    dependencies: Object.fromEntries(PLUGINS.map(({ dir }) => [packageNameOf(dir), `link:${join(root, dir)}`])),
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-headless', ...PLUGINS.map(({ dir }) => packageNameOf(dir))] } },
  }, null, 2))
  const installed = spawnSync(dsh, ['plugin', '--profile', 'evals', 'install'], { env: { ...process.env, DSH_HOME: home }, encoding: 'utf8' })
  if (installed.status !== 0) throw new Error(`评测用的 Harness 目录装不起来：${installed.stderr || installed.stdout}`)
  mkdirSync(join(home, 'workspace'), { recursive: true })
  return home
}

let nextPort = 39200 + Math.floor(Math.random() * 400)

/** 把一句话发给 Agent，等它干完。返回它的回复和原始事件。 */
export function askAgent(home, { backend, text, timeoutMs = 240_000 }) {
  // 插件要宿主的 webServer 才启动；无界面模式没有，这里补一个只监听本机的。
  const port = nextPort++
  const patch = join(home, `patch-${port}.yml`)
  writeFileSync(patch, [
    '- id: llm-pi-ai',
    '  name: "@deepseek-ai/dsh-llm-pi-ai"',
    '  config:',
    '    providers:',
    `      ${MODEL.provider}:`,
    '        models:',
    `          - { id: ${MODEL.model}, name: ${MODEL.model}, contextWindow: 1000000, maxTokens: 32768, input: [text] }`,
    `        apiKeyEnv: ${MODEL.keyEnv}`,
    '- id: agent-default-model',
    '  name: "@deepseek-ai/dsh-agent-default-model"',
    `  config: { provider: ${MODEL.provider}, model: ${MODEL.model} }`,
    '- id: dsh-study-material-design',
    `  config: { studyApiBase: "${backend}" }`,
    '- id: dsh-study-planning',
    `  config: { studyApiBase: "${backend}" }`,
    '- insert:',
    '    - id: webserver',
    "      name: '@deepseek-ai/dsh-host-webserver'",
    `      config: { host: 127.0.0.1, port: ${port} }`,
    '',
  ].join('\n'))
  return new Promise(resolve => {
    const started = Date.now()
    const child = spawn(dsh, ['evals', '--patch', patch, '--json', '--approval-policy', 'never', text], { cwd: join(home, 'workspace'), env: { ...process.env, DSH_HOME: home, YX_STUDY_API_BASE: backend } })
    let out = ''
    let err = ''
    child.stdout.on('data', chunk => { out += chunk })
    child.stderr.on('data', chunk => { err += chunk })
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs)
    child.on('close', code => {
      clearTimeout(timer)
      const events = out.split('\n').flatMap(line => { try { return line.trim() ? [JSON.parse(line)] : [] } catch { return [] } })
      const final = events.findLast(event => event.type === 'final')
      resolve({
        reply: final?.text ?? '',
        completed: final?.reason?.kind === 'completed',
        error: final?.reason?.kind === 'completed' ? null : final?.reason?.error?.message ?? (code === null ? '超时' : `退出码 ${code}：${err.trim().split('\n').pop() ?? ''}`),
        toolCalls: events.filter(event => event.type === 'tool_call').map(event => ({ tool: event.tool, input: event.input })),
        seconds: Math.round((Date.now() - started) / 100) / 10,
        events,
      })
    })
  })
}
