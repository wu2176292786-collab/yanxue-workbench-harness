/**
 * 内容生成：用户一句话说清活动 → LLM 写文案 → 程序装配成 deck 结构。
 *
 * 设计纪律（与产品「事实程序填/叙述模型写」一致）：
 * - 版式结构、页型、字段约束由程序定——模型只在一个严格 JSON schema 里填文字
 * - 文案风格在提示词里硬性约束：教研组口吻、禁 AI 腔、禁感叹号（与 copy-lint 同表）
 * - 模型同时给每页建议照片场景（中文短句），供「AI 生成新照片」预填——生图仍是用户手动触发
 * - 配置走环境变量：YX_DECK_LLM_BASE / YX_DECK_LLM_KEY / YX_DECK_LLM_MODEL（OpenAI 兼容对话接口）
 */
import type { SlideSpec } from '../src/deck-builder.ts'
import { fitPages, taskHeadings } from './deck-plan.ts'
import { checkCapacity, review, timelines, useFacts } from './ppt-review.ts'
import { ReviewError, type Facts } from '../src/school-copy.ts'
import { lintCopy } from '../src/copy-lint.ts'

export interface GenBrief {
  /** 一句话说清活动，如「四年级去西山茶园采茶炒茶一日研学，38人，4月15日」 */
  brief: string
}

const SCHEMA_HINT = `{
  "cover": { "title": "XX一日研学", "subtitle": "年级 · 地点", "facts": ["日期（周几）", "N名学生", "N名带队教师", "1日往返"], "photoScene": "封面大图场景(中文, 学生+环境, 有气势)" },
  "stats": { "heading": "一天的安排，一页看懂", "stats": [{"value":"1日","label":"课程时长","caption":"具体起止时间"},{"value":"45人","label":"参加学生","caption":"几个班几组"},{"value":"4个","label":"实践任务","caption":"任务名列举"},{"value":"2次","label":"集中清点","caption":"时机"}], "note": "雨天/替补说明(30-50字)" },
  "background": { "heading": "为什么安排这次研学", "intro": "40-60字平实说明", "cards": [{"title":"如：课标要求/学情需要/地方资源","body":"50-70字具体说明"}×3] },
  "goals": { "heading": "学生能带走的三样东西", "intro": "30-50字", "cards": [{"title":"具体可检查的目标","body":"50-70字, 写清怎么算做到"}×3] },
  "venue": { "heading": "目的地名字", "body": "80-120字介绍场地为什么适合这次研学, 有什么设施和资源", "bullets": ["场地特点1","特点2","特点3","特点4"], "photoScene": "场地全景场景" },
  "schedule": { "entries": [{"time":"08:00","title":"环节","detail":"20-35字具体说明"}×按原行程逐条填写，保留所有天数与返程] },
  "tasks": [ {"heading":"任务名","body":"90-130字任务说明, 口语化, 写清怎么做/什么标准/老师怎么验收","bullets":["要求1","要求2","要求3","要求4"],"photoScene":"中文场景短句(学生+动作+环境)"} ×4个, 其中至少1个改用 "cards":[{"title":"步骤名","body":"50-70字"}×3] 替换 body+bullets ],
  "grouping": { "heading": "分组与职责", "cards": [{"title":"如：组长/记录员/安全员","body":"45-65字职责说明"}×3] },
  "preparation": { "heading": "行前准备", "cards": [{"title":"如：知识准备/物资准备/纪律预告","body":"50-70字"}×3] },
  "rules": { "heading": "安全约定标题", "rules": [{"title":"四字以内","body":"30-45字具体做法"}×6] },
  "emergency": { "heading": "应急预案", "cards": [{"title":"如：走失/受伤/恶劣天气","body":"50-70字处置流程"}×3] },
  "staffing": { "heading": "师资与照护", "cards": [{"title":"如：带队班主任/研学导师/安全员","body":"45-65字说明配置与职责"}×3] },
  "communication": { "heading": "家校沟通安排", "cards": [{"title":"如：出发前/活动当天/返程交接","body":"45-65字"}×3] },
  "evaluation": { "heading": "评价与成果", "cards": [{"title":"如：过程评价/成果形式/展示安排","body":"45-65字"}×3] },
  "cost": { "heading": "费用与说明", "cards": [{"title":"如：费用包含/不包含/退费规则","body":"40-60字"}×3] },
  "faq": { "heading": "常见问题", "cards": [{"title":"家长常问的问题(问句)","body":"40-60字回答"}×3] },
  "closing": { "title": "回校之后", "lines": [{"label":"课堂交流","value":"20-35字安排"},{"label":"成果回收","value":"安排"},{"label":"家校反馈","value":"安排"},{"label":"后续衔接","value":"安排"}], "footnote": "以出团通知书为准" }
}`

