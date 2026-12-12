/**
 * 真实策划数据夹具：用 study-mock 后端自己的写入函数造一份策划文档，再取快照。
 *
 * 单元测试和渲染校验脚本共用这一份，避免两边各造一套假数据、日后走样。
 * 金额、过期标记、质检结论都由后端算，这里只负责喂真实合理的业务内容。
 */
import assert from 'node:assert/strict'
import {
  seedDoc,
  type PlanningDoc,
} from '../../../study-mock/server/src/planning/model.ts';
import { applyPatch, recordReview, registerArtifact, snapshotOf } from '../../../study-mock/server/src/planning/service.ts';

export const NOW = Date.UTC(2026, 4, 20, 3, 0, 0)
export const PROJECT_NAME = '贵阳实验小学喀斯特地质研学'

export interface FixtureOptions {
  /** 少写一个模块（m12），用来验证「缺模块」这条诚实口径。 */
  missingModule?: boolean
  /** 写完之后再改课程主题，让依赖主题的模块被后端标成过期。 */
  stale?: boolean
  /** 关掉 Agent 写「待确认」需求那一步，得到一份模块齐全、不过期的干净样本。 */
  agentPending?: boolean
}

const MODULE_TEXT: Record<string, string> = {
  m01: '## 课程背景\n\n贵州荔波拥有世界自然遗产地喀斯特地貌，溶洞、地下河、天生桥集中分布，是开展地质科考的天然课堂。\n本课程把课本里的岩石圈知识放进真实的地质剖面里。',
  m02: '实施对象为贵阳实验小学五年级 120 名学生，带队教师 8 人。\n学生已学过岩石与矿物的基础内容，能使用放大镜和记录表。',
  m03: '## 主题说明\n\n课程主题为「喀斯特地质科考」，以地貌观察、水质采样和成果汇报为主线。',
  m04: '课程地点为贵州荔波小七孔景区及周边地质观察点。\n- 小七孔古桥与响水河河谷\n- 茂兰喀斯特原始森林步道',
  m05: '- 知识与理解：能辨认喀斯特地貌的典型形态并说明成因\n- 过程与方法：会使用地质记录表完成一次完整观察\n- 情感态度：形成保护地质遗迹的意识',
  m06:
    '三天两夜，每天一个观察主题，行程见下表。\n\n' +
    '| 日期 | 上午 | 下午 | 晚间 |\n| --- | --- | --- | --- |\n' +
    '| 第 1 天 | 抵达、开营与安全教育 | 响水河河谷地貌观察 | 观察记录整理 |\n' +
    '| 第 2 天 | 溶洞成因与沉积物观察 | 水质采样与检测 | 小组汇报预演 |\n' +
    '| 第 3 天 | 成果汇报与答辩 | 返程 | — |',
  m07: '- 把实验室搬进溶洞：真实剖面上的岩石辨认\n- 每晚一次小组复盘，成果当天成型',
  m08: '第 1 天以地貌形态观察为主，第 2 天进入溶洞与水质采样，第 3 天完成汇报。\n每个环节都配套记录表与安全提示。',
  m09: '出发前完成家长知情同意书、保险登记和分组名单。\n物资：地质放大镜 40 个、记录表 130 份、便携水质检测盒 12 套。',
  m10: '- 溶洞内全程佩戴头灯并由导师带队\n- 每 10 名学生配 1 名带队教师\n- 遇暴雨改到室内岩石标本室完成当天课时',
  m11: '评价由三部分组成：观察记录表 40%、小组汇报 40%、个人反思 20%。',
  m12: '研学任务单随手册下发，包含每日观察问题与记录栏。',
}

