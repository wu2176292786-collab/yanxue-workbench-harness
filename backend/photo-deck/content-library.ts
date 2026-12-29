/**
 * 内容库：航天一日研学示例内容 + 照片库 + deck 结构装配。
 * spec 里照片用 key 引用（不用绝对路径）——工作区换图只是换 key。
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { join, dirname, basename } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { SlideSpec } from '../../plugins/study-photo-deck/src/deck-builder.ts'
import { rng, suitableTreatments, type TreatmentKind } from '../../plugins/study-photo-deck/src/treatments.ts'

const here = dirname(fileURLToPath(import.meta.url))
export const pluginDir = join(here, '..')
export const photoCacheDir = join(pluginDir, '.photo-cache')

/** 照片库：key → 提示词标签（文件按 prompt hash 命名，靠 .prompt.txt 反查匹配） */
export const SHOTS: Record<string, string> = {
  cover: '学生仰望火箭展品（背影）',
  hallWide: '大厅全景 学生穿行展区',
  engine: '蹲看火箭发动机喷口',
  discuss: '卫星模型前小组讨论',
  walking: '老师带队走廊行进',
  writing: '返回舱前写观察记录',
  suitcase: '宇航服展柜前指点',
  rocketMake: '教室里组装水火箭',
  launch: '广场观看水火箭发射',
  closing: '球幕影院躺看星空',
  counting: '门口清点队伍',
}

/** 照片 key → 缓存文件路径（按提示词摘要匹配缓存文件名） */
interface UserPhoto { key: string; label: string; path: string }

const userPhotosFile = (cacheDir: string) => join(cacheDir, 'user-photos.json')

/** 用户在工作区里生成的照片（持久化在 user-photos.json，按用户分目录） */
export function userPhotos(cacheDir: string = photoCacheDir): UserPhoto[] {
  const f = userPhotosFile(cacheDir)
  return existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) as UserPhoto[] : []
}

export function addUserPhoto(entry: UserPhoto, cacheDir: string = photoCacheDir) {
  mkdirSync(cacheDir, { recursive: true })
  const all = userPhotos(cacheDir).filter((p) => p.key !== entry.key)
  all.push(entry)
  writeFileSync(userPhotosFile(cacheDir), JSON.stringify(all, null, 2))
}

export function photoLibrary(cacheDir: string = photoCacheDir): Array<{ key: string; label: string; path: string }> {
  // 缓存文件命名是 prompt hash，无法反推 key——靠生成顺序的映射文件。
  // 路径纪律：user-photos 里可能存着生成时代的绝对路径（容器/他机失效），
  // 一律只取文件名、按当前运行环境的目录重组——缓存文件本来就是平铺存放的。
  // 2026-12-18 起不再混入共享库存：库存是航天演示时代的单一主题图，
  // 任何非航天项目里它们既是错配的页面图、又是候选面板里的噪声
  // （红色研学项目被推荐宇航员，用户原话"什么狗屎配图"）。
  // 照片要么本项目生成/入库，要么没有——没有就渲染降级版式，不拿错图充数。
  const mine = userPhotos(cacheDir).map((p) => ({ ...p, path: join(cacheDir, basename(p.path)) }))
  return mine.reverse()
}

export function writePhotoKeyMap(map: Record<string, string>) {
  writeFileSync(join(photoCacheDir, 'key-map.json'), JSON.stringify(map, null, 2))
}

/** spec 里的 photo key 解析为路径 */
export function resolvePhotos(specs: SlideSpec[], lib: Array<{ key: string; path: string }>): SlideSpec[] {
  const byKey = Object.fromEntries(lib.map((e) => [e.key, e.path]))
  const resolve = (p: string) => { if (!p) return ''; if (byKey[p]) return byKey[p]!; return p.startsWith('/') && existsSync(p) ? p : '' }
  return specs.map((spec) => {
    const out = { ...spec } as Record<string, unknown>
    if (typeof out.photo === 'string') out.photo = resolve(out.photo as string)
    if (Array.isArray(out.photos)) out.photos = (out.photos as string[]).map(resolve)
    return out as SlideSpec
  })
}