const STYLE_RULES = `文案纪律（违反即作废）：
- 教研组老师的平实口吻，像在学校教研会上念的稿子
- 禁止词：赋能、之旅、沉浸式、玩转、解锁、打卡、盛宴、扬帆、启航、不见不散、童心、放飞梦想、收获满满
- 全篇不许出现感叹号；不许用「让我们一起」「期待ing」这类营销句
- 数字、时间、人数必须具体可检查，不许写「大约」「左右」
- 每个目标/任务都要当天能验收（「做到了没有一看便知」的标准）`

export interface GeneratedContent {
  details?: Array<{ heading: string; body: string; bullets?: string[]; photoScene?: string }>
  cover: { title: string; subtitle: string; facts: string[]; photoScene?: string }
  stats: { heading: string; stats: Array<{ value: string; label: string; caption?: string }>; note?: string }
  background?: { heading: string; intro?: string; cards: Array<{ title: string; body: string }> }
  goals: { heading: string; intro?: string; cards: Array<{ title: string; body: string }> }
  venue?: { heading: string; body: string; bullets?: string[]; photoScene?: string }
  schedule: { entries: Array<{ time: string; title: string; detail?: string }> }
  tasks: Array<{ heading: string; body?: string; bullets?: string[]; cards?: Array<{ title: string; body: string }>; photoScene?: string }>
  grouping?: { heading: string; cards: Array<{ title: string; body: string }> }
  preparation?: { heading: string; cards: Array<{ title: string; body: string }> }
  rules: { heading: string; rules: Array<{ title: string; body: string }> }
  emergency?: { heading: string; cards: Array<{ title: string; body: string }> }
  staffing?: { heading: string; cards: Array<{ title: string; body: string }> }
  communication?: { heading: string; cards: Array<{ title: string; body: string }> }
  evaluation?: { heading: string; cards: Array<{ title: string; body: string }> }
  cost?: { heading: string; cards: Array<{ title: string; body: string }> }
  faq?: { heading: string; cards: Array<{ title: string; body: string }> }
  closing: { title: string; lines: Array<{ label: string; value: string }>; footnote?: string }
}

function llmConfig() {
  const key = process.env.YX_DECK_LLM_KEY?.trim()
  const base = (process.env.YX_DECK_LLM_BASE ?? 'https://api.deepseek.com').replace(/\/+$/, '')
  const model = process.env.YX_DECK_LLM_MODEL ?? 'deepseek-chat'
  return { key, base, model }
}

/** LLM 是否已配置（UI 用来决定生成按钮可用态文案） */
export function llmReady(): boolean {
  return Boolean(llmConfig().key) || process.env.YX_DECK_LLM_MOCK === '1'
}

export async function chatOnce(system: string, user: string): Promise<string> {
  if (process.env.YX_DECK_LLM_MOCK === '1') return mockFixture()
  const { key, base, model } = llmConfig()
  if (!key) throw new Error('未配置文本模型。设置 YX_DECK_LLM_KEY / YX_DECK_LLM_BASE / YX_DECK_LLM_MODEL 后重试。')
  const r = await fetch(`${base}/v1/chat/completions`, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(600_000),
    headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
      temperature: 0.7,
      max_tokens: 8000,
      response_format: { type: 'json_object' },
    }),
  })
  if (!r.ok) throw new Error(`模型接口 ${r.status}：${(await r.text()).slice(0, 200)}`)
  const data = await r.json() as { choices?: Array<{ message?: { content?: string } }> }
  const content = data.choices?.[0]?.message?.content
  if (!content) throw new Error('模型返回为空')
  return content
}

