/**
 * 演示：生成一份「航天科技一日研学」实景照片 PPT。
 * 用法：source ~/yx-work/keys/photo-deck.env && node scripts/generate-demo.ts
 */
import { mkdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { generatePhotos } from '../src/photo-client.ts'
import { buildDeck, type SlideSpec } from '../src/deck-builder.ts'
import { setFontFace } from '../src/layouts.ts'
import { embedEastAsianFont } from '../src/postprocess-font.ts'

// QA 渲染环境无微软雅黑时，用替代字体验收（交付字体不变）：YX_DECK_QA_FONT='PingFang SC'
if (process.env.YX_DECK_QA_FONT) setFontFace(process.env.YX_DECK_QA_FONT)
import { deepSpace } from '../src/palette.ts'

const here = dirname(fileURLToPath(import.meta.url))
const outDir = join(here, '..', 'out')
const cacheDir = join(here, '..', '.photo-cache')
mkdirSync(outDir, { recursive: true })

// ── 照片清单：纪实抓拍，同一场馆、同一批学生的连续感 ──────────
// 统一主体：穿浅蓝校服戴红领巾的中国小学生，航天科技馆研学。
// 提示词保持简短——上游对长指令会误判成编辑请求（实测教训）。
const STYLE = 'Chinese elementary students in blue uniforms with red scarves at a space science museum in China.'
const shots = {
  cover: `${STYLE} Children looking up in awe at a towering rocket exhibit, viewed from behind.`,
  hallWide: `${STYLE} Wide view, students walking among spacecraft exhibits under a large suspended Earth model.`,
  engine: `${STYLE} Two children crouching to examine a large rocket engine nozzle display.`,
  discuss: `${STYLE} Three students discussing in front of a satellite model, one holding a worksheet.`,
  walking: `${STYLE} Students walking in line with their teacher along the museum corridor.`,
  writing: `${STYLE} A student writing notes on a worksheet in front of a space capsule exhibit.`,
  suitcase: `${STYLE} Children gathered at a glass case with a white astronaut spacesuit, one girl pointing.`,
  rocketMake: `${STYLE} Two students at a classroom table assembling a water rocket from plastic bottles.`,
  launch: `Chinese elementary students in blue uniforms on an outdoor plaza watching a small water rocket launching, blue sky.`,
  closing: `${STYLE} Students lying on the floor of a dark planetarium looking up at projected stars, dim blue light.`,
  counting: `${STYLE} A teacher with a small flag counting her line of students at the museum entrance.`,
}

console.log('[1/3] 生成实景照片（首次约需 3-4 分钟，之后走缓存）…')
const keys = Object.keys(shots) as Array<keyof typeof shots>
const paths = await generatePhotos(
  keys.map((k) => ({ scene: shots[k], cacheDir })),
  3,
)
const img = Object.fromEntries(keys.map((k, i) => [k, paths[i]!])) as Record<keyof typeof shots, string>
console.log('  照片就绪:', paths.length, '张')

// ── 内容：平实、具体、像教研组写出来的 ──────────────────────
console.log('[2/3] 组装 PPT…')
const specs: SlideSpec[] = [
  {
    kind: 'cover',
    kicker: '研学课程方案',
    title: '航天科技一日研学',
    subtitle: '四年级 · 市航天科技馆',
    facts: ['2026年4月15日（周三）', '38名学生', '4名带队教师', '1日往返'],
    photo: img.cover,
  },
  {
    kind: 'stats', treatment: 'film', seed: 22,
    heading: '行程速览',
    stats: [
      { value: '1日', label: '课程时长', caption: '8:00 学校集合，16:30 返校交接' },
      { value: '38人', label: '参加学生', caption: '四年级两个班，分 6 个小组' },
      { value: '3个', label: '实践任务', caption: '观察记录、动手制作、分享整理' },
      { value: '2次', label: '集中清点', caption: '入馆后、离馆前各一次' },
    ],
    note: '全部环节在室内或馆外广场进行，雨天不影响执行。',
    photo: img.hallWide,
  },
  {
    kind: 'section',
    number: '01',
    title: '课程目标',
    items: ['看懂火箭的基本原理', '完成一次制作与试射', '留下一份观察记录'],
    photo: img.engine,
  },
  {
    kind: 'split', treatment: 'polaroid', seed: 11,
    kicker: '课程目标',
    heading: '学生能带走的三样东西',
    intro: '目标不定成口号。每一项都能在当天结束时检查：做到了没有，一看便知。',
    cards: [
      { title: '看懂火箭为什么能上天', body: '能用自己的话说出推力、燃料和多级火箭的作用，不要求背名词，说错也没关系，回校课上再补。' },
      { title: '完成一次水火箭制作与试射', body: '两人一组完成箭体组装，记录发射角度和飞行距离，数据写进任务单。' },
      { title: '留下一份观察记录单', body: '每人至少记录 3 件展品的用途和原理。记录单回校后要收，作为课堂交流的素材。' },
    ],
    photo: img.discuss,
  },
  {
    kind: 'section',
    number: '02',
    title: '日程与任务',
    items: ['上午：参观与观察记录', '下午：制作、试射与分享', '两次清点，全程小组行动'],
    photo: img.walking,
  },
  {
    kind: 'timeline', treatment: 'torn', seed: 33,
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
    photo: img.walking,
  },
  {
    kind: 'collage', treatment: 'stamp', seed: 44,
    kicker: '实践任务 01',
    heading: '展馆观察：带着问题看展品',
    body: '不是走马观花。每组一张任务单，三个问题对应三个展区：火箭为什么分成好几节？返回舱外壁为什么是烧焦的？宇航服为什么做那么厚？找到答案就记下来，找不到就问讲解员。',
    bullets: ['小组行动，不单独离队', '先看说明牌，再动笔记录', '任务单回校后回收讲评'],
    photos: [img.writing, img.suitcase, img.discuss],
  },
  {
    kind: 'split', treatment: 'polaroid', seed: 11,
    kicker: '实践任务 02',
    heading: '水火箭：做出来，放上天',
    photoSide: 'right',
    cards: [
      { title: '材料', body: '每人一套：饮料瓶、胶带、尾翼卡纸、打气筒和发射架由教室统一提供，不用自带工具。' },
      { title: '要求', body: '两人一组分工：一人做箭体，一人做尾翼，最后一起组装。老师只看安全和密封，不代做。' },
      { title: '试射', body: '广场轮流发射，每组两次机会。记录角度和飞行距离，最远的一组讲讲他们怎么调的角度。' },
    ],
    photo: img.rocketMake,
  },
  {
    kind: 'rules', treatment: 'fade', seed: 55,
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
    photo: img.counting,
  },
  {
    kind: 'split', treatment: 'polaroid', seed: 11,
    kicker: '课程评价',
    heading: '怎么知道学生学会了',
    intro: '不考试、不打分。看三样东西，都是当天自然产生的材料。',
    cards: [
      { title: '观察记录单', body: '每人一份，看记录的展品数量和内容是不是自己观察出来的，不看字迹好坏。' },
      { title: '水火箭试射数据', body: '每组的角度和距离记录，看有没有真实测量，不看飞得远近。' },
      { title: '分享发言', body: '每组两分钟的发现分享，能讲出具体细节就算达标。' },
    ],
    photo: img.launch,
  },
  {
    kind: 'closing',
    title: '回校之后',
    lines: [
      { label: '课堂交流', value: '次周科学课用 1 课时交流观察记录' },
      { label: '成果回收', value: '任务单和试射数据由科学老师收齐' },
      { label: '家校反馈', value: '活动照片和说明当天发班级群' },
    ],
    footnote: '具体安排以出团通知书为准',
    photo: img.closing,
  },
]

const out = join(outDir, '航天科技一日研学-实景演示.pptx')
const result = await buildDeck(specs, deepSpace, out)
await embedEastAsianFont(out)
console.log('[3/3] 完成')
console.log('  文件:', result.path)
console.log('  页数:', result.pages)
if (result.copyIssues.length) {
  console.log('  ⚠️ 文案纪律命中:')
  for (const issue of result.copyIssues) console.log(`    - 「${issue.phrase}」: ${issue.text}`)
} else {
  console.log('  文案纪律检查通过（无 AI 腔/感叹号）')
}
if (result.warnings.length) {
  console.log('  ⚠️ 版面警告:')
  for (const w of result.warnings) console.log('    -', w)
} else {
  console.log('  版面自检通过')
}