// ── 内容模板（航天一日研学，平实教研口吻） ──────────────────

export interface ContentTemplate {
  id: string
  priority: number // 页数少时优先保留小的
  make: () => Omit<SlideSpec, 'treatment' | 'seed'>
}

export const CONTENT_TEMPLATES: ContentTemplate[] = [
  {
    id: 'stats', priority: 1,
    make: () => ({
      kind: 'stats',
      kicker: '行程速览',
      heading: '一天的安排，一页看懂',
      stats: [
        { value: '1日', label: '课程时长', caption: '8:00 学校集合，16:30 返校交接' },
        { value: '38人', label: '参加学生', caption: '四年级两个班，分 6 个小组' },
        { value: '3个', label: '实践任务', caption: '观察记录、动手制作、分享整理' },
        { value: '2次', label: '集中清点', caption: '入馆后、离馆前各一次' },
      ],
      note: '全部环节在室内或馆外广场进行，雨天不影响执行。',
      photo: 'hallWide',
    }),
  },
  {
    id: 'goals', priority: 2,
    make: () => ({
      kind: 'split',
      kicker: '课程目标',
      heading: '学生能带走的三样东西',
      intro: '目标不定成口号。每一项都能在当天结束时检查：做到了没有，一看便知。',
      cards: [
        { title: '看懂火箭为什么能上天', body: '能用自己的话说出推力、燃料和多级火箭的作用，不要求背名词，说错也没关系，回校课上再补。' },
        { title: '完成一次水火箭制作与试射', body: '两人一组完成箭体组装，记录发射角度和飞行距离，数据写进任务单。' },
        { title: '留下一份观察记录单', body: '每人至少记录 3 件展品的用途和原理。记录单回校后要收，作为课堂交流的素材。' },
      ],
      photo: 'discuss',
    }),
  },
  {
    id: 'schedule', priority: 3,
    make: () => ({
      kind: 'timeline',
      kicker: '日程安排',
      heading: '当天日程',
      entries: [
        { time: '08:00', title: '学校集合出发', detail: '清点人数，车上说明安全约定和分组' },
        { time: '09:00', title: '入馆集体参观', detail: '跟讲解员看火箭实物、返回舱和宇航服' },
        { time: '10:20', title: '任务一：展馆观察', detail: '小组领任务单，分展区记录答案' },
        { time: '11:30', title: '午餐休整', detail: '馆内指定区域，自带水壶' },
        { time: '13:00', title: '任务二：水火箭制作', detail: '创客教室，两人一组，40分钟完成' },
        { time: '14:30', title: '户外试射', detail: '馆外广场，按小组轮流，记录数据' },
        { time: '15:30', title: '任务三：分享整理', detail: '每组两分钟，说一个最意外的发现' },
        { time: '16:30', title: '返校交接', detail: '清点人数，家长接送点交接' },
      ],
      photo: 'walking',
    }),
  },
  {
    id: 'observe', priority: 4,
    make: () => ({
      kind: 'collage',
      kicker: '实践任务 01',
      heading: '展馆观察：带着问题看展品',
      body: '不是走马观花。每组一张任务单，三个问题对应三个展区：火箭为什么分成好几节？返回舱外壁为什么是烧焦的？宇航服为什么做那么厚？找到答案就记下来，找不到就问讲解员。',
      bullets: ['小组行动，不单独离队', '先看说明牌，再动笔记录', '任务单回校后回收讲评'],
      photos: ['writing', 'suitcase', 'discuss'],
    }),
  },
  {
    id: 'rocket', priority: 5,
    make: () => ({
      kind: 'split',
      kicker: '实践任务 02',
      heading: '水火箭：做出来，放上天',
      photoSide: 'right',
      cards: [
        { title: '材料', body: '每人一套：饮料瓶、胶带、尾翼卡纸、打气筒和发射架由教室统一提供，不用自带工具。' },
        { title: '要求', body: '两人一组分工：一人做箭体，一人做尾翼，最后一起组装。老师只看安全和密封，不代做。' },
        { title: '试射', body: '广场轮流发射，每组两次机会。记录角度和飞行距离，最远的一组讲讲他们怎么调的角度。' },
      ],
      photo: 'rocketMake',
    }),
  },
  {
    id: 'rules', priority: 6,
    make: () => ({
      kind: 'rules',
      kicker: '安全须知',
      heading: '六条约定，出发前一天讲一遍',
      rules: [
        { title: '不离队', body: '全程小组行动。去洗手间要先告诉组长，组长报告带队老师。' },
        { title: '不推挤', body: '展区和楼梯靠右走，不跑。人多时原地等，不插队。' },
        { title: '听清点', body: '入馆后、离馆前各清点一次。听到集合哨声，马上到集合点。' },
        { title: '守规则', body: '创客教室的工具按老师示范使用，剪刀、打气筒不私自拆装。' },
        { title: '注意饮食', body: '自带水壶。午餐在指定区域，不购买馆内零食摊食品。' },
        { title: '有事报告', body: '身体不舒服、和同学走散、物品丢失，第一时间找带队老师。' },
      ],
      photo: 'counting',
    }),
  },
  {
    id: 'evaluation', priority: 7,
    make: () => ({
      kind: 'split',
      kicker: '课程评价',
      heading: '怎么知道学生学会了',
      intro: '不考试、不打分。看三样东西，都是当天自然产生的材料。',
      cards: [
        { title: '观察记录单', body: '每人一份，看记录的展品数量和内容是不是自己观察出来的，不看字迹好坏。' },
        { title: '水火箭试射数据', body: '每组的角度和距离记录，看有没有真实测量，不看飞得远近。' },
        { title: '分享发言', body: '每组两分钟的发现分享，能讲出具体细节就算达标。' },
      ],
      photo: 'launch',
    }),
  },
  {
    id: 'gallery', priority: 8,
    make: () => ({
      kind: 'collage',
      kicker: '活动剪影',
      heading: '值得发班级群的瞬间',
      body: '带队老师随手拍，不用摆拍。挑照片的标准只有一条：能看出学生在做事，而不是在拍照。',
      bullets: ['每组至少一张工作照', '清点、集合不拍特写', '当天打包发群，配一句话说明'],
      photos: ['engine', 'writing', 'launch'],
    }),
  },
]