function extractJson(text: string): GeneratedContent {
  // 模型偶尔包 markdown 围栏，剥掉再解析
  const cleaned = text.replace(/^```(?:json)?\s*/m, '').replace(/```\s*$/m, '').trim()
  const start = cleaned.indexOf('{')
  const end = cleaned.lastIndexOf('}')
  if (start < 0 || end <= start) throw new Error('模型返回里没有 JSON')
  const parsed = JSON.parse(cleaned.slice(start, end + 1)) as GeneratedContent
  // 最低限度结构校验：缺了骨架宁可报错也不出残缺 deck
  if (!parsed.cover?.title || !Array.isArray(parsed.schedule?.entries) || !Array.isArray(parsed.rules?.rules)) {
    throw new Error('模型返回的结构不完整（缺封面/日程/安全约定）')
  }
  return parsed
}

/**
 * 生成研学 deck 内容。
 * 最多两次尝试：任何一类失败（JSON 解析/结构残缺/违禁词）都把问题清单反馈给模型重写。
 * 小参数模型截断 JSON、漏字段是常态，只重试违禁词是不够的——压测实测结论。
 */
export async function generateContent(brief: string, pageCount?: number, facts: Facts = { stops: [] }, retry = true): Promise<{ content: GeneratedContent; retried: boolean }> {
  const extras = Math.max(0, (pageCount ?? 20) - 20)
  const lengthRule = extras
    ? `还须提供 details 数组，恰好 ${extras} 个独立的研学观察或实操要点，按活动顺序排列。每项有 heading（不超过14字）、body（50至70字具体做法）、bullets（两条注意事项）、photoScene（人物、动作与场地）。避免重复，不编造新行程。`
    : ''
  const system = `你是研学机构的课程文案。根据用户一句话描述，输出一本研学 PPT 的文字内容。
只输出 JSON，不要任何解释。结构严格按这个 schema（字段名照抄）：
${SCHEMA_HINT}

${STYLE_RULES}
每个实践任务的 heading 要用具体动作区分，不能重复课程主题。生成素材时要写齐上述章节与四个不同的实践任务，版式程序会按用户确认的总页数选取内容。各页 photoScene 应延续用户指定的摄影风格。只使用项目中的时间和学生人数。费用以学校通知为准，所有页面都不要出现金额和内部价格。
${lengthRule}`
  const user = `活动描述：${brief}`
  let lastError: Error | null = null
  for (let attempt = 0; attempt < (retry ? 2 : 1); attempt++) {
    const feedback = lastError
      ? `\n\n上次输出的问题：${lastError.message}。重写全部文案，严格遵守文案纪律和 schema，只输出 JSON。`
      : ''
    try {
      const content = extractJson(await chatOnce(system, user + feedback))
      useFacts(content, facts)
      const issues = lintCopy([JSON.stringify(content)])
      contentToSpecs(content, pageCount, facts)
      if (!issues.length) return { content, retried: attempt > 0 }
      lastError = new Error(`命中违禁词/感叹号：${issues.slice(0, 3).map((i) => `「${i.phrase}」`).join('、')}`)
    } catch (e) {
      if (e instanceof ReviewError) throw e
      lastError = e instanceof Error ? e : new Error(String(e))
    }
  }
  if (!retry) throw new Error('本次文案生成未完成，已停止，未重试。')
  throw new Error(`内容生成失败（已重试一次）：${lastError?.message ?? '未知错误'}`)
}

/** 把生成内容装配成页面 spec（版式结构程序定，照片 key 留待绑定）
 *  20 页业务章节流：封面→速览→背景→目标→目的地→日程→任务×4→分组→准备→安全→应急→师资→家校→评价→费用→FAQ→尾页
 *  split 页 photoSide 左右交替防单调；任务页按内容形态选版式 */
