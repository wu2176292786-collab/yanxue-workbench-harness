/**
 * 研学团单工作流 Host 插件。
 *
 * 把「一个团从接单到归档」做成代码控制的流程：
 *   团单（唯一事实来源）→ 锁定 → 拿单包 / 报备包 / 出团包 / 收尾包 → 逐份过质量门 → 人工审核定稿。
 * 模型只负责写每一份文件的内容；顺序、能不能做、算不算完成，都由这里决定。
 *
 * 另外随插件分发三份研学行业知识技能（实例里没有时才注册）。
 */
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { BRIEF_FIELDS, CLIENT_TYPES, DOC_BY_KEY, PACKAGES, documentsFor } from './catalog.js'
import { dateVariants, documentRules } from './gates.js'
import { NEARBY_KINDS, createMapClient } from './map.js'
import { renderPrintPage } from './render.js'
import { STATUS_LABEL, TripError, createTripStore, effectiveBrief, packageProgress, tripView } from './trips.js'

export const name = 'dsh-study-trip-workflow'
export const inject = ['tools', 'webServer', 'skills']

const pluginRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const VERSION = JSON.parse(readFileSync(join(pluginRoot, 'package.json'), 'utf8')).version

/** 这三个动作改变的是「用户认可了什么」，必须由用户本人点确认。 */
const CONFIRM_TOOLS = {
  study_trip_lock_brief: { zh: '确认团单信息无误并锁定？锁定后所有文件都按这张团单生成。', en: 'Lock this trip brief? All documents will be generated from it.' },
  study_trip_revise_brief: { zh: '确认修改已锁定的团单？受影响的文件会被标记为需要重出。', en: 'Revise the locked trip brief? Affected documents will need to be regenerated.' },
  study_trip_approve_document: { zh: '确认你已看过这份文件并同意定稿？', en: 'Approve this document as final?' },
}

const KNOWLEDGE_SKILLS = [
  { file: 'mental-models.md', name: 'yanxue-mental-models', description: '研学行业七大心智模型：教育属性优先、Kolb 闭环、安全一票否决、逆向设计、标准化骨架+在地化血肉、轻重资产张力、合规前置闸门。回答"算不算研学/怎么回应质疑/安全配比/合规顺序"类问题时必读。' },
  { file: 'industry-workflows.md', name: 'yanxue-industry-workflows', description: '研学行业工作流决策知识：B端校采、C端营期、课程设计、安全风控、基地选型、主题特化六条工作流（入门vs资深+失败模式）与十条"如果X则Y"决策规则。涉及流程/选型/风控问题时参考。' },
  { file: 'course-plan-spec.md', name: 'yanxue-course-plan-spec', description: '研学课程方案 12 标准模块写作规范：每模块的目的/要点/格式/质量标准、学段适配表、Kolb 闭环要求、政策依据。撰写或评审课程方案时必读。' },
]

const briefParameters = () => Object.fromEntries(Object.entries(BRIEF_FIELDS).map(([key, field]) => [key, {
  type: field.type === 'integer' ? 'integer' : field.type === 'boolean' ? 'boolean' : 'string',
  description: field.enum ? `${field.label}：${field.enum.map((v) => `${v}=${CLIENT_TYPES[v]}`).join('；')}` : field.label,
  ...(field.enum ? { enum: field.enum } : {}),
}]))

const pickBrief = (args) => Object.fromEntries(Object.keys(BRIEF_FIELDS).filter((key) => args[key] !== undefined).map((key) => [key, args[key]]))

const TRIP_ID = { type: 'string', description: '团单编号（trip-…）。不传则取最近操作的团。' }
const OUTPUT = { type: 'object', additionalProperties: true }

/** 写文件时必须原样使用的团单信息。 */
function factsFor(brief) {
  const lines = []
  for (const [key, field] of Object.entries(BRIEF_FIELDS)) {
    const value = brief[key]
    if (value === undefined || value === null) continue
    if (key === 'clientType') lines.push(`${field.label}：${CLIENT_TYPES[value]}`)
    else if (key === 'startDate') lines.push(`出发日期：${dateVariants(value)[0]}`)
    else if (typeof value === 'boolean') lines.push(`${field.label}：${value ? '是' : '否'}`)
    else lines.push(`${field.label.replace(/（.*?）/g, '')}：${value}`)
  }
  if (brief.endDate && brief.endDate !== brief.startDate) lines.push(`结束日期：${dateVariants(brief.endDate)[0]}`)
  return lines
}