export function buildDoc(options: FixtureOptions = {}): PlanningDoc {
  const seed = seedDoc(
    {
      projectId: 'p_test',
      tenantId: null,
      school: '贵阳实验小学',
      theme: '喀斯特地质科考',
      activityDate: '2026-06-01 至 2026-06-03',
      location: '贵州荔波',
      audience: '五年级',
      headcount: 120,
    },
    NOW
  )
  const sections: Record<string, string> = { ...MODULE_TEXT }
  if (options.missingModule) delete sections.m12

  const main = applyPatch(
    seed,
    {
      requirements: {
        school: '贵阳实验小学',
        schoolStage: 'primary',
        grade: '五年级',
        students: 120,
        teachers: 8,
        startDate: '2026-06-01',
        endDate: '2026-06-03',
        departure: '贵阳',
        destination: '贵州荔波小七孔',
        theme: '喀斯特地质科考',
        budgetPerHead: 180_000,
        budgetBasis: 'students',
        lodgingPref: '景区周边商务酒店，两人一间',
        mealPref: '十菜一汤，照顾少数民族学生',
        specialCare: '两名学生晕车，需安排前排座位',
        contact: '王老师',
      },
      itinerary: {
        upsert: [
          { day: 1, startAt: '08:00', endAt: '12:00', kind: 'transfer', title: '贵阳出发抵达荔波', location: '贵阳北站', resourceNeeds: '大巴 3 辆' },
          { day: 1, startAt: '14:00', endAt: '17:00', kind: 'course', title: '响水河河谷地貌观察', location: '小七孔古桥', objective: '辨认喀斯特河谷地貌', activity: '分组沿步道观察并填写记录表', assessment: '记录表当堂上交', risk: '步道湿滑，需防滑鞋' },
          { day: 1, startAt: '18:00', endAt: '19:00', kind: 'meal', title: '晚餐', location: '酒店餐厅' },
          { day: 2, startAt: '09:00', endAt: '12:00', kind: 'course', title: '溶洞成因与沉积物观察', location: '茂兰溶洞', objective: '说明溶洞形成过程', activity: '导师讲解加实物观察', risk: '洞内照明不足，全程头灯' },
          { day: 2, startAt: '14:00', endAt: '17:00', kind: 'course', title: '水质采样与检测', location: '响水河取水点', objective: '完成一次水质检测', activity: '使用便携检测盒测定 pH 与浊度', assessment: '检测数据写入小组报告' },
          { day: 3, startAt: '09:00', endAt: '11:30', kind: 'course', title: '成果汇报与答辩', location: '酒店会议室', objective: '用证据支持结论', assessment: '教师按量规评分' },
          { day: 3, startAt: '13:00', endAt: '17:00', kind: 'transfer', title: '返程', location: '荔波至贵阳' },
        ],
      },
      resources: {
        upsert: [
          { category: 'base', name: '小七孔景区研学基地', provider: '荔波文旅', capacity: '单场 150 人', availability: 'confirmed', contact: '李经理', note: '含讲解导师' },
          { category: 'transport', name: '旅游大巴 3 辆', provider: '黔南车队', capacity: '每车 45 座', availability: 'pending', contact: '张调度' },
          { category: 'lodging', name: '荔波山水商务酒店', provider: '酒店直签', capacity: '60 间标间', availability: 'confirmed' },
          { category: 'insurance', name: '研学意外险', provider: '太平洋保险', capacity: '每人 50 万保额', availability: 'confirmed' },
        ],
      },
      budget: {
        upsert: [
          { category: 'base', name: '研学基地课程费', quantity: '120', unit: '人', unitPrice: '260', priceSource: 'quote', validUntil: '2026-05-31' },
          { category: 'transport', name: '大巴包车', quantity: '3', unit: '辆', unitPrice: '3200', priceSource: 'quote', note: '含高速费与司机食宿' },
          { category: 'lodging', name: '酒店住宿', quantity: '240', unit: '间夜', unitPrice: '280', priceSource: 'contract' },
          { category: 'catering', name: '正餐', quantity: '600', unit: '份', unitPrice: '45', priceSource: 'estimate' },
          { category: 'mentor', name: '地质导师', quantity: '6', unit: '人天', unitPrice: '800', priceSource: 'quote' },
          { category: 'insurance', name: '意外险', quantity: '128', unit: '人', unitPrice: null, priceSource: 'estimate', note: '等保险公司出正式报价' },
        ],
      },
      proposal: { sections },
    },
    'user',
    NOW
  )
  assert.ok(main, '主写入必须生效')
  let doc = main.doc

  // Agent 写入的值一律是「待确认」——PPT 必须如实标出来。
  // 注意：它同时改了「交通住宿餐饮偏好」，依赖它的 m09 会被后端标成过期，所以「干净样本」要关掉这一条。
  if (options.agentPending !== false) {
    const agentPatch = applyPatch(doc, { requirements: { transportPref: '全程大巴，中途服务区休息两次' } }, 'agent', NOW)
    assert.ok(agentPatch)
    doc = agentPatch.doc
  }

  const review = recordReview(
    doc,
    {
      inputRevision: doc.revision,
      summary: '课程目标与行程一致，溶洞环节的安全措施写清楚了。',
      issues: [{ dimension: '安全', level: 'warning', location: '十、安全注意事项', problem: '没有写明随队医护的联系方式', fix: '补上应急联络表' }],
    },
    'agent',
    NOW
  )
  doc = review

  const artifact = registerArtifact(doc, { type: 'budget_sheet', title: '成本预算表', url: '/study-deck/files/成本预算表.pptx' }, 'user', NOW)
  doc = artifact.doc

  if (options.stale) {
    // 改了课程主题：依赖主题的方案模块会被后端标成过期，PPT 必须跟着标。
    const themePatch = applyPatch(doc, { requirements: { theme: '喀斯特地质与生态科考' } }, 'user', NOW)
    assert.ok(themePatch)
    doc = themePatch.doc
  }
  return doc
}

export function buildSnapshot(options: FixtureOptions = {}) {
  return snapshotOf(buildDoc(options), PROJECT_NAME, NOW)
}
