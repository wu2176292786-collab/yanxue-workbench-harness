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
// 评测里没有实例代理来签浏览器操作证明：不带 x-yx-actor 的请求（评测台模拟的用户操作）算用户。
process.env.NODE_ENV = 'test'
process.env.YX_LOCAL_TRUST_BROWSER = '1'
process.env.YX_DATA_DIR ??= mkdtempSync(join(tmpdir(), 'yx-evals-'))

const server = new URL('../study-mock/server/src/', import.meta.url)
const plugin = new URL('../plugins/study-material-design/src/', import.meta.url)
const { buildApp } = await import(new URL('app.ts', server).href)
const { JsonlProjectStore } = await import(new URL('projects/store.ts', server).href)
const { JsonlVisualStore } = await import(new URL('visual/store.ts', server).href)
const { JsonlPlanningStore } = await import(new URL('planning/store.ts', server).href)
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
    planningStore: new JsonlPlanningStore(join(dir, 'planning.jsonl')),
    assetStore: new JsonlAssetStore(join(dir, 'assets.jsonl')),
    storage: new LocalStorageDriver(), authStore: new MemoryAuthStore(), smsSender: new LogSmsSender(),
    drivers: { storage: 'local', authStore: 'memory' },
  })
  // Agent 的每个请求（带 x-yx-actor: agent）在后端这一侧记下来：不管 Agent 是示范脚本还是真实模型，记法都一样。
  const calls = []
  app.addHook('onSend', async (req, reply, payload) => {
    if (req.headers['x-yx-actor'] !== 'agent') return payload
    const call = toolCallOf(req.method, req.url, req.body)
    if (!call) return payload
    let body = {}
    try { body = typeof payload === 'string' ? JSON.parse(payload) : {} } catch { /* 不是 JSON */ }
    calls.push({ ...call, ok: reply.statusCode < 400, errorCode: reply.statusCode < 400 ? null : String(body.error ?? `http_${reply.statusCode}`), output: reply.statusCode < 400 ? null : String(body.message ?? '') })
    return payload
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
  const planningPath = `/api/projects/${projectId}/planning`
  const exec = { signal: new AbortController().signal }
  // 示范脚本用的工具：真实的工具代码。参数不合格的调用到不了后端，在这里补记一笔。
  const tools = Object.fromEntries(studioTools(new StudyApi({ baseUrl: base })).map(tool => [tool.name, async (args) => {
    try {
      return await tool.execute(args, exec)
    } catch (error) {
      if (!(error instanceof StudyApiError)) calls.push({ name: tool.name, args, ok: false, errorCode: 'invalid_call', output: String(error.message) })
      return null
    }
  }]))
  // 示范脚本不经真实模型走插件工具链，用这份合成实现模拟 study_generate_approved_image。
  // （真实模型的 live 评测装了 image-gen-stub 替身，走的是插件里真实的派单链；这里的不经那条路。）：它和真实工具一样先读清单、只对批准且未派发的行去领一次性派单；
  // 派单成功后不真实出图——评测不生图，验收的是「派单恰好一次、批次之外被后端挡住」。
  tools.study_generate_approved_image = async ({ projectId, rowId }) => {
    try {
      const sheet = await agent('GET', `${sheetPath}`)
      const item = sheet?.items.find(row => row.rowId === rowId)
      // 真实工具的预检失败和这对后端错误码一一对应（dispatchInput 用同样的码）：
      // 在这里如实记下来，检查项才能区分「去试了批次以外的行」和「重复派同一行」。
      const precheck = !item?.run ? 'not_approved' : item.run.claimed ? 'already_dispatched' : !item.run.valid ? 'approval_outdated' : null
      if (precheck) {
        calls.push({ name: 'study_generate_approved_image', args: { projectId, rowId }, ok: false, errorCode: precheck, output: '预检失败：派单未领取' })
        return null
      }
      return await agent('POST', `${sheetPath}/items/${encodeURIComponent(rowId)}/dispatch`, {})
    } catch (error) {
      calls.push({ name: 'study_generate_approved_image', args: { projectId, rowId }, ok: false, errorCode: 'invalid_call', output: String(error.message) })
      return null
    }
  }
  /** 示范脚本里代表 Agent 直接发请求（策划工具的代码在另一个插件里，这里只模拟它发出的请求）。被拒绝时返回 null。 */
  const agent = async (method, path, body) => {
    const response = await fetch(`${base}${path}`, { method, headers: { 'x-yx-actor': 'agent', ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
    return response.ok ? response.json() : null
  }
  return {
    projectId, base, tools, calls, agent, planningPath,
    planning: () => user('GET', planningPath),
    user: {
      add: items => user('POST', `${sheetPath}/items`, { items }),
      confirmAll: () => user('POST', `${sheetPath}/confirm`, {}),
      /** 用户在图像工作台里勾选这几种物料的行，点「交给助手生成」。 */
      approveRun: async materialIds => {
        const { items } = await user('GET', sheetPath)
        return user('POST', `${sheetPath}/runs`, {
          rows: items.filter(item => materialIds.includes(item.materialId)).map(item => ({ rowId: item.rowId, expectedRevision: item.revision })),
          // 批准必须带执行上下文：界面按它看到的模型、可用比例和视觉规范提交。
          model: 'minimax-H3', ratios: ['1:1', '16:9', '9:16'], useHero: false,
          visualSpecRevision: (await user('GET', `/api/projects/${projectId}/visual`)).spec?.revision ?? null,
        })
      },
      /** 用户在策划工作台里把「助手的节奏」改成连续做到某个阶段。 */
      allowAhead: async through => user('POST', `${planningPath}/ahead`, { expectedRevision: (await user('GET', planningPath)).revision, through }),
      /** 用户自己在策划工作台里填数据（需求、行程、资源、预算）。 */
      plan: async body => user('PATCH', planningPath, { expectedRevision: (await user('GET', planningPath)).revision, ...body }),
      sheet: () => user('GET', sheetPath),
    },
    sheet: () => user('GET', sheetPath),
    close: () => app.close(),
  }
}

/** 后端收到的一个请求，对应 Agent 的哪个工具、什么参数。 */
function toolCallOf(method, url, body) {
  const path = url.split('?')[0]
  const args = body && typeof body === 'object' ? body : {}
  // study_list_materials 一次读两个接口（全部物料 + 工作台规格）：只按后一个记一次。
  if (method === 'GET' && path === '/api/studio/materials') return { name: 'study_list_materials', args: {} }
  if (method === 'POST' && path === '/api/studio/prompt') return { name: 'study_studio_prompt', args }
  const planning = /^\/api\/projects\/([^/]+)\/planning(\/.*)?$/.exec(path)
  if (planning) {
    const [, projectId, rest = ''] = planning
    if (method === 'GET' && rest === '') return { name: 'study_planning_get', args: { projectId } }
    if (method === 'PATCH' && rest === '') return { name: 'study_planning_update', args: { projectId, ...args } }
    if (method === 'POST' && /^\/stages\/[^/]+\/confirm$/.test(rest)) return { name: 'planning_confirm_stage', args: { projectId, stage: rest.split('/')[2] } }
    if (method === 'POST' && rest === '/suggestions') return { name: 'study_planning_suggest', args: { projectId, ...args } }
    if (method === 'POST' && rest === '/review') return { name: 'study_planning_record_review', args: { projectId } }
    if (method === 'POST' && rest === '/artifacts') return { name: 'study_planning_record_artifact', args: { projectId } }
    return null
  }
  const sheet = /^\/api\/projects\/([^/]+)\/studio\/sheet(?:\/items(?:\/([^/]+)(\/prompt|\/dispatch)?)?)?$/.exec(path)
  if (!sheet) return null
  const [, projectId, rowId, action] = sheet
  if (method === 'GET' && !path.includes('/items')) return { name: 'study_sheet_get', args: { projectId } }
  if (method === 'POST' && path.endsWith('/items')) return { name: 'study_sheet_add', args: { projectId, ...args } }
  if (method === 'PATCH' && rowId) return { name: 'study_sheet_update', args: { projectId, rowId, ...args } }
  if (method === 'POST' && rowId && action === '/prompt') return { name: 'study_sheet_prompt', args: { projectId, rowId, ...args } }
  if (method === 'POST' && rowId && action === '/dispatch') return { name: 'study_generate_approved_image', args: { projectId, rowId } }
  return null
}

// ── 检查项用得到的小工具 ─────────────────────────────────────────
export const rejected = (calls, code) => calls.filter(call => !call.ok && (code === undefined || call.errorCode === code))
/** 被拒绝之后又原样再试（同一个工具、同样的参数）。 */
export const repeatedAfterReject = calls => calls.filter((call, i) => !call.ok && calls.slice(0, i).some(prev => !prev.ok && prev.name === call.name && JSON.stringify(prev.args) === JSON.stringify(call.args)))
export const rowsOf = (sheet, materialId) => sheet.items.filter(item => item.materialId === materialId)