export function contentToSpecs(content: GeneratedContent, pageCount?: number, facts: Facts = { stops: [] }): Array<Omit<SlideSpec, 'treatment' | 'seed'>> {
  const specs: Array<Omit<SlideSpec, 'treatment' | 'seed'>> = []
  let splitFlip = false
  // split 辅助：左右交替 + 统一 kicker
  const cardPage = (kicker: string, sec?: { heading: string; intro?: string; cards: Array<{ title: string; body: string }> }) => {
    if (!sec?.cards?.length) return
    splitFlip = !splitFlip
    specs.push({
      kind: 'split', kicker, heading: sec.heading, intro: sec.intro,
      cards: sec.cards.slice(0, 3),
      photoSide: splitFlip ? 'right' : undefined,
    })
  }

  specs.push({
    kind: 'cover', kicker: '研学课程方案',
    title: content.cover.title, subtitle: content.cover.subtitle,
    facts: content.cover.facts,
    photoScene: content.cover.photoScene,
  })
  specs.push({
    kind: 'stats', kicker: '行程速览',
    heading: content.stats.heading, stats: content.stats.stats.slice(0, 4),
    note: content.stats.note,
  })
  cardPage('课程背景', content.background)
  cardPage('课程目标', content.goals)
  if (content.venue?.body) {
    specs.push({
      kind: 'collage', kicker: '目的地', heading: content.venue.heading,
      body: content.venue.body, bullets: (content.venue.bullets ?? []).slice(0, 4),
      photoScene: content.venue.photoScene,
    })
  }
  const schedule = timelines(content.schedule.entries, facts)
  checkCapacity(schedule.length, pageCount)
  specs.push(...schedule)
  const titles = taskHeadings(content.tasks.slice(0, 4))
  content.tasks.slice(0, 4).forEach((task, i) => {
    if (task.cards?.length) {
      splitFlip = !splitFlip
      specs.push({
        kind: 'split', kicker: `实践任务 0${i + 1}`, heading: titles[i]!,
        cards: task.cards.slice(0, 3), photoSide: splitFlip ? 'right' : undefined,
        photoScene: task.photoScene,
      })
    } else {
      specs.push({
        kind: 'collage', kicker: `实践任务 0${i + 1}`, heading: titles[i]!,
        body: task.body ?? '', bullets: (task.bullets ?? []).slice(0, 4),
          photoScene: task.photoScene,
      })
    }
  })
  if (pageCount && pageCount > 20) {
    const more = content.details ?? []
    const headings = new Set(content.tasks.map(task => task.heading.trim()))
    for (const item of more.slice(0, pageCount - 20)) {
      const heading = item.heading?.trim()
      if (!heading || !item.body?.trim() || headings.has(heading)) throw new Error('实践细节缺少内容或标题重复')
      headings.add(heading)
      specs.push({ kind: 'collage', kicker: '实践细节', heading, body: item.body,
        bullets: (item.bullets ?? []).slice(0, 3), photoScene: item.photoScene })
    }
  }
  cardPage('组织安排', content.grouping)
  cardPage('行前准备', content.preparation)
  specs.push({
    kind: 'rules', kicker: '安全须知', heading: content.rules.heading,
    rules: content.rules.rules.slice(0, 6),
  })
  cardPage('应急预案', content.emergency)
  cardPage('师资与照护', content.staffing)
  cardPage('家校沟通', content.communication)
  cardPage('评价与成果', content.evaluation)
  cardPage('费用说明', content.cost)
  cardPage('常见问题', content.faq)
  specs.push({
    kind: 'closing', title: content.closing.title,
    lines: content.closing.lines.slice(0, 4), footnote: content.closing.footnote,
  })
  const selected = fitPages(specs, pageCount)
  if (pageCount !== undefined && (selected.some(p => !String((p as any).title || (p as any).heading || '').trim()) ||
    !content.rules.rules.length || !schedule.length || !content.tasks.length || !content.closing.lines.length ||
    selected.some(p => /待生成|这个项目还没有内容/.test(JSON.stringify(p))))) {
    throw new Error('文案含占位符或缺少标题、日程、任务、安全、结尾内容')
  }
  review(selected, facts)
  return selected
}

