/**
 * 实景 PPT 工作区 Host 插件：让 Agent 在对话里直接驱动 PPT 工作区。
 *
 * 用户对工作台里说「帮我把这个项目的 PPT 做出来」，Agent 用这里的工具完成：
 * 生成整本文案 → 逐页配图（AI 生图计费/网络实景免费）→ 导出 PPTX。
 * 浏览器里「PPT工作台」界面和这里的工具操作的是同一份工作区数据
 * （平台侧 photo-deck 服务，按 租户×项目 隔离），所以对话里做的和界面上看到的互相可见。
 *
 * 身份与安全：实例用平台签发的租户 JWT 直连 photo-deck（HS256，sub=租户=账户边界），
 * 跨账户/跨项目在结构上不可能。工具本身不接触任何密钥，只是转发凭据。
 *
 * 费用纪律（与产品「批次批准」一致）：
 * - 文案生成是文本模型调用，成本极微，Agent 可主动执行
 * - AI 生图按张真实计费，每次调用前必须明确告知用户并得到同意；批量配图要一次报清总张数
 * - 网络实景图搜索/入库零费用，但实景适合知名地标，「学生做任务」的场景网上没有，得用 AI 生图
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { IncomingMessage, ServerResponse } from 'node:http'

import { z } from 'zod'
import { designRequest, foldEntry, messageText, patchPhoto, pending, validCount, hasPhoto } from '../entry.ts'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap { 'study-deck-entry': { kind: 'study-deck-entry' } }
}

export const name = 'dsh-study-photo-deck'
export const inject = ['tools', 'skills', 'webServer', 'sessionProjections']

export interface Config {
  /** photo-deck 工作区服务地址；不填用环境变量 YX_DECK_API_BASE，再不行用本机 4199。 */
  deckApiBase?: string
  fetchImpl?: typeof fetch
}

const pluginRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/**
 * 租户凭据解析——与 dsh-study-planning 同一套约定（Spawner 注入实例环境/卷文件）。
 * 拿不到只返回 null 而不抛错：预热实例阶段凭据未就位，插件激活失败一次就永远起不来。
 * 工具执行时再硬性要求——本地开发无凭据也能用（工作区本地模式不看身份）。
 */
export function resolveTenantToken(env: NodeJS.ProcessEnv = process.env): string | null {
  const prewarm = env.YX_TENANT_ID?.trim() === '__prewarm__'
  const file = env.YX_TENANT_TOKEN_FILE?.trim()
  if (file) {
    if (!existsSync(file)) {
      if (prewarm) return null
      throw new Error('dsh-study-photo-deck: YX_TENANT_TOKEN_FILE 指向的文件不存在')
    }
    const value = readFileSync(file, 'utf8').trim()
    if (/^[\w-]+\.[\w-]+\.[\w-]+$/.test(value)) return value
    if (prewarm && !value) return null
    if (value) throw new Error('租户凭据文件格式不正确')
    throw new Error('dsh-study-photo-deck: YX_TENANT_TOKEN_FILE 为空')
  }
  const inline = env.YX_TENANT_TOKEN?.trim()
  if (inline) return inline
  return null
}


/** base 可能带路径前缀（生产中继 /internal/photo-deck）。new URL 遇绝对路径会吞掉前缀，必须手工拼。 */
export const joinUrl = (base: string, path: string): URL =>
  new URL(`${base.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`)

const PROJECT_ID = { type: 'string', required: true, description: '研学项目编号（p_ 开头）。工作区按项目隔离，不知道就先用 study_list_projects 查。' } as const
const PAGE = { type: 'integer', required: true, description: '页码，从 0 开始（0=封面）。先用 study_deck_status 看页数和每页内容再决定贴哪页。' } as const
const OUTPUT = { type: 'object', additionalProperties: true } as const

