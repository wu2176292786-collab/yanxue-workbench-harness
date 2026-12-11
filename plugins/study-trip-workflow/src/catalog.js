/**
 * 研学团单工作流的行业目录：团单字段、四个文件包、每份文件的适用条件与质量要求。
 *
 * 这里全部是数据，不含流程代码。新增一类文件 = 在 DOCUMENTS 里加一行。
 * 适用条件只看团单上的三个开关：客户类型、是否过夜、是否投标。
 */

/** 客户类型：决定报备包和收尾包里有哪些文件。 */
export const CLIENT_TYPES = {
  school: '学校（校采/班级活动）',
  family: '家长散客（冬夏令营、周末营）',
  host: '我方是接待基地/营地',
}

/** 团单字段。core=true 的字段缺一个都不能锁定。 */
export const BRIEF_FIELDS = {
  clientName: { label: '客户名称（学校/机构/营期名）', core: true },
  clientType: { label: '客户类型', core: true, enum: Object.keys(CLIENT_TYPES) },
  audience: { label: '参与对象（年级或年龄段）', core: true },
  headcount: { label: '学生人数', core: true, type: 'integer' },
  startDate: { label: '出发日期（YYYY-MM-DD）', core: true, type: 'date' },
  days: { label: '天数', core: true, type: 'integer' },
  destination: { label: '目的地/基地', core: true },
  theme: { label: '研学主题', core: true },
  overnight: { label: '是否过夜', type: 'boolean' },
  bidding: { label: '是否需要投标', type: 'boolean' },
  organizer: { label: '承办机构名称（我方）' },
  departurePlace: { label: '出发/集合地点' },
  transport: { label: '交通方式' },
  staffCount: { label: '随队工作人员人数', type: 'integer' },
  teacherCount: { label: '带队教师人数', type: 'integer' },
  budgetPerPerson: { label: '人均预算（元）' },
  leadName: { label: '项目负责人' },
  leadPhone: { label: '负责人电话' },
  emergencyPhone: { label: '应急联系电话' },
  courseGoals: { label: '学校/客户提出的课程目标或特殊要求' },
  notes: { label: '其他备注' },
}

export const PACKAGES = {
  win: { title: '拿单包', goal: '让客户选你：方案、行程、报价、安全预案', when: '出团前 30 天以上' },
  filing: { title: '报备包', goal: '让活动合规成行：告家长书、同意书、报备清单', when: '出团前 7–10 个工作日（以当地要求为准）' },
  departure: { title: '出团包', goal: '把出团要用的东西备齐：手册、任务单、通知、分工、物料', when: '出团前 14 天到前 1 天' },
  wrapup: { title: '收尾包', goal: '留下口碑和档案：简报、总结、证书、归档', when: '行中到行后一周' },
}

const always = () => true
const school = (b) => b.clientType === 'school'
const notHost = (b) => b.clientType !== 'host'

/**
 * 文件目录。
 *   review   需要人工审核后才算定稿（涉及教育性、安全或价格责任）
 *   external 由其他工具产出（手册、物料），这里只登记结果
 *   facts    正文里必须出现的团单字段；这些字段变了，文件自动标记为「需重出」
 *   sections 必须覆盖的内容，每项是一组同义词，命中任意一个即可
 *   minChars 正文最少字数（去掉空白后）
 *   allowPending 允许出现「待填写/待确认」（报价、名单类模板）
 */