/** 封面/尾页（页数变化时始终保留） */
/**
 * 新项目/新工作区的初始占位内容（2026-12-18 实证后改）。
 * 曾经的首装内容是完整的「航天科技一日研学」成稿——用户在红色/婺源项目里看到航天，
 * 第一反应是"数据串了"。现在首装用中性的待生成脚手架：版式齐全可以手工编辑，
 * 但每一页都明确写着"还没有内容、怎么生成"，不冒充任何真实研学方案。
 */
export function makePlaceholderCover(): Omit<SlideSpec, 'treatment' | 'seed'> {
  return {
    kind: 'cover',
    kicker: '研学演示 PPT',
    title: '这个项目还没有内容',
    subtitle: '让研学 Agent 从方案取材生成，或手工编辑',
    facts: ['在「内容」面板描述活动', '或对话里说「做成PPT」', '生成后此页自动替换'],
  }
}

export function makePlaceholderClosing(): Omit<SlideSpec, 'treatment' | 'seed'> {
  return {
    kind: 'closing',
    title: '回校之后',
    lines: [
      { label: '课堂交流', value: '待生成——生成后这里是成果延伸安排' },
      { label: '成果回收', value: '待生成' },
      { label: '家校反馈', value: '待生成' },
    ],
    footnote: '各页内容为占位脚手架，生成或编辑后自动替换',
  }
}