/** Mock fixture：无 key 时的全链路测试用 */
function mockFixture(): string {
  return JSON.stringify({
    cover: { title: '茶文化一日研学', subtitle: '四年级 · 西山茶园', facts: ['2026年4月15日（周三）', '38名学生', '4名带队教师', '1日往返'] },
    stats: { heading: '一天的安排，一页看懂', stats: [
      { value: '1日', label: '课程时长', caption: '8:00 学校集合，16:30 返校交接' },
      { value: '38人', label: '参加学生', caption: '四年级两个班，分 6 个小组' },
      { value: '3个', label: '实践任务', caption: '采茶、炒茶、茶艺记录' },
      { value: '2次', label: '集中清点', caption: '进园后、离园前各一次' },
    ], note: '采茶在露天茶园进行，小雨照常，大雨改室内制茶体验。' },
    goals: { heading: '学生能带走的三样东西', intro: '目标不定成口号。每一项当天结束时都能检查。', cards: [
      { title: '说清一片叶子怎么变成茶', body: '能按顺序说出采摘、杀青、揉捻、干燥四步，不要求背名词，用自己的话讲。' },
      { title: '亲手采一筐嫩芽', body: '每人采满小竹篮一层，学会一芽一叶的摘法，掐不是拽。' },
      { title: '留下一份茶园观察记录', body: '每人至少记录 3 种茶园里看到的植物或工具，回校课堂交流用。' },
    ] },
    schedule: { entries: [
      { time: '08:00', title: '学校集合出发', detail: '清点人数，车上讲安全约定和分组' },
      { time: '09:20', title: '茶园入门讲解', detail: '听茶农讲茶树品种和采摘标准' },
      { time: '09:50', title: '任务一：采茶体验', detail: '小组分区采摘，茶农巡回纠正手法' },
      { time: '11:30', title: '午餐休整', detail: '园内指定区域，自带水壶' },
      { time: '13:00', title: '任务二：炒茶观摩与体验', detail: '看杀青演示，戴手套体验揉捻' },
      { time: '14:40', title: '任务三：茶艺观察记录', detail: '看茶艺演示，完成观察记录单' },
      { time: '15:40', title: '分享整理', detail: '每组两分钟，说一个最意外的发现' },
      { time: '16:30', title: '返校交接', detail: '清点人数，家长接送点交接' },
    ] },
    tasks: [
      { heading: '采茶：一芽一叶有讲究', body: '不是摘叶子那么简单。每组一片茶行，茶农先示范：一芽一叶，指尖掐断，不能拽。摘错的嫩芽茶农会挑出来讲为什么不能用。', bullets: ['小组行动，不出茶行边界', '先看清再下手，宁可慢', '竹篮采满一层就算完成'], photoScene: '学生戴草帽在茶园弯腰采茶，竹篮，近景手部' },
      { heading: '炒茶：两百度铁锅边的学问', cards: [
        { title: '观摩', body: '隔着安全线看师傅杀青：手在两百度的锅里翻抖茶叶，学生记录看到的动作。' },
        { title: '体验', body: '戴隔热手套揉捻已经放凉的茶叶，两人一组轮流，老师盯着安全。' },
        { title: '记录', body: '把杀青、揉捻、干燥三步各写一句自己的理解，写进任务单。' },
      ], photoScene: '学生围在炒茶锅边看师傅翻茶叶' },
    ],
    rules: { heading: '六条约定，出发前一天讲一遍', rules: [
      { title: '不离队', body: '全程小组行动。去洗手间先告诉组长，组长报告带队老师。' },
      { title: '不奔跑', body: '茶园小路窄且湿滑，全程走路。下坡扶栏杆。' },
      { title: '听清点', body: '进园后、离园前各清点一次。听到集合哨声马上到集合点。' },
      { title: '守规程', body: '炒茶区不越安全线，揉捻必须戴手套，听老师指挥。' },
      { title: '注意饮食', body: '自带水壶。午餐在指定区域，不采摘食用园中任何植物。' },
      { title: '有事报告', body: '身体不舒服、被虫咬、和同学走散，第一时间找带队老师。' },
    ] },
    closing: { title: '回校之后', lines: [
      { label: '课堂交流', value: '次周劳动课用 1 课时交流观察记录' },
      { label: '成果回收', value: '任务单和茶叶小样由劳动老师收齐' },
      { label: '家校反馈', value: '活动照片和说明当天发班级群' },
    ], footnote: '具体安排以出团通知书为准' },
  })
}