export const DOCUMENTS = [
  // ── 拿单包 ───────────────────────────────────────────────────────────────
  {
    key: 'course-plan', pkg: 'win', title: '课程与活动方案', review: true, applies: always,
    facts: ['clientName', 'destination', 'theme', 'audience', 'startDate', 'headcount'],
    sections: [['背景', '意义'], ['课程目标', '研学目标', '活动目标'], ['行程', '日程'], ['课程内容', '活动内容', '课程设计'], ['评价'], ['安全']],
    extra: ['threeGoals', 'reflection'], minChars: 1200,
    brief: '写前先加载 yanxue-course-plan-spec 技能。目标先于行程；每个体验环节都要有反思或成果产出；评价方式写清楚。',
  },
  {
    key: 'itinerary', pkg: 'win', title: '行程表', review: true, applies: always, allowPending: true,
    facts: ['clientName', 'destination', 'startDate'],
    sections: [['时间'], ['地点'], ['内容', '活动', '课程'], ['车程']], extra: ['table', 'travelTimeSource'], minChars: 200,
    brief: '用表格：日期/时间段/内容/地点/负责人。半天颗粒度。集合、用餐、如厕、返程清点都要排进去。写之前先用 study_map_route 查每一段车程，用 study_map_place 核对场馆名称和开放时间；车程按工具给的大巴时间排，每次上下车另留 10–15 分钟。表后加一段「车程说明」，写明车程数据来自地图查询、大巴时间为估算、以车队和踩点为准；地图查不到的写「车程待核实」。',
  },
  {
    key: 'quotation', pkg: 'win', title: '报价单框架', review: true, applies: notHost, allowPending: true,
    facts: ['clientName', 'headcount', 'days'],
    sections: [['交通'], ['餐'], ['门票', '课程', '基地'], ['保险'], ['人员', '导师', '服务']], extra: ['table', 'noInventedPrice'], minChars: 200,
    brief: '只列费用项目、计价方式和数量。单价一律写「待填写」，由用户按真实供应商价格填，不得编造任何金额。',
  },
  {
    key: 'safety-plan', pkg: 'win', title: '安全应急预案', review: true, applies: always,
    facts: ['clientName', 'destination', 'startDate', 'headcount'],
    sections: [['组织', '职责', '分工'], ['走失', '走散'], ['疾病', '受伤', '伤病'], ['交通'], ['天气'], ['食品', '饮食', '食物'], ['保险'], ['联系', '电话']],
    extra: ['staffRatio'], minChars: 1000, allowPending: true,
    brief: '写前先加载 yanxue-industry-workflows 技能看安全风控部分。必须写清：组织架构与分工、师生配比、各类突发的处置步骤、保险、应急联系方式。用 study_map_nearby 查目的地周边医院，把名称和距离写进伤病处置部分，并注明「接诊能力需电话确认」；查不到就写「最近医院待核实」。没踩过点的风险点写「需现场踩点确认」，不要编。',
  },
  {
    key: 'bid-outline', pkg: 'win', title: '投标文件目录与响应要点', review: true, applies: (b) => b.bidding === true, allowPending: true,
    facts: ['clientName'],
    sections: [['资质'], ['方案'], ['安全'], ['人员'], ['报价']], minChars: 300,
    brief: '按常见评分项列目录和每项要准备的材料。资质、业绩、承诺函是真实材料，只列清单提醒用户准备，不得代写虚构内容。',
  },
  // ── 报备包 ───────────────────────────────────────────────────────────────
  {
    key: 'parent-letter', pkg: 'filing', title: '告家长书', applies: notHost,
    facts: ['clientName', 'destination', 'startDate', 'theme'],
    sections: [['时间'], ['地点'], ['内容', '安排', '行程'], ['费用'], ['安全'], ['物品', '携带', '准备']], minChars: 400,
    brief: '面向家长，语气平实。写清活动意义、时间地点、行程概要、费用说明、安全措施、需准备的物品、联系方式。费用金额未确认时写「待确认」。',
    allowPending: true,
  },
  {
    key: 'consent-form', pkg: 'filing', title: '家长知情同意书', applies: notHost,
    facts: ['clientName', 'destination', 'startDate'],
    sections: [['知情', '同意'], ['健康', '身体'], ['紧急联系', '联系电话'], ['签字', '签名']], minChars: 250,
    brief: '含学生健康状况与过敏史申报栏、紧急联系人栏、家长签字栏和日期栏。不要预填任何学生个人信息。',
  },
  {
    key: 'filing-checklist', pkg: 'filing', title: '报备材料清单', applies: school, allowPending: true,
    facts: ['clientName', 'startDate'],
    sections: [['方案'], ['预案'], ['资质'], ['名册', '名单'], ['保险'], ['当地']], minChars: 250,
    brief: '列出常见报备材料、对应负责人和建议完成日期。各地时限和材料不同，必须写明「具体以当地教育、文旅主管部门要求为准」。',
  },
  {
    key: 'reception-confirmation', pkg: 'filing', title: '接待确认单', applies: (b) => b.clientType === 'host',
    facts: ['clientName', 'startDate', 'headcount'],
    sections: [['到达', '到访'], ['课程', '项目'], ['场地'], ['用餐', '餐'], ['安全'], ['联系']], minChars: 300,
    brief: '基地发给来访单位确认的单子：到访时间、人数、课程与场地安排、用餐、入场须知与安全要求、双方联系人。',
  },
  // ── 出团包 ───────────────────────────────────────────────────────────────
  {
    key: 'handbook', pkg: 'departure', title: '研学手册', external: 'study_generate_manual', applies: always,
    facts: ['clientName', 'destination', 'theme', 'audience', 'startDate'],
    brief: '加载 yanxue-manual-writing 技能，用 study_generate_manual 生成。成功后必须用 study_register_asset 登记返回的 PDF fileUrl（没有 PDF 时登记 DOCX fileUrl），并同时传 projectId 与 materialId/materialRowId，让物料行变为已完成。不要把封面图当作手册归档，也不要只用 study_trip_record_external：后者只记录团单外部链接，不会把文档放进素材中心。',
  },
  {
    key: 'task-sheets', pkg: 'departure', title: '学习任务单', applies: always,
    facts: ['destination', 'theme', 'audience'],
    sections: [['任务'], ['记录', '观察'], ['思考', '问题', '探究'], ['评价', '自评']], minChars: 400,
    brief: '按学段写：低年级多画多勾选，高年级多记录多探究。每个点位一张，含任务、记录区、思考题、自评。',
  },
  {
    key: 'pre-trip-notice', pkg: 'departure', title: '行前通知与物品清单', applies: always,
    facts: ['clientName', 'destination', 'startDate'],
    sections: [['集合'], ['物品', '携带'], ['着装', '穿'], ['禁止', '不要', '请勿'], ['联系'], ['回执']], minChars: 300,
    brief: '集合时间地点、必带物品、禁带物品、着装要求、天气提醒、联系电话。集合时间地点未定时写「待确认」。末尾单独一个「## 回执」章节：学生姓名/班级、家长签字、联系电话、过敏史与健康说明、回收截止时间，填写栏用「＿＿＿」留白，每个填写栏单独一行。',
    allowPending: true,
  },
  {
    key: 'staff-manual', pkg: 'departure', title: '工作人员执行手册', applies: always, allowPending: true,
    facts: ['clientName', 'destination', 'startDate', 'headcount'],
    sections: [['分工', '职责'], ['时间', '流程'], ['点名', '清点'], ['应急', '突发'], ['联系', '通讯']], extra: ['table'], minChars: 600,
    brief: '给导师、安全员、司机看的。岗位分工表、分时段流程与负责人、每次上下车和转场的点名要求、应急处置入口、通讯录栏（姓名电话留空待填）。',
  },
  {
    key: 'grouping-sheet', pkg: 'departure', title: '分车分组表模板', applies: always, allowPending: true,
    facts: ['headcount'],
    sections: [['车', '组'], ['负责人', '带队', '教师']], extra: ['table'], minChars: 100,
    brief: '按人数和车辆给出分车分组的空表（过夜的加分房表）。姓名栏留空，不要编造学生姓名。',
  },
  {
    key: 'materials', pkg: 'departure', title: '活动物料（条幅、胸牌、手举牌等）', external: 'yanxue-material-design', applies: always,
    facts: ['clientName', 'theme', 'startDate'],
    brief: '加载 yanxue-material-design 技能按其流程制作，文字一律取自团单。每件归档成功后用 study_trip_record_external 登记。',
  },
  // ── 收尾包 ───────────────────────────────────────────────────────────────
  {
    key: 'daily-brief', pkg: 'wrapup', title: '每日简报（家长群/朋友圈文案）', applies: always, allowPending: true,
    facts: ['clientName', 'destination'],
    sections: [['今日', '今天', '第一天', '第1天', 'Day']], minChars: 150,
    brief: '每天一段，适合直接发群：今天去了哪、做了什么、孩子们的表现、明天安排。照片位置写「配图待补」。不编造没发生的事。',
  },
  {
    key: 'summary-report', pkg: 'wrapup', title: '活动总结', applies: always, allowPending: true,
    facts: ['clientName', 'destination', 'startDate', 'headcount'],
    sections: [['概况', '基本情况'], ['课程', '实施'], ['成效', '成果', '收获'], ['问题', '不足'], ['改进', '建议']], minChars: 500,
    brief: '基于用户提供的实际执行情况写。用户没说的数据（满意度、出勤等）写「待补充」，不得编造。',
  },
  {
    key: 'safety-report', pkg: 'wrapup', title: '安全工作报告', applies: school, allowPending: true,
    facts: ['clientName', 'startDate', 'headcount'],
    sections: [['安全教育'], ['人员', '配比'], ['事件', '事故', '情况'], ['保险']], minChars: 250,
    brief: '如实写：行前安全教育、人员配比、行中安全情况（有无事件，由用户提供）、保险落实。',
  },
  {
    key: 'certificate-copy', pkg: 'wrapup', title: '证书与评语文案', applies: always,
    facts: ['clientName', 'theme'],
    sections: [['证书', '荣誉'], ['评语', '寄语']], minChars: 150,
    brief: '证书正文一段，另给 5–8 条可按表现选用的评语。姓名处留空。',
  },
  {
    key: 'archive-index', pkg: 'wrapup', title: '归档目录', applies: always, allowPending: true,
    facts: ['clientName', 'startDate'],
    sections: [['方案'], ['预案'], ['名单', '名册', '签到'], ['影像', '照片'], ['总结']], minChars: 150,
    brief: '一团一档的文件目录，标注每项是否已有。备注「按当地要求保存，常见要求为不少于 3 年」。',
  },
]

export const DOC_BY_KEY = new Map(DOCUMENTS.map((doc) => [doc.key, doc]))

/** 某张团单在某个包里适用的文件。 */
export function documentsFor(brief, pkg) {
  return DOCUMENTS.filter((doc) => doc.pkg === pkg && doc.applies(brief))
}
