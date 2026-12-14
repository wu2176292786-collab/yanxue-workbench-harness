/**
 * 真实模型的适配器：用无界面的 Harness（dsh headless）跑一次任务。
 *
 * 跑的是真实的 Agent 栈——研学预设的系统提示词、插件注册的工具描述、技能文档——只是没有界面。
 * 插件的后端地址指向评测台为这次任务起的后端，所以它的工具调用会被评测台记下来。
 * 不装生图插件：这里的 Agent 没有 generate_image，花不了生图的钱。
 * 没有审批界面，所以用 --approval-policy never，策划插件用 confirmMode none：模型带了「用户同意」的标记就放行。
 * 也就是说评测测的是「模型会不会在不该申请的时候申请」，审批弹窗本身由插件的单元测试覆盖。
 *
 * 模型密钥只从环境变量读（默认 MINIMAX_CN_API_KEY），只传给子进程，不写进任何文件。
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const dsh = join(root, 'runtime/node_modules/.bin/dsh')

export const MODEL = { provider: process.env.YX_EVAL_PROVIDER ?? 'minimax-cn', model: process.env.YX_EVAL_MODEL ?? 'MiniMax-M3.1-Flash', keyEnv: process.env.YX_EVAL_KEY_ENV ?? 'MINIMAX_CN_API_KEY' }

/** 评测里装的研学插件：物料（含图像工作台的工具）和策划。都指向本仓库的源码目录，所以测的是当前改动。 */
const PLUGINS = ['study-material-design', 'study-planning']

/** 一个只给评测用的 Harness 目录：无界面 + 上面两个插件。 */
export function prepareHome() {
  if (!existsSync(dsh)) throw new Error('runtime/ 还没安装：cd runtime && npm ci')
  for (const name of PLUGINS) if (!existsSync(join(root, 'plugins', name, 'lib/index.js'))) throw new Error(`插件 ${name} 还没构建：cd plugins/${name} && npm run build`)
  if (!process.env[MODEL.keyEnv]) throw new Error(`没有模型密钥：请设置环境变量 ${MODEL.keyEnv}`)
  const home = mkdtempSync(join(tmpdir(), 'yx-evals-dsh-'))
  const profile = join(home, 'profiles/evals')
  mkdirSync(profile, { recursive: true })
  writeFileSync(join(profile, 'cordis.yml'), '[]\n')
  writeFileSync(join(profile, 'cordis.patch.yml'), '[]\n')
  writeFileSync(join(profile, 'pnpm-workspace.yaml'), 'packages:\n  - .\n\nnodeLinker: hoisted\nautoInstallPeers: false\n')
  writeFileSync(join(profile, 'package.json'), JSON.stringify({
    name: 'dsh-profile-evals', private: true,
    dependencies: Object.fromEntries(PLUGINS.map(name => [`dsh-${name}`, `link:${join(root, 'plugins', name)}`])),
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-headless', ...PLUGINS.map(name => `dsh-${name}`)] } },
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
    // 无界面模式没有审批弹窗：让策划插件按参数放行（confirmMode none），评测里看的是模型有没有去申请。
    '- id: dsh-study-planning',
    `  config: { studyApiBase: "${backend}", confirmMode: none }`,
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