/** 把方案/手册/策划数据装配成生成用的结构化素材。每项取材都限量——塞得精比塞得多重要。 */
export const assembleProjectBrief = (snap: any, handbook: any, projectName: string): { brief: string; used: string[]; missing: string[] } => {
  const used: string[] = []
  const missing: string[] = []
  const sections: string[] = []
  const clip = (s: unknown, n: number) => typeof s === 'string' ? s.replace(/\s+/g, ' ').trim().slice(0, n) : ''

  // 基本信息（requirements 是按字段存的对象，value+status）
  const req = snap?.requirements ?? {}
  const rv = (k: string) => {
    const f = req[k]
    const v = f && typeof f === 'object' ? f.value : f
    return v === null || v === undefined || v === '' ? '' : String(v)
  }
  const facts = [
    ['学校', rv('school')], ['年级', rv('grade')], ['学生人数', rv('students')], ['带队教师', rv('teachers')],
    ['日期', [rv('startDate'), rv('endDate')].filter(Boolean).join(' 至 ')], ['出发地', rv('departure')],
    ['目的地', rv('destination')], ['课程主题', rv('theme')], ['人均预算', rv('budgetPerHead')],
    ['特殊照护', rv('specialCare')], ['餐饮偏好', rv('mealPref')], ['交通偏好', rv('transportPref')],
  ].filter(([, v]) => v)
  if (facts.length) {
    used.push('需求采集')
    sections.push('【基本信息】' + facts.map(([k, v]) => `${k}:${v}`).join('；'))
  } else missing.push('需求采集')

  // 课程行程（itinerary 是结构化的时段表——PPT 日程页的直接原料）
  const items = Array.isArray(snap?.itinerary) ? snap.itinerary : []
  if (items.length) {
    used.push('课程行程')
    const lines = items.slice(0, 30).map((it: any) => {
      const day = items.some((x: any) => x.day > 1) ? `第${it.day}天 ` : ''
      return `${day}${it.startAt ?? ''}-${it.endAt ?? ''} ${clip(it.title, 30)}${it.location ? '@' + clip(it.location, 20) : ''}${it.activity ? '：' + clip(it.activity, 60) : ''}`
    })
    sections.push('【课程行程】\n' + lines.join('\n'))
  } else missing.push('课程行程')

  // 方案 12 模块正文——PPT 各章节的同源素材。snapshot 里是数组 [{key,title,section:{content}}]，
  // 每模块限量摘录。
  const rawProposal = snap?.proposal
  const moduleList: { key: string; title: string; content: string }[] = []
  if (Array.isArray(rawProposal)) {
    for (const m of rawProposal) {
      const content = typeof m?.section?.content === 'string' ? m.section.content : ''
      if (content.trim()) moduleList.push({ key: String(m.key ?? ''), title: String(m.title ?? m.key ?? ''), content })
    }
  } else if (rawProposal && typeof rawProposal === 'object') {
    for (const [k, v] of Object.entries(rawProposal)) {
      const content = typeof (v as any)?.content === 'string' ? (v as any).content : ''
      if (content.trim()) moduleList.push({ key: k, title: k, content })
    }
  }
  if (moduleList.length) {
    used.push(`研学方案${moduleList.length}/12模块`)
    const parts = moduleList.map(m => `◇${m.title.replace(/^\S+、/, '')}◇\n${clip(m.content, 420)}`)
    sections.push('【研学方案正文摘录】\n' + parts.join('\n'))
  } else missing.push('研学方案')

  // 学生手册章节——任务说明/安全约定最口语化的版本
  const chapters = handbook?.chapters && typeof handbook.chapters === 'object' ? handbook.chapters : {}
  const writtenCh = Object.keys(chapters).filter(k => typeof chapters[k]?.content === 'string' && chapters[k].content.trim())
  if (writtenCh.length) {
    used.push(`学生手册${writtenCh.length}章`)
    const parts = writtenCh.slice(0, 8).map(k => `◇${chapters[k].title ?? k}◇\n${clip(chapters[k].content, 300)}`)
    sections.push('【学生手册摘录】\n' + parts.join('\n'))
  }

  // 费用（系统算好的整数分,模型不算钱,照抄事实即可）
  const budget = Array.isArray(snap?.budgetItems) ? snap.budgetItems : []
  const priced = budget.filter((b: any) => typeof b.unitPriceMinor === 'number')
  if (priced.length) {
    const lines = priced.slice(0, 12).map((b: any) => `${clip(b.name, 20)}:${(b.unitPriceMinor / 100).toFixed(2)}元/${b.unit ?? '份'}`)
    sections.push('【费用明细(事实,照抄不加工)】' + lines.join('；'))
  }

  const header = projectName ? `研学项目「${projectName}」的演示 PPT。` : ''
  const note = '\n\n以上素材全部来自该项目的策划工作台/研学方案/学生手册正文——演示文案必须与它们一致，数字、日期、地点、任务名称照抄不改写；素材里没说的不要编。'
  return { brief: header + '\n' + sections.join('\n\n') + note, used, missing }
}



