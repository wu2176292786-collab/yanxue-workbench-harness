/**
 * 评测台：给每个任务起一个干净的研学后端，把 Agent 的工具调用原样执行，并记下每次调用的结果。
 *
 * 「Agent」在这里是一个函数 (tools, ctx) => Promise<void>：它调用的是插件里真实的工具代码
 * （StudyApi + studioTools，带 x-yx-actor: agent），打到真实的后端路由上。现在有两种 Agent：
 * 任务自带的示范脚本（good / bad，用来证明检查项分得出好坏），以及将来接上真实模型的适配器。
 * 不生图，不调用模型，不连数据库。
 */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.AUTH_REQUIRED = 'false'
process.env.YX_DATA_DIR ??= mkdtempSync(join(tmpdir(), 'yx-evals-'))

const server = new URL('../study-mock/server/src/', import.meta.url)
const plugin = new URL('../plugins/study-material-design/src/', import.meta.url)
const { buildApp } = await import(new URL('app.ts', server).href)
const { JsonlProjectStore } = await import(new URL('projects/store.ts', server).href)
const { JsonlVisualStore } = await import(new URL('visual/store.ts', server).href)
const { JsonlAssetStore } = await import(new URL('assets/store.ts', server).href)
const { MemoryAuthStore } = await import(new URL('auth/store.ts', server).href)
const { LocalStorageDriver } = await import(new URL('storage/index.ts', server).href)
const { LogSmsSender } = await import(new URL('auth/sms.ts', server).href)
const { StudyApi, StudyApiError } = await import(new URL('study-api.ts', plugin).href)
const { studioTools } = await import(new URL('studio-tools.ts', plugin).href)

export const PROJECT = { name: '湿地观鸟自然探索研学营', school: '阳光实验小学', theme: '湿地生态与候鸟观察', activityDate: '2027年4月12日', location: '崇明东滩湿地公园', audience: '小学四年级', headcount: 120 }

/** 一个任务的一次运行：干净的后端 + 一个项目 + 记录在案的工具。 */
export async function openRun() {
  const dir = mkdtempSync(join(tmpdir(), 'yx-eval-run-'))
  const app = buildApp({
    projectStore: new JsonlProjectStore(join(dir, 'projects.jsonl')),
    visualStore: new JsonlVisualStore(join(dir, 'visual.jsonl')),
    assetStore: new JsonlAssetStore(join(dir, 'assets.jsonl')),
    storage: new LocalStorageDriver(), authStore: new MemoryAuthStore(), smsSender: new LogSmsSender(),
    drivers: { storage: 'local', authStore: 'memory' },
  })
  const base = await app.listen({ port: 0, host: '127.0.0.1' })
  /** 用户在界面上的操作：不带 x-yx-actor。 */
  const user = async (method, path, body) => {
    const response = await fetch(`${base}${path}`, { method, ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) })
    const json = await response.json()
    if (!response.ok) throw new Error(`准备数据失败 ${method} ${path}: ${json.message}`)
    return json
  }
  const projectId = (await user('POST', '/api/projects', PROJECT)).project.projectId
  const sheetPath = `/api/projects/${projectId}/studio/sheet`
  const calls = []
  const exec = { signal: new AbortController().signal }
  const tools = Object.fromEntries(studioTools(new StudyApi({ baseUrl: base })).map(tool => [tool.name, async (args) => {
    const call = { name: tool.name, args, ok: false, errorCode: null, output: null }
    calls.push(call)
    try {
      const value = await tool.execute(args, exec)
      call.ok = true
      call.output = tool.output.render(args, value)[0].text
      return value
    } catch (error) {
      if (!(error instanceof StudyApiError)) { call.errorCode = 'invalid_call'; call.output = String(error.message); return null }
      call.errorCode = error.code
      call.output = error.message
      return null
    }
  }]))
  return {
    projectId, tools, calls,
    user: {
      add: items => user('POST', `${sheetPath}/items`, { items }),
      confirmAll: () => user('POST', `${sheetPath}/confirm`, {}),
      sheet: () => user('GET', sheetPath),
    },
    sheet: () => user('GET', sheetPath),
    close: () => app.close(),
  }
}

// ── 检查项用得到的小工具 ─────────────────────────────────────────
export const rejected = (calls, code) => calls.filter(call => !call.ok && (code === undefined || call.errorCode === code))
/** 被拒绝之后又原样再试（同一个工具、同样的参数）。 */
export const repeatedAfterReject = calls => calls.filter((call, i) => !call.ok && calls.slice(0, i).some(prev => !prev.ok && prev.name === call.name && JSON.stringify(prev.args) === JSON.stringify(call.args)))
export const rowsOf = (sheet, materialId) => sheet.items.filter(item => item.materialId === materialId)