/** 占位内容模板：页类型对照标准 deck 流，正文全部是生成引导。 */
export const PLACEHOLDER_TEMPLATES: ContentTemplate[] = [
  {
    id: 'ph-stats', priority: 1,
    make: () => ({
      kind: 'stats',
      kicker: '行程速览',
      heading: '行程速览（待生成）',
      stats: [
        { value: '—', label: '课程时长', caption: '生成后显示起止时间' },
        { value: '—', label: '参加学生', caption: '生成后显示人数分组' },
        { value: '—', label: '实践任务', caption: '生成后显示任务数' },
        { value: '—', label: '集中清点', caption: '生成后显示清点时机' },
      ],
      note: '让研学 Agent 从本项目的方案/手册取材生成，或在右侧「内容」面板输入活动描述。',
    }),
  },
  {
    id: 'ph-background', priority: 2,
    make: () => ({
      kind: 'split',
      kicker: '课程背景',
      heading: '为什么安排这次研学（待生成）',
      intro: '这一页放课程背景：课标要求、学情需要、地方资源。生成后自动填充。',
      cards: [
        { title: '课标要求', body: '待生成——方案「课程背景」模块的内容会出现在这里。' },
        { title: '学情需要', body: '待生成。' },
        { title: '地方资源', body: '待生成。' },
      ],
    }),
  },
  {
    id: 'ph-goals', priority: 3,
    make: () => ({
      kind: 'split',
      kicker: '课程目标',
      heading: '学生能带走的三样东西（待生成）',
      intro: '目标不定成口号，每一项当天结束时都能检查。生成后自动填充。',
      cards: [
        { title: '目标一', body: '待生成——方案「课程目标」模块的内容会出现在这里。' },
        { title: '目标二', body: '待生成。' },
        { title: '目标三', body: '待生成。' },
      ],
    }),
  },
  {
    id: 'ph-schedule', priority: 4,
    make: () => ({
      kind: 'timeline',
      kicker: '日程安排',
      heading: '当天日程（待生成）',
      entries: [
        { time: '--:--', title: '待生成', detail: '课程行程里的时段表会出现在这里' },
        { time: '--:--', title: '待生成', detail: '逐条对应，时间地点照抄方案' },
        { time: '--:--', title: '待生成', detail: '生成后自动填充' },
      ],
    }),
  },
  {
    id: 'ph-task', priority: 5,
    make: () => ({
      kind: 'collage',
      kicker: '实践任务',
      heading: '实践任务（待生成）',
      body: '这一页放学生的实践任务：怎么做、什么标准、老师怎么验收。方案「研学任务单」和手册里的任务会出现在这里。',
      bullets: ['怎么做——待生成', '什么标准——待生成', '怎么验收——待生成'],
    }),
  },
  {
    id: 'ph-rules', priority: 6,
    make: () => ({
      kind: 'rules',
      kicker: '安全约定',
      heading: '安全约定（待生成）',
      rules: [
        { title: '待生成', body: '方案「安全注意事项」的内容会出现在这里。' },
        { title: '待生成', body: '生成后自动填充。' },
        { title: '待生成', body: '生成后自动填充。' },
        { title: '待生成', body: '生成后自动填充。' },
        { title: '待生成', body: '生成后自动填充。' },
        { title: '待生成', body: '生成后自动填充。' },
      ],
    }),
  },
  {
    id: 'ph-prep', priority: 7,
    make: () => ({
      kind: 'split',
      kicker: '行前准备',
      heading: '行前准备（待生成）',
      intro: '知识准备、物资准备、纪律预告。生成后自动填充。',
      cards: [
        { title: '知识准备', body: '待生成。' },
        { title: '物资准备', body: '待生成。' },
        { title: '纪律预告', body: '待生成。' },
      ],
    }),
  },
  {
    id: 'ph-cost', priority: 8,
    make: () => ({
      kind: 'split',
      kicker: '费用说明',
      heading: '费用与说明（待生成）',
      intro: '费用包含/不包含/退费规则。策划里的成本明细会出现在这里。',
      cards: [
        { title: '费用包含', body: '待生成。' },
        { title: '不包含', body: '待生成。' },
        { title: '退费规则', body: '待生成。' },
      ],
    }),
  },
]

export function makeCover(): Omit<SlideSpec, 'treatment' | 'seed'> {
  return {
    kind: 'cover',
    kicker: '研学课程方案',
    title: '航天科技一日研学',
    subtitle: '四年级 · 市航天科技馆',
    facts: ['2026年4月15日（周三）', '38名学生', '4名带队教师', '1日往返'],
    photo: 'cover',
  }
}