export async function apply(ctx: Context, config: Config = {}): Promise<void> {
  const schema = z.object({ sessionId: z.string(), seq: z.number(), time: z.number(), prompt: z.string() })
  await (ctx as any).sessionProjections.register({
    key: 'studyDeckEntry', stateVersion: 1, stateSchema: schema,
    init: ({ id }: { id: string }) => ({ sessionId: id, seq: -1, time: 0, prompt: '' }),
    apply: foldEntry, wire: { viewSchema: schema, view: (s: unknown) => s, summary: false },
  })
  // Only a new, human-authored design request hands generation to the workbench.
  // The next actual user input starts a fresh turn. Tool messages never authorize writes.
  const guided = new WeakSet<object>()
  ctx.on('agent/pre-step', async ({ agent, messages }, next) => {
    const decision = await next()
    if (decision.kind !== 'enter') return decision
    const last = messages.filter(m => m.source.kind === 'user').at(-1)
    if (!last) return decision
    guided.delete(agent)
    if (!designRequest(messageText(last))) return decision
    guided.add(agent)
    const text = 'PPT 工作台将接收本次设计请求。只提示用户在工作台确认项目和页数，生成文案后选择配图页并确认按张计费。若未跳转，点 PPT工作台的“设计 PPT”。本轮不要调用工具、改动项目、生成文案或图片、导出或重试。'
    const notice = createUserMessage({ source: { kind: 'study-deck-entry', form: 'notice', summary: '请在 PPT 工作台确认页数' }, content: [{ type: 'text', text }] })
    return { ...decision, messages: [...decision.messages, notice] }
  })
  ctx.on('tools/pre-execute', async (exec, next) => {
    if (exec.agent && guided.has(exec.agent) && /^(?:study_deck_(?!status)|study_(?:planning|sheet|trip|material)_|image_gen|generate_image)/.test(exec.name)) {
      return { kind: 'deny', reason: 'PPT 工作台正在等待用户确认，本轮请勿重试或改用其他工具。' }
    }
    return next()
  })
  // 地址解析：显式配置 > 实例 env > 实例经 spawner tenant-net 内网中继（runsc 实证直连新端点不通，见 relay.ts 头注） > 本机开发 127.0.0.1。
  // 老实例 env 里还没有 YX_DECK_API_BASE（创建时注入的），靠第三条也能立即通。
  const inTenantInstance = Boolean(process.env.YX_TENANT_ID?.trim()) && process.env.YX_TENANT_ID?.trim() !== '__prewarm__'
  const base = config.deckApiBase?.trim() || process.env.YX_DECK_API_BASE?.trim() || (inTenantInstance || process.env.YX_TENANT_ID?.trim() === '__prewarm__' ? 'http://172.32.40.2:8080/internal/photo-deck' : 'http://127.0.0.1:4199')
  const doFetch = config.fetchImpl ?? fetch

  /** 研学数据后端地址——与 dsh-study-planning 同一套解析，实例内必有。 */
  const studyBase = process.env.YX_STUDY_API_BASE?.trim() || 'http://127.0.0.1:8896'

  /** 调研学数据后端（方案/手册在里头）。x-yx-actor 只是标记不是凭据，与 planning 插件同约定。 */
  const studyCall = async (path: string, signal?: AbortSignal): Promise<any> => {
    const headers: Record<string, string> = { 'x-yx-actor': 'agent' }
    const token = resolveTenantToken()
    if (token) headers.authorization = `Bearer ${token}`
    let response: Response
    try {
      response = await doFetch(joinUrl(studyBase, path), { method: 'GET', headers, signal })
    } catch {
      return null // 后端够不着不致命——素材缺失照样能生成，如实上报即可
    }
    if (!response.ok) return null
    try { return await response.json() } catch { return null }
  }

  /** 调工作区服务。project 放进 query（服务端按 租户×project 解析工作区）。 */
  const call = async (method: string, path: string, projectId: string, body: unknown, signal?: AbortSignal, timeoutMs = 20000): Promise<any> => {
    if (typeof projectId !== 'string' || !/^p_[A-Za-z0-9]{1,40}$/.test(projectId)) throw new Error('projectId 不正确，应该是 p_ 开头的项目编号')
    const headers: Record<string, string> = {}
    const token = resolveTenantToken()
    if (token) headers.authorization = `Bearer ${token}`
    if (body !== undefined) headers['content-type'] = 'application/json'
    const url = joinUrl(base, path)
    url.searchParams.set('project', projectId)
    // 内容生成/生图/导出是重活，外层超时给足；exec.signal 仍然优先（用户可中断）
    const timer = AbortSignal.timeout(timeoutMs)
    const signals = signal ? AbortSignal.any([signal, timer]) : timer
    let response: Response
    try {
      response = await doFetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: signals })
    } catch (error) {
      if ((error as Error)?.name === 'AbortError') throw error
      throw new Error('连不上 PPT 工作区服务。这不是参数问题，不要换参数重试；告诉用户工作区服务暂时不可用。')
    }
    const text = await response.text()
    let json: any = {}
    try { json = text ? JSON.parse(text) : {} } catch { json = {} }
    if (!response.ok) {
      const detail = typeof json.error === 'object' && json.error !== null
        ? (json.error.message ?? json.error.code ?? JSON.stringify(json.error))
        : (json.error ?? json.message)
      const explanation = typeof detail === 'string' ? detail.slice(0, 240) : '服务暂时不可用'
      throw Object.assign(new Error(`PPT 工作区 ${response.status}，${explanation}${response.status === 404 ? '。停止重试，检查插件版本及中继地址。' : ''}`), { status: response.status })
    }
    return json
  }

  const countOf = (args: any) => {
    if (!validCount(args.pageCount)) throw new Error('请先在 PPT 工作台确认 6–40 页的具体页数，不能按默认值覆盖。')
    return args.pageCount
  }
  const PAGE_COUNT = { type: 'integer', required: true, description: '用户明确确认的总页数（含封面和封底，6–40），未确认请先让用户在 PPT 工作台选择。' }
  const tool = (options: any) => (ctx as any).tools.register(defineTool({
    ...options,
    output: { schema: OUTPUT, render: (_args: unknown, value: any) => [{ type: 'text', text: value.text }] },
  }))

  /** 读状态并压缩成 Agent 友好的摘要 */
  const deckSummary = (state: any): string => {
    const pages = (state.pages ?? []) as any[]
    const lines = pages.map((p: any, i: number) => {
      const title = p.title ?? p.heading ?? p.kind ?? '?'
      const pictured = hasPhoto(p)
      const scene = typeof p.photoScene === 'string' && p.photoScene ? `｜配图场景：${p.photoScene}` : ''
      return `  ${i}. [${p.kind}] ${String(title).slice(0, 30)}${pictured ? '｜有图' : '｜无图'}${scene}`
    })
    return `共 ${state.pageCount ?? pages.length} 页：\n${lines.join('\n')}`
  }

  tool({
    name: 'study_deck_status',
    description: '读取一个研学项目的 PPT 工作区状态：页数、每页版式与标题、配图覆盖情况、建议的配图场景。做 PPT 相关操作前先读，才知道往哪页贴图、文案是否已经生成。',
    parameters: { projectId: PROJECT_ID },
    async execute(args: any, exec: any) {
      const state = await call('GET', '/api/state', args.projectId, undefined, exec.signal)
      return { ok: true, pageCount: state.pageCount, llmReady: state.llmReady === true, text: deckSummary(state) }
    },
  })

  tool({
    name: 'study_deck_generate',
    description: '按一句话描述生成整本 PPT 文案（封面/行程/课程目标/任务/安全/费用等全套章节，按确认页数生成），写进该项目的 PPT 工作区。会覆盖工作区现有文案（旧照片保存在图库）。文本模型调用，成本极微。brief 要带上：年级/学段、目的地或基地、人数、日期、特色活动——信息越实，文案越贴。',
    parameters: {
      projectId: PROJECT_ID,
      pageCount: PAGE_COUNT,
      brief: { type: 'string', required: true, description: '一句话说清这次研学活动，含年级、目的地、人数、日期、特色环节' },
    },
    async execute(args: any, exec: any) {
      const brief = typeof args.brief === 'string' ? args.brief.trim() : ''
      if (brief.length < 8) throw new Error('brief 太短了——至少带上年级、目的地和大致安排')
      const r = await call('POST', '/api/content/generate', args.projectId, { brief, pageCount: countOf(args) }, exec.signal, 120000)
      return { ok: true, pageCount: r.pageCount, title: r.title, retried: r.retried === true, text: `整本文案已生成（${r.pageCount} 页${r.retried ? '，经一次重写' : ''}）：${r.title}。可以到「PPT工作台」查看，接下来可以逐页配图。` }
    },
  })

  async function buildFromProject(projectId: string, pageCount: number, focus: string, signal?: AbortSignal, revision?: string) {
    if (!/^p_[A-Za-z0-9]{1,40}$/.test(projectId)) throw new Error('请先选择研学项目')
    const snap = await studyCall(`/api/projects/${projectId}/planning`, signal)
    if (!snap) throw Object.assign(new Error('读取项目资料失败，已保留原稿。请检查当前项目。'), { status: 502 })
    const handbook = await studyCall(`/api/projects/${projectId}/planning/handbooks/student`, signal)
    const materials = assembleProjectBrief(snap, handbook, snap.projectName ?? snap.name ?? '')
    const { used, missing } = materials
    if (!used.length && focus.trim().length < 8) throw Object.assign(new Error('暂无策划资料，请在设计要求里补充年级、地点、人数和活动安排。'), { status: 400 })
    const extra = focus.trim() ? `\n【用户要求】${focus.trim().slice(0, 800)}` : ''
    const brief = materials.brief.slice(0, 3890 - extra.length) + extra + '\n仅按项目已知事实撰写，未提供的安排不要编造。'
    const r = await call('POST', '/api/content/generate', projectId, { brief, pageCount, expectedRevision: revision }, signal, 120000)
    if (r.pageCount !== pageCount) throw new Error('生成页数不符，请检查 PPT 服务版本。已停止配图。')
    return { ok: true, pageCount, title: r.title, revision: r.revision, used, missing,
      text: `已生成《${r.title}》文案，共 ${pageCount} 页。${missing.length ? '项目缺少' + missing.join('、') + '。' : ''}请在 PPT 工作台确认配图页和张数。` }
  }

  tool({
    name: 'study_deck_build_from_project',
    description: '仅在用户已确认页数、同意覆盖后，按项目策划资料生成指定页数文案。首次设计请等待 PPT 工作台的页数选择，不能自行调用。',
    parameters: { projectId: PROJECT_ID, pageCount: PAGE_COUNT, focus: { type: 'string', description: '场合、听众、风格等要求' } },
    async execute(args: any, exec: any) {
      return buildFromProject(args.projectId, countOf(args), String(args.focus ?? ''), exec.signal)
    },
  })

  tool({
    name: 'study_deck_photo',
    description: 'AI 生成一张实景风照片并贴到指定页。【真实计费操作，按张结算】调用前必须明确告知用户并得到同意；批量配图先报总张数。场景描述写「学生在做什么事+环境」效果最好，工作区会自动补研学纪实摄影风格。适合「学生做任务」这类网上没有的画面；知名地标实景优先用免费的 study_deck_webphoto。',
    parameters: {
      projectId: PROJECT_ID, page: PAGE,
      scene: { type: 'string', required: true, description: '照片场景描述，如「五年级学生在茶园里采茶，戴草帽，纪实风格」。页面上有建议场景（study_deck_status 可见）时优先沿用' },
    },
    async execute(args: any, exec: any) {
      const scene = typeof args.scene === 'string' ? args.scene.trim() : ''
      if (scene.length < 4) throw new Error('场景描述太短')
      const state = await call('GET', '/api/state', args.projectId, undefined, exec.signal)
      const pages = (state.pages ?? []) as any[]
      if (args.page < 0 || args.page >= pages.length) throw new Error(`页码越界，当前共 ${pages.length} 页`)
      if (!state.revision) throw new Error('请检查 PPT 服务版本，当前无法安全贴图。')
      const gen = await call('POST', '/api/photos/generate', args.projectId, {
        scene, targetPage: args.page, expectedRevision: state.revision,
        orientation: ['split', 'timeline'].includes(pages[args.page].kind) ? 'portrait' : 'landscape',
      }, exec.signal, 150000)
      if (!gen.key || gen.page !== args.page) throw new Error('未确认图片已贴到指定页，请核对图库，勿重复生图。')
      return { ok: true, page: args.page, text: `照片已生成并贴到第 ${args.page + 1} 页。` }
    },
  })

  tool({
    name: 'study_deck_webphoto',
    description: '搜索网络实景照片（真实拍摄、零费用、已过滤水印图库源）并贴到指定页。适合知名地标/场馆/景区（如「宏村月沼」「景德镇古窑」）；query 写「地名+景点」最准。会自动取第一张最相关的候选——实景照网上什么样就是什么样， Agent 看不到图，重要场合建议提示用户到「PPT工作台」亲眼确认或换图。',
    parameters: {
      projectId: PROJECT_ID, page: PAGE,
      query: { type: 'string', required: true, description: '实景关键词，地名+景点形式最准' },
    },
    async execute(args: any, exec: any) {
      const query = typeof args.query === 'string' ? args.query.trim() : ''
      if (query.length < 2) throw new Error('关键词太短')
      const state = await call('GET', '/api/state', args.projectId, undefined, exec.signal)
      const pages = (state.pages ?? []) as any[]
      if (args.page < 0 || args.page >= pages.length) throw new Error(`页码越界，当前共 ${pages.length} 页`)
      const search = await call('POST', '/api/photos/web-search', args.projectId, { query }, exec.signal, 30000)
      const first = (search.candidates ?? [])[0]
      if (!first) throw new Error(`没搜到「${query}」的可用实景图（水印图库源已过滤）。换个关键词，或改用 study_deck_photo 生成`)
      const imported = await call('POST', '/api/photos/web-import', args.projectId, { url: first.url, pageUrl: first.pageUrl, title: first.title, sourceHost: first.sourceHost }, exec.signal, 60000)
      const key = imported.key
      if (!key) throw new Error(String(imported.error ?? '实景图入库失败'))
      const page = pages[args.page]
      const patch = patchPhoto(page, key)
      await call('POST', `/api/page/${args.page}`, args.projectId, patch, exec.signal)
      return { ok: true, page: args.page, sourceHost: first.sourceHost, text: `网络实景图已贴到第 ${args.page + 1} 页（来源 ${first.sourceHost ?? '未知'}，零费用）。建议请用户到 PPT工作台亲眼看一下效果。` }
    },
  })

  tool({
    name: 'study_deck_export',
    description: '把项目的 PPT 工作区导出为 PPTX（微软雅黑原生文本框，学校老师可改字）。导出完成后请用户到「PPT工作台」顶栏下载，或重新点一次导出按钮拿最新文件。',
    parameters: { projectId: PROJECT_ID },
    async execute(args: any, exec: any) {
      const state = await call('GET', '/api/state', args.projectId, undefined, exec.signal)
      const unfinished = state.pages.filter(pending).length
      const missingImages = state.pages.filter((page: any) => (page.photoScene || page.kind === 'cover') && !hasPhoto(page)).length
      if (unfinished || missingImages) throw new Error(`还有 ${unfinished} 页待生成，${missingImages} 页建议配图。请用户到 PPT 工作台核对，确认后手动导出。`)
      const r = await call('POST', '/api/export', args.projectId, { expectedRevision: state.revision }, exec.signal, 90000)
      const issues = Array.isArray(r.copyIssues) && r.copyIssues.length ? `注意有 ${r.copyIssues.length} 处文案问题` : '文案检查通过'
      const downloadUrl = typeof r.file === 'string' && r.file ? `/__yx/photo-deck/img?p=${encodeURIComponent(r.file)}&project=${encodeURIComponent(args.projectId)}` : null
      return { ok: true, pages: r.pages, file: r.file, downloadUrl, text: `已导出 ${r.pages} 页 PPTX（${issues}）。文件在「PPT工作台」顶栏「导出 PPTX」处可下载。可以用 study_planning_record_artifact 把它登记为项目成果，下载地址用 ${downloadUrl ?? '（这次导出没返回文件路径，不要登记）'}。` }
    },
  })

  // Explicit UI confirmation directly invokes the project builder. No synthetic
  // user prompt, second agent turn, or polling for an unrelated page change.
  const enterJson = (res: ServerResponse, status: number, body: unknown): void => {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
    res.end(JSON.stringify(body))
  }
  ctx.effect(() => (ctx as any).webServer.register({
    kind: 'prefix',
    path: '/study-photo-deck',
    handler: async (req: IncomingMessage, res: ServerResponse) => {
      const url = new URL(req.url ?? '/', 'http://localhost')
      if (req.method !== 'POST' || url.pathname !== '/study-photo-deck/enter') {
        enterJson(res, 404, { error: 'not_found', message: '没有这个接口' })
        return
      }
      try {
        const chunks: Buffer[] = []
        let size = 0
        for await (const chunk of req) {
          size += (chunk as Buffer).length
          if (size > 8 * 1024) throw Object.assign(new Error('请求体过大'), { status: 413, code: 'body_too_large' })
          chunks.push(chunk as Buffer)
        }
        let body: Record<string, unknown> = {}
        try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') } catch { throw Object.assign(new Error('请求格式不正确'), { status: 400, code: 'bad_json' }) }
        const projectId = String(body.projectId ?? '')
        if (!/^p_[a-z0-9]{1,40}$/i.test(projectId) || !validCount(body.pages) || typeof body.revision !== 'string' || !body.revision) {
          enterJson(res, 400, { message: '请核对项目和页数后重新打开设计窗口。' })
          return
        }
        const focus = typeof body.focus === 'string' ? body.focus : ''
        const result = await buildFromProject(projectId, body.pages, focus, undefined, body.revision)
        enterJson(res, 200, result)
      } catch (error: any) {
        const status = typeof error?.status === 'number' ? error.status : 500
        if (status >= 500) (ctx as any).logger?.warn(`study-deck enter failed (${status})`)
        enterJson(res, status, { error: error?.code ?? 'internal', message: error?.message ?? '入口服务出错，请稍后再试' })
      }
    },
  }), 'study-deck: enter route')

  const skillFile = [join(pluginRoot, 'skills'), join(pluginRoot, '..', 'skills')].map(dir => join(dir, 'yanxue-photo-deck', 'SKILL.md')).find(file => existsSync(file))
  if (!skillFile) throw new Error('dsh-study-photo-deck: 找不到技能文件 skills/yanxue-photo-deck/SKILL.md')
  ctx.effect(() => (ctx as any).skills.register({
    name: 'yanxue-photo-deck',
    description: '用对话驱动 PPT 工作区：一句话生成整本研学 PPT 文案、逐页配实景照片（AI 生图计费/网络图免费）、导出 PPTX。用户说「做 PPT」「配个图」「导出幻灯片」时启用。',
    content: readFileSync(skillFile, 'utf8'),
  }))
}