function statusText(view) {
  const lines = [`团单 ${view.tripId}（${view.locked ? '已锁定' : '未锁定'}）`]
  for (const [key, item] of Object.entries(view.brief)) {
    if (item.value === null || item.value === undefined) continue
    const value = key === 'clientType' ? CLIENT_TYPES[item.value] : typeof item.value === 'boolean' ? (item.value ? '是' : '否') : item.value
    lines.push(`- ${item.label}：${value}`)
  }
  if (view.missing.length) lines.push(`还缺必填项：${view.missing.join('、')}`)
  for (const pkg of view.packages) {
    lines.push(`【${pkg.title}】${pkg.done}/${pkg.total}`)
    for (const doc of pkg.docs) lines.push(`  - ${doc.title}（${doc.key}）：${doc.statusLabel}${doc.url ? ` ${doc.url}` : ''}`)
  }
  lines.push(`下一步：${view.next.message}`)
  return lines.join('\n')
}

function normalizeStops(stops) {
  if (Array.isArray(stops)) return stops
  return Array.isArray(stops.item) ? stops.item : [stops.item]
}

export function apply(ctx, config = {}) {
  const dataDir = resolve(config.dataDir ?? join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'study-trips'))
  const confirmMode = config.confirmMode ?? 'ask'
  if (confirmMode !== 'ask' && confirmMode !== 'none') throw new Error(`dsh-study-trip-workflow: confirmMode 只能是 ask 或 none，收到 ${confirmMode}`)
  const store = createTripStore(dataDir)
  const busTimeFactor = config.busTimeFactor ?? 1.2
  if (typeof busTimeFactor !== 'number' || busTimeFactor < 1 || busTimeFactor > 3) throw new Error(`dsh-study-trip-workflow: busTimeFactor 要在 1 到 3 之间，收到 ${busTimeFactor}`)
  const map = createMapClient({
    baseUrl: config.mapBaseUrl ?? process.env.YX_WEB_PROXY_BASE ?? '',
    token: process.env[config.mapTokenEnv ?? 'YX_WEB_PROXY_TOKEN'] ?? '',
    timeoutMs: config.mapTimeoutMs ?? 30000,
    busTimeFactor,
    fetchImpl: config.fetchImpl,
  })

  const text = (value) => [{ type: 'text', text: value }]
  const tool = (options) => ctx.tools.register(defineTool({
    ...options,
    output: { schema: OUTPUT, render: (_args, value) => text(value.text), presentationMeta: (_args, value) => value },
  }))
  const withStatus = (trip, lead) => {
    const view = tripView(trip)
    return { ...view, text: `${lead ? `${lead}\n` : ''}${statusText(view)}` }
  }

  // ---- 用户确认：由宿主的审批弹窗完成，模型无法替用户点 ---------------------------
  if (confirmMode === 'ask') {
    ctx.on('tools/pre-execute', async (exec, next) => {
      const decision = await next()
      if (exec.name === 'study_trip_submit_document' && decision?.kind === 'allow') {
        const args = exec.arguments
        const doc = DOC_BY_KEY.get(args?.document)
        if (doc) {
          const trip = store.resolve(args.tripId)
          const failures = trip.gateFailures?.[doc.key] ?? 0
          if (failures >= 2) return { kind: 'ask', reason: `「${doc.title}」已连续 ${failures} 次未通过检查。是否允许再提交一次修改稿？` }
        }
      }
      const prompt = CONFIRM_TOOLS[exec.name]
      if (!prompt || decision?.kind !== 'allow') return decision
      return { kind: 'ask', reason: prompt.zh, displayReason: prompt }
    })
  }

  // ---- 工具 -------------------------------------------------------------------------
  tool({
    name: 'study_trip_open',
    description: '为一个研学团建团单（接团、做方案、报备、备团、收尾都从这里开始）。只填用户明确说过的信息，没说的不要猜。先加载 yanxue-trip-workflow 技能。返回还缺哪些必填项和下一步。',
    parameters: briefParameters(),
    async execute(args) {
      const trip = store.create(pickBrief(args))
      return withStatus(trip, '团单已建立。')
    },
  })

  tool({
    name: 'study_trip_update_brief',
    description: '补充或修改未锁定的团单。把某项设为空字符串可清除。团单锁定后不能用这个工具。',
    parameters: { tripId: TRIP_ID, ...briefParameters() },
    async execute(args) {
      const trip = store.resolve(args.tripId)
      const { changed } = store.update(trip, pickBrief(args))
      return withStatus(trip, changed.length ? `已更新：${changed.map((k) => BRIEF_FIELDS[k].label).join('、')}。` : '没有变化。')
    },
  })

  tool({
    name: 'study_trip_lock_brief',
    description: '锁定团单。只有用户核对过团单并明确同意后才调用；系统会请用户本人确认。锁定后才能出文件。',
    parameters: { tripId: TRIP_ID },
    async execute(args) {
      const trip = store.lock(store.resolve(args.tripId))
      return withStatus(trip, '团单已锁定。')
    },
  })

  tool({
    name: 'study_trip_revise_brief',
    description: '修改已锁定的团单（日期、人数、地点等变了）。系统会请用户本人确认，并把引用了这些信息的文件标记为需要重出。',
    parameters: { tripId: TRIP_ID, ...briefParameters() },
    async execute(args) {
      const trip = store.resolve(args.tripId)
      if (!trip.locked) throw new TripError('brief_not_locked', '团单还没锁定，直接用 study_trip_update_brief 修改。')
      const { changed, stale } = store.update(trip, pickBrief(args), { revise: true })
      const lead = changed.length
        ? `已修改：${changed.map((k) => BRIEF_FIELDS[k].label).join('、')}。${stale.length ? `需要重出的文件：${stale.map((k) => `「${DOC_BY_KEY.get(k).title}」`).join('、')}。请如实告诉用户。` : '没有已完成的文件受影响。'}`
        : '没有变化。'
      return withStatus(trip, lead)
    },
  })

  tool({
    name: 'study_trip_status',
    description: '查看一个团现在的状态：团单内容、四个文件包各做到哪、下一步该做什么。每完成一步就调用一次，按返回的「下一步」执行。',
    parameters: { tripId: TRIP_ID },
    async execute(args) {
      return withStatus(store.resolve(args.tripId))
    },
  })

  tool({
    name: 'study_trip_list',
    description: '列出已有的团单，用户提到以前做过的团时用来查找。',
    parameters: {},
    async execute() {
      const trips = store.list().map((trip) => ({ tripId: trip.id, clientName: trip.brief.clientName ?? null, destination: trip.brief.destination ?? null, startDate: trip.brief.startDate ?? null, locked: trip.locked, updatedAt: trip.updatedAt }))
      return { trips, text: trips.length ? trips.map((t) => `${t.tripId}：${t.clientName ?? '未填客户'} / ${t.destination ?? '未填目的地'} / ${t.startDate ?? '未填日期'}（${t.locked ? '已锁定' : '未锁定'}）`).join('\n') : '还没有任何团单。' }
    },
  })

  tool({
    name: 'study_trip_package_plan',
    description: '开始做一个文件包，返回这个包要出的文件清单、每份的写作要求，以及必须原样使用的团单信息。package：win=拿单包，filing=报备包，departure=出团包，wrapup=收尾包。',
    parameters: { tripId: TRIP_ID, package: { type: 'string', required: true, enum: Object.keys(PACKAGES), description: '文件包' } },
    async execute(args) {
      const trip = store.setActivePackage(store.resolve(args.tripId), args.package)
      const brief = effectiveBrief(trip.brief)
      const progress = packageProgress(trip, args.package)
      const facts = factsFor(brief)
      const documents = documentsFor(brief, args.package).map((doc) => ({
        key: doc.key, title: doc.title, status: STATUS_LABEL[trip.docs[doc.key]?.status ?? 'todo'],
        needsUserReview: Boolean(doc.review), producedBy: doc.external ?? 'study_trip_submit_document',
        requirements: doc.brief, rules: documentRules(doc),
        mustCover: (doc.sections ?? []).map((group) => group[0]),
        mustUseFacts: (doc.facts ?? []).map((f) => BRIEF_FIELDS[f].label),
        minChars: doc.minChars ?? null,
      }))
      const view = tripView(trip)
      const lines = [
        `【${progress.title}】${progress.goal}（常见时间点：${progress.when}）`,
        '必须原样使用的团单信息：', ...facts.map((f) => `- ${f}`),
        '要出的文件：',
        ...documents.map((d, n) => `${n + 1}. ${d.title}（${d.key}）${d.needsUserReview ? '【需用户审核】' : ''} 状态：${d.status}\n   要求：${d.requirements}${d.rules.map(rule => '\n   ' + rule).join('')}`),
        `下一步：${view.next.message}`,
      ]
      return { ...view, facts, documents, text: lines.join('\n') }
    },
  })

  tool({
    name: 'study_trip_submit_document',
    description: '提交一份写好的文件（Markdown 正文，以一级标题开头）。系统会检查结构、与团单是否一致、行业要求；不通过不保存并返回要改的地方。通过后返回可打印的链接。',
    parameters: {
      tripId: TRIP_ID,
      document: { type: 'string', required: true, description: '文件 key，来自 study_trip_package_plan，例如 course-plan' },
      markdown: { type: 'string', required: true, description: '完整正文（Markdown）。表格用 Markdown 表格。' },
    },
    async execute(args) {
      const trip = store.resolve(args.tripId)
      const { doc, state, warnings } = store.submit(trip, args.document, args.markdown)
      const url = `/study-trip/files/${trip.id}/${doc.key}.html`
      const lead = `「${doc.title}」已保存（约 ${state.chars} 字）。链接：${url}\n${doc.review ? '这份需要用户本人审核，现在是草稿，不要说已定稿。' : '这份已完成。'}\n用户要 PDF/Word 时，用 study_generate_document 排版，参数填 fromTrip={"tripId":"${trip.id}","document":"${doc.key}"}——系统直接读这份已通过检查的正文排版，不要自己再写一遍。${warnings.length ? `\n提醒：${warnings.join(' ')}` : ''}`
      return { ...withStatus(trip, lead), url, document: doc.key }
    },
  })

  tool({
    name: 'study_trip_approve_document',
    description: '把一份待审核的文件标记为已定稿。只有用户看过并明确说通过后才调用；系统会请用户本人确认。',
    parameters: { tripId: TRIP_ID, document: { type: 'string', required: true, description: '文件 key' } },
    async execute(args) {
      const trip = store.resolve(args.tripId)
      const { doc } = store.approve(trip, args.document)
      return withStatus(trip, `「${doc.title}」已由用户审核定稿。`)
    },
  })

  tool({
    name: 'study_trip_record_external',
    description: '登记由其他工具做好的成品：研学手册（handbook）或活动物料（materials）。必须提供真实的下载链接或素材编号，不能只写说明。物料可多次登记，每件一次。',
    parameters: {
      tripId: TRIP_ID,
      document: { type: 'string', required: true, enum: ['handbook', 'materials'], description: 'handbook 或 materials' },
      reference: { type: 'string', required: true, description: '下载链接（/ 开头或 http 开头）或素材编号 assetId' },
      note: { type: 'string', description: '这是什么，例如「条幅 4m×1m」' },
    },
    async execute(args) {
      const trip = store.resolve(args.tripId)
      const { doc, verified } = store.recordExternal(trip, args.document, args.reference, args.note)
      const lead = `已登记「${doc.title}」：${args.reference}`
      return verified === false
        ? { ...withStatus(trip, lead + '（verified: false，素材编号尚未核实）'), verified }
        : withStatus(trip, lead)
    },
  })

  // ---- 地图：车程、地点、周边（经网关代理，实例里没有密钥）-----------------------
  const stopList = { type: 'array', items: { type: 'string' } }
  const CITY = { type: 'string', description: '所在城市，例如「杭州」。同名地点很多，尽量都传。' }
  tool({
    name: 'study_map_route',
    description: '按顺序查多个地点之间的车程或步行时间（真实地图数据）。排行程表前必须用它查每一段，不要凭印象估时间。返回每段距离、小客车时间和建议的大巴时间。',
    parameters: {
      stops: {
        required: true,
        oneOf: [stopList, {
          type: 'object', additionalProperties: false,
          properties: { item: { required: true, oneOf: [{ type: 'string' }, stopList] } },
        }],
        description: '按行进顺序排列的 2–10 个地点，写完整名称，例如 ["杭州市西溪实验小学","良渚古城遗址公园","良渚博物院"]',
      },
      city: CITY,
      mode: { type: 'string', enum: ['driving', 'walking'], description: 'driving=乘车（默认），walking=步行（同一园区内转场用）' },
    },
    async execute(args) { return map.route({ ...args, stops: normalizeStops(args.stops) }) },
  })

  tool({
    name: 'study_map_place',
    description: '在地图上查一个地点：确认名称是否存在、具体地址、地图登记的开放时间和电话。写进文件的场馆名称和地址以它为准。',
    parameters: { query: { type: 'string', required: true, description: '地点名称' }, city: CITY },
    async execute(args) { return map.place(args) },
  })

  tool({
    name: 'study_map_nearby',
    description: '查某个地点周边的医院、停车场、餐厅或公共厕所。写安全预案（最近医院）和工作人员执行手册时使用。',
    parameters: {
      center: { type: 'string', required: true, description: '中心地点名称' },
      city: CITY,
      kind: { type: 'string', required: true, enum: NEARBY_KINDS, description: 'hospital=医院，parking=停车场，restaurant=餐厅，toilet=公共厕所' },
      radius: { type: 'integer', description: '查找半径（米），默认 3000，范围 100–20000' },
    },
    async execute(args) { return map.nearby(args) },
  })

  // ---- 技能 -------------------------------------------------------------------------
  ctx.effect(() => ctx.skills.register({
    name: 'yanxue-trip-workflow',
    description: '研学团单工作流：围绕「一个团」把方案、预案、告家长书、手册、通知、分工、总结等文件成套做出来。用户提到要接团、做方案、报备、准备出团、活动收尾，或一次要多份文件时使用。',
    content: readFileSync(join(pluginRoot, 'skills', 'yanxue-trip-workflow', 'SKILL.md'), 'utf8'),
    source: 'runtime',
  }))

  // 行业知识：别的插件已经注册了同名技能就不重复注册。等其他插件装载完再查。
  const knowledge = { registered: [], skipped: [] }
  ctx.effect(() => {
    const disposers = []
    const timer = setTimeout(async () => {
      let existing = new Set()
      try {
        const listed = await ctx.skills.list()
        existing = new Set((Array.isArray(listed) ? listed : listed?.candidates ?? []).map((s) => s?.name))
      } catch (unavailable) { void unavailable /* 列不出来就按没有处理 */ }
      for (const skill of KNOWLEDGE_SKILLS) {
        const path = join(pluginRoot, 'references', skill.file)
        if (existing.has(skill.name) || !existsSync(path)) { knowledge.skipped.push(skill.name); continue }
        disposers.push(ctx.skills.register({ name: skill.name, description: skill.description, content: readFileSync(path, 'utf8'), source: 'runtime' }))
        knowledge.registered.push(skill.name)
      }
    }, config.knowledgeDelayMs ?? 3000)
    return () => { clearTimeout(timer); for (const dispose of disposers) { if (typeof dispose === 'function') dispose() } }
  })

  // ---- HTTP：状态查询与文件打印页 ---------------------------------------------------
  const json = (res, status, body) => {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
    res.end(JSON.stringify(body))
  }

  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: '/study-trip',
    handler: async (req, res) => {
      const url = new URL(req.url ?? '/', 'http://localhost')
      try {
        if (req.method !== 'GET') { json(res, 405, { error: 'method_not_allowed', message: '只支持查看' }); return }
        if (url.pathname === '/study-trip/api/health') {
          json(res, 200, { ok: true, plugin: name, version: VERSION, confirmMode, dataDir, trips: store.list().length, knowledge, mapConfigured: map.configured })
          return
        }
        if (url.pathname === '/study-trip/api/trips') {
          json(res, 200, { trips: store.list().map(tripView) })
          return
        }
        const one = /^\/study-trip\/api\/trips\/([\w-]+)$/.exec(url.pathname)
        if (one) { json(res, 200, tripView(store.get(one[1]))); return }
        const file = /^\/study-trip\/files\/([\w-]+)\/([\w-]+)\.(html|md)$/.exec(url.pathname)
        if (file) {
          const [, tripId, key, ext] = file
          const trip = store.get(tripId)
          const doc = DOC_BY_KEY.get(key)
          const markdown = doc ? store.readDocument(trip, key) : null
          if (!doc || markdown === null) { json(res, 404, { error: 'not_found', message: '这份文件还没有生成' }); return }
          if (ext === 'md') {
            res.writeHead(200, { 'content-type': 'text/markdown; charset=utf-8', 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(`${doc.title}.md`)}`, 'cache-control': 'no-store' })
            res.end(markdown)
            return
          }
          const status = trip.docs[key]?.status
          const notice = status === 'awaiting_review' ? '这是草稿，还没有经过你的审核。请通读后告诉助手「通过」或要修改的地方。'
            : status === 'stale' ? `团单在这份文件生成之后改过（${trip.docs[key].staleReason}），内容可能已过时，需要重新生成。` : null
          const html = renderPrintPage({ title: doc.title, markdown, notice, draft: status !== 'ready' && status !== 'approved', meta: `${trip.brief.clientName ?? ''} · ${STATUS_LABEL[status] ?? ''}` })
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'" })
          res.end(html)
          return
        }
        json(res, 404, { error: 'not_found', message: '没有这个页面' })
      } catch (error) {
        if (error instanceof TripError) { json(res, error.code === 'trip_not_found' ? 404 : 400, { error: error.code, message: error.message }); return }
        json(res, 500, { error: 'internal', message: '读取失败，请稍后再试' })
      }
    },
  }))
}