export function makeClosing(): Omit<SlideSpec, 'treatment' | 'seed'> {
  return {
    kind: 'closing',
    title: '回校之后',
    lines: [
      { label: '课堂交流', value: '次周科学课用 1 课时交流观察记录' },
      { label: '成果回收', value: '任务单和试射数据由科学老师收齐' },
      { label: '家校反馈', value: '活动照片和说明当天发班级群' },
    ],
    footnote: '具体安排以出团通知书为准',
    photo: 'closing',
  }
}

// ── deck 装配：页数 + 随机特效分配 ──────────────────────────

export interface DeckState {
  title: string
  theme: string
  deckSeed: number
  pages: SlideSpec[]
}

/**
 * 按页数装配 deck：
 * - 封面/尾页固定；内容页按 priority 取前 n-2 个，超出则循环补足
 * - 特效分配：deckSeed 驱动的洗牌，内容页随机分到 撕纸/邮票/拍立得/胶片/羽化 之一
 * - 同一 deckSeed 下分配结果稳定，重掷才变化
 */
export function assembleDeck(pageCount: number, deckSeed: number, existing?: SlideSpec[]): SlideSpec[] {
  const contentCount = Math.max(1, pageCount - 2)
  // 首装（没有任何既有内容）用中性的待生成脚手架——曾经用航天成稿模板，
  // 用户在新项目里看到「航天科技一日研学」会以为数据串了（2026-12-18 生产实证）。
  // CONTENT_TEMPLATES 保留导出仅供测试对照，不再参与装配。
  const sorted = [...PLACEHOLDER_TEMPLATES].sort((a, b) => a.priority - b.priority)

  // 保留纪律（压测实证后的修正）：封面/尾页/内容页全部按位保留——
  // 用户编辑和 LLM 生成的内容在改页数时一页都不许丢。
  // 扩充出来的新位置循环克隆既有内容页（深拷贝, 重新掷特效）；
  // 没有任何既有内容时才退回模板库（首次装配）。
  const existingCover = existing?.[0]?.kind === 'cover' ? existing[0] : undefined
  const lastExisting = existing?.length ? existing[existing.length - 1] : undefined
  const existingClosing = lastExisting?.kind === 'closing' ? lastExisting : undefined
  const existingContent = existing ? existing.slice(1, existingClosing ? -1 : undefined) : []

  const pages: SlideSpec[] = [(existingCover ?? makePlaceholderCover()) as SlideSpec]

  // 特效洗牌：按版式的照片框比例选适配池，保证相邻页不重复
  const rand = rng(deckSeed)
  // 各版式照片框的宽高比（实测几何）
  const ASPECT: Record<string, number> = { split: 0.69, timeline: 0.55, stats: 4.84, rules: 6.5 }
  const pickTreatment = (kind: string, prev?: TreatmentKind): TreatmentKind => {
    const pool = kind === 'collage' ? ['torn', 'stamp', 'polaroid'] as const : suitableTreatments(ASPECT[kind] ?? 1.2)
    let t = pool[Math.floor(rand() * pool.length)]!
    let guard = 0
    while (t === prev && guard++ < 6) t = pool[Math.floor(rand() * pool.length)]!
    return t
  }

  let prevT: TreatmentKind | undefined
  for (let i = 0; i < contentCount; i++) {
    let page: SlideSpec
    if (existingContent[i]) {
      page = existingContent[i]!
    } else if (existingContent.length) {
      // 扩充位：克隆既有内容页（保持主题域一致）, 特效重掷避免雷同
      page = structuredClone(existingContent[i % existingContent.length]!) as SlideSpec
      delete page.treatment
      delete page.seed
    } else {
      page = sorted[i % sorted.length]!.make() as SlideSpec
    }
    if (!page.treatment) {
      page.treatment = pickTreatment(page.kind, prevT)
      page.seed = Math.floor(rand() * 90000) + 1000
    }
    prevT = page.treatment
    pages.push(page)
  }
  pages.push((existingClosing ?? makePlaceholderClosing()) as SlideSpec)
  return pages
}
