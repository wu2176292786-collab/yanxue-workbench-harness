import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { DOCUMENTS, DOC_BY_KEY, PACKAGES, documentsFor } from '../src/catalog.js'
import { checkDocument, dateVariants, endDate } from '../src/gates.js'
import { markdownToHtml, renderPrintPage } from '../src/render.js'
import { TripError, createTripStore, nextStep, packageProgress, tripView } from '../src/trips.js'

const BRIEF = { clientName: '杭州市西溪实验小学', clientType: 'school', audience: '三年级', headcount: 120, startDate: '2027-03-18', days: 1, destination: '良渚古城遗址公园', theme: '探秘五千年良渚文明' }

function tempStore(t) {
  const dir = mkdtempSync(join(tmpdir(), 'trip-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return createTripStore(dir)
}

const SAFETY_PLAN = `# 安全应急预案

杭州市西溪实验小学三年级 120 名学生将于 2027年3月18日 前往良渚古城遗址公园开展研学活动，为保障师生安全制定本预案。

## 一、组织架构与职责分工
设总指挥一名、安全员若干、随队医护一名。师生配比不低于 1:10，每车配备一名专职安全员，不兼任其他岗位。总指挥负责全局决策与对外联络，安全员负责本车本组学生的清点与看护，医护负责伤病初步处置。${'各岗位在出发前完成安全交底并签字确认。'.repeat(12)}

## 二、走失处置
发现学生走失后，立即原地清点人数，由该组安全员沿最近路线回找，同时通知园区广播与总指挥。十分钟内未找到即报警并通知学校。${'其余学生由带队教师集中在安全区域等待。'.repeat(8)}

## 三、突发疾病与受伤处置
由随队医护先行处置，轻伤现场处理并记录，需就医的由一名工作人员陪同前往最近医院，同时通知家长与学校。最近医院位置需现场踩点确认。${'处置全过程留存记录备查。'.repeat(8)}

## 四、交通安全
选用具备旅游客运资质的车辆，出发前检查安全带，上下车逐一点名。${'行车途中学生不得离座走动。'.repeat(8)}

## 五、恶劣天气
出发前一日查看天气预报，遇暴雨、高温预警启用室内替代方案或改期。${'现场遇突发天气立即转移至室内场所。'.repeat(6)}

## 六、食品安全
用餐单位须持有效食品经营许可证，餐前检查，食物留样。提前统计过敏学生。${'禁止学生购买流动摊贩食品。'.repeat(6)}

## 七、保险
承办方投保旅行社责任险，并为全体师生购买人身意外险，学校投保校方责任险。

## 八、应急联系方式
总指挥电话、安全员电话、园区服务电话在出发前填入执行手册并发至全体工作人员。${'紧急情况拨打 110、120。'.repeat(4)}
`

test('团单缺必填项不能锁定，补全后可锁定', (t) => {
  const store = tempStore(t)
  const trip = store.create({ clientName: BRIEF.clientName, destination: BRIEF.destination })
  assert.equal(nextStep(trip).action, 'ask_user')
  assert.throws(() => store.lock(trip), (e) => e instanceof TripError && e.code === 'brief_incomplete')
  store.update(trip, BRIEF)
  assert.equal(nextStep(trip).action, 'confirm_brief')
  store.lock(trip)
  assert.equal(store.get(trip.id).locked, true)
  assert.equal(nextStep(trip).action, 'choose_package')
})

test('团单字段类型不对会报错，不悄悄丢弃', (t) => {
  const store = tempStore(t)
  assert.throws(() => store.create({ headcount: '很多' }), (e) => e.code === 'invalid_brief')
  assert.throws(() => store.create({ startDate: '2027-02-30' }), (e) => e.code === 'invalid_brief')
  assert.throws(() => store.create({ clientType: 'vip' }), (e) => e.code === 'invalid_brief')
  assert.throws(() => store.create({ whatever: 1 }), (e) => e.code === 'invalid_brief')
})

test('未锁定不能出文件，也不能选包', (t) => {
  const store = tempStore(t)
  const trip = store.create(BRIEF)
  assert.throws(() => store.submit(trip, 'safety-plan', SAFETY_PLAN), (e) => e.code === 'brief_not_locked')
  assert.throws(() => store.setActivePackage(trip, 'win'), (e) => e.code === 'brief_not_locked')
})

test('三个开关决定每个包有哪些文件', () => {
  const keys = (brief, pkg) => documentsFor(brief, pkg).map((d) => d.key)
  assert.ok(keys({ clientType: 'school', bidding: false }, 'win').includes('quotation'))
  assert.ok(!keys({ clientType: 'school', bidding: false }, 'win').includes('bid-outline'))
  assert.ok(keys({ clientType: 'school', bidding: true }, 'win').includes('bid-outline'))
  assert.ok(keys({ clientType: 'school' }, 'filing').includes('filing-checklist'))
  assert.ok(!keys({ clientType: 'family' }, 'filing').includes('filing-checklist'))
  assert.deepEqual(keys({ clientType: 'host' }, 'filing'), ['reception-confirmation'])
  assert.ok(!keys({ clientType: 'family' }, 'wrapup').includes('safety-report'))
  for (const pkg of Object.keys(PACKAGES)) for (const type of ['school', 'family', 'host']) assert.ok(keys({ clientType: type }, pkg).length > 0, `${type}/${pkg} 不应为空`)
})

test('质量门：合格的安全预案通过并进入待审核', (t) => {
  const store = tempStore(t)
  const trip = store.lock(store.create(BRIEF))
  const { state } = store.submit(trip, 'safety-plan', SAFETY_PLAN)
  assert.equal(state.status, 'awaiting_review')
  assert.equal(store.readDocument(trip, 'safety-plan'), SAFETY_PLAN)
  store.approve(trip, 'safety-plan')
  assert.equal(store.get(trip.id).docs['safety-plan'].status, 'approved')
})

test('质量门：缺章节、事实不一致、占位符都会拦截且不落盘', (t) => {
  const store = tempStore(t)
  const trip = store.lock(store.create(BRIEF))
  const wrongSchool = SAFETY_PLAN.replace('杭州市西溪实验小学', '杭州市某某小学')
  assert.throws(() => store.submit(trip, 'safety-plan', wrongSchool), (e) => e.code === 'quality_gate' && e.details.issues.some((i) => i.includes('客户名称')) && e.details.issues.some((i) => i.includes('占位')))
  const noLost = SAFETY_PLAN.replace(/走失/g, '离队')
  assert.throws(() => store.submit(trip, 'safety-plan', noLost), (e) => e.details.issues.some((i) => i.includes('走失')))
  const wrongDate = SAFETY_PLAN.replace('2027年3月18日', '2027年3月20日')
  assert.throws(() => store.submit(trip, 'safety-plan', wrongDate), (e) => e.details.issues.some((i) => i.includes('出发日期')))
  assert.throws(() => store.submit(trip, 'safety-plan', '# 安全应急预案\n太短'), (e) => e.code === 'quality_gate')
  assert.equal(store.readDocument(trip, 'safety-plan'), null)
  assert.equal(store.get(trip.id).docs['safety-plan'], undefined)
})

test('质量门：报价单出现具体金额会被拦截，写待填写可通过', () => {
  const doc = DOC_BY_KEY.get('quotation')
  const body = (price) => `# 报价单框架\n\n杭州市西溪实验小学 120 人 1 天研学活动费用构成如下，单价由承办方按实际供应商价格填写。\n\n| 费用项目 | 计价方式 | 数量 | 单价 |\n| --- | --- | --- | --- |\n| 交通（旅游大巴） | 按车 | 3 辆 | ${price} |\n| 餐费 | 按人 | 120 人 | ${price} |\n| 门票与基地课程 | 按人 | 120 人 | ${price} |\n| 保险 | 按人 | 120 人 | ${price} |\n| 研学导师与服务人员 | 按人天 | 12 人 | ${price} |\n\n${'以上项目可按学校要求增减，合计金额在单价确认后计算。'.repeat(4)}`
  assert.equal(checkDocument(doc, BRIEF, body('待填写')).ok, true)
  const bad = checkDocument(doc, BRIEF, body('80 元'))
  assert.equal(bad.ok, false)
  assert.ok(bad.issues.some((i) => i.includes('金额')))
})

test('质量门：课程方案必须有三维目标和反思环节', () => {
  const doc = DOC_BY_KEY.get('course-plan')
  const base = `# 课程与活动方案\n杭州市西溪实验小学 三年级 120 人 2027年3月18日 良渚古城遗址公园 探秘五千年良渚文明\n## 背景\n## 课程目标\n## 行程\n## 课程内容\n## 评价\n## 安全\n${'内容'.repeat(700)}`
  const result = checkDocument(doc, BRIEF, base)
  assert.ok(result.issues.some((i) => i.includes('三个维度')))
  assert.ok(result.issues.some((i) => i.includes('反思')))
  assert.equal(checkDocument(doc, BRIEF, `${base}\n知识目标 能力目标 情感态度价值观 行后反思分享`).ok, true)
})

test('锁定后改团单：必须走 revise，受影响文件变为需重出', (t) => {
  const store = tempStore(t)
  const trip = store.lock(store.create(BRIEF))
  store.submit(trip, 'safety-plan', SAFETY_PLAN)
  store.approve(trip, 'safety-plan')
  assert.throws(() => store.update(trip, { startDate: '2027-03-25' }), (e) => e.code === 'brief_locked')
  const { changed, stale } = store.update(trip, { startDate: '2027-03-25' }, { revise: true })
  assert.deepEqual(changed, ['startDate'])
  assert.deepEqual(stale, ['safety-plan'])
  const reloaded = store.get(trip.id)
  assert.equal(reloaded.docs['safety-plan'].status, 'stale')
  assert.equal(reloaded.revision, 2)
  store.setActivePackage(reloaded, 'win')
  const step = nextStep(store.get(trip.id))
  assert.equal(step.action, 'write_document')
  assert.throws(() => store.update(reloaded, { theme: '' }, { revise: true }), (e) => e.code === 'invalid_brief')
})

test('改动不相关字段不会让文件过时', (t) => {
  const store = tempStore(t)
  const trip = store.lock(store.create(BRIEF))
  store.submit(trip, 'safety-plan', SAFETY_PLAN)
  const { stale } = store.update(trip, { notes: '学校要求增加合影环节' }, { revise: true })
  assert.deepEqual(stale, [])
})

test('外部成品登记必须有证据', (t) => {
  const store = tempStore(t)
  const trip = store.lock(store.create(BRIEF))
  assert.throws(() => store.recordExternal(trip, 'handbook', '已经 做好了'), (e) => e.code === 'missing_evidence')
  assert.throws(() => store.recordExternal(trip, 'safety-plan', '/x/y.pdf'), (e) => e.code === 'not_external')
  store.recordExternal(trip, 'handbook', '/study-manual/files/abc/手册.pdf')
  store.recordExternal(trip, 'materials', 'asset_9f2c11', '条幅')
  store.recordExternal(trip, 'materials', 'asset_9f2c12', '胸牌')
  assert.equal(store.get(trip.id).docs.materials.items.length, 2)
  assert.throws(() => store.submit(trip, 'handbook', '# 手册'), (e) => e.code === 'external_document')
})

test('下一步：先写完，再等审核，最后提示其他包', (t) => {
  const store = tempStore(t)
  const trip = store.lock(store.create({ ...BRIEF, clientType: 'host' }))
  store.setActivePackage(trip, 'filing')
  assert.equal(nextStep(trip).document, 'reception-confirmation')
  const progress = packageProgress(trip, 'filing')
  assert.equal(progress.total, 1)
  const view = tripView(trip)
  assert.equal(view.packages.length, 4)
  assert.equal(view.brief.endDate.value, '2027-03-18')
})

test('存储：非法编号拒绝，列表按最近更新排序', async (t) => {
  const store = tempStore(t)
  assert.throws(() => store.get('../../etc/passwd'), (e) => e.code === 'trip_not_found')
  assert.throws(() => store.resolve(), (e) => e.code === 'no_trip')
  const a = store.create(BRIEF)
  const b = store.create({ ...BRIEF, clientName: '第二个团' })
  await new Promise((r) => setTimeout(r, 5))
  store.update(a, { notes: '后改的' })
  assert.equal(store.resolve().id, a.id)
  assert.equal(store.list().length, 2)
  assert.ok(b.id !== a.id)
})

test('日期与渲染', () => {
  assert.ok(dateVariants('2027-03-08').includes('2027年3月8日'))
  assert.equal(endDate({ startDate: '2027-02-27', days: 3 }), '2027-03-01')
  const html = markdownToHtml('# 标题\n\n| a | b |\n| --- | --- |\n| 1 | <script> |\n\n- [ ] 待办\n- **粗**\n\n1. 一\n2. 二\n\n> 引用')
  assert.ok(html.includes('<h1>标题</h1>'))
  assert.ok(html.includes('<td>&lt;script&gt;</td>'))
  assert.ok(html.includes('class="check"'))
  assert.ok(html.includes('<strong>粗</strong>'))
  assert.ok(html.includes('<ol>'))
  const page = renderPrintPage({ title: '<x>', markdown: '# a', notice: '草稿', draft: true })
  assert.ok(page.includes('&lt;x&gt;') && page.includes('class="draft"') && page.includes('草稿'))
})

test('目录自检：每份文件都有写作要求，key 不重复', () => {
  assert.equal(new Set(DOCUMENTS.map((d) => d.key)).size, DOCUMENTS.length)
  for (const doc of DOCUMENTS) {
    assert.ok(PACKAGES[doc.pkg], doc.key)
    assert.ok(doc.brief && doc.title, doc.key)
    if (!doc.external) assert.ok(doc.sections?.length && doc.minChars, doc.key)
  }
})

test('研学手册归档引导指向素材中心文档登记', () => {
  const handbook = DOCUMENTS.find((document) => document.key === 'handbook')
  assert.ok(handbook)
  assert.match(handbook.brief, /study_register_asset/)
  assert.match(handbook.brief, /PDF fileUrl/)
  assert.match(handbook.brief, /不要只用 study_trip_record_external/)
})

test('质量门：行程表必须写明车程来源，且需要人工审核', () => {
  const doc = DOC_BY_KEY.get('itinerary')
  assert.equal(doc.review, true)
  const table = `# 行程表\n\n杭州市西溪实验小学 2027年3月18日 良渚古城遗址公园一日研学\n\n| 时间 | 内容 | 地点 | 车程 | 负责人 |\n| --- | --- | --- | --- | --- |\n| 08:00 | 校门口集合点名 | 学校 | - | 班主任 |\n| 08:15-09:10 | 乘车前往 | 途中 | 55 分钟 | 安全员 |\n| 09:20-11:30 | 遗址公园探究课程 | 良渚古城遗址公园 | - | 研学导师 |\n| 11:30-12:30 | 午餐与如厕 | 园区餐厅 | - | 后勤 |\n| 14:30-15:30 | 清点人数后返程 | 途中 | 55 分钟 | 安全员 |\n\n${'各环节转场前后均清点人数。'.repeat(6)}`
  const missing = checkDocument(doc, BRIEF, table)
  assert.ok(missing.issues.some((i) => i.includes('车程数据的来源')))
  assert.equal(checkDocument(doc, BRIEF, `${table}\n\n## 车程说明\n车程来自地图查询，大巴时间为估算，以车队和踩点为准。`).ok, true)
  assert.equal(checkDocument(doc, BRIEF, `${table}\n\n## 车程说明\n车程待核实。`).ok, true)
})

test('质量门只使用正文，忽略注释和引用定义里的事实、章节和占位符', () => {
  const doc = { facts: ['theme'], sections: [['任务卡']] }
  const hidden = '<!--\n' + BRIEF.theme + '\n-->\n[x]: https://demo/任务卡 "TODO"'
  const result = checkDocument(doc, BRIEF, hidden)
  assert.equal(result.issues.length, 2)
  assert.equal(result.stats.chars, 0)
  assert.equal(checkDocument(doc, BRIEF, hidden + '\n任务卡 ' + BRIEF.theme).ok, true)
})

test('素材编号登记保留未核验状态及独立的历史记录', t => {
  const store = tempStore(t)
  const trip = store.create(BRIEF)
  store.lock(trip)
  for (const prefix of ['a_', '']) {
    const ref = prefix + '12345678-1234-1234-1234-123456789abc'
    assert.equal(store.recordExternal(trip, 'materials', ref).verified, false)
    const saved = store.get(trip.id)
    assert.equal(saved.docs.materials.items.at(-1).verified, false)
    assert.equal(saved.history.at(-1).reference, ref)
    assert.equal(saved.history.at(-1).verified, false)
  }
})

test('自然日期和目的地主名通过，缺日期、错目的地仍拦截', () => {
  const doc = { facts: ['startDate', 'destination', 'theme'] }
  const brief = { startDate: '2027-03-20', destination: '西溪国家湿地公园（杭州西溪湿地）', theme: '湿地生态：水鸟多样性' }
  const text = '2027 年 3 月 20 日 西溪国家湿地公园 水鸟多样性'
  assert.equal(checkDocument(doc, brief, text).ok, true)
  assert.equal(checkDocument(doc, brief, '3 月 21 日 其他湿地公园 水鸟多样性').issues.length, 2)
  assert.equal(checkDocument(doc, brief, text.replace('水鸟多样性', '水鸟')).issues.length, 1)
  assert.equal(checkDocument(doc, brief, text.replace('2027 年', '2026 年')).issues.length, 1)
})

test('计数跨重读、选包和不同失败原因保留，通过后清除', t => {
  const store = tempStore(t)
  const trip = store.lock(store.create(BRIEF))
  assert.throws(() => store.submit(trip, 'safety-plan', '短稿'), e => e.details.consecutiveFailures === 1)
  store.setActivePackage(store.get(trip.id), 'filing')
  assert.throws(() => store.submit(store.get(trip.id), 'safety-plan', SAFETY_PLAN + ' TODO'), e =>
    e.details.consecutiveFailures === 2 && e.message.startsWith('⚠️ 这份文件已连续 2 次'))
  store.submit(store.get(trip.id), 'safety-plan', SAFETY_PLAN)
  assert.equal(store.get(trip.id).gateFailures['safety-plan'], undefined)
})

test('质量门：需要用户审核的文件，标题不能自称定稿（stress6 T1：预案标题写「定稿版」而页面横幅写「草稿」）', () => {
  const plan = DOC_BY_KEY.get('safety-plan')
  const claimed = checkDocument(plan, BRIEF, SAFETY_PLAN.replace('# 安全应急预案', '# 安全应急预案（定稿版）'))
  assert.equal(claimed.ok, false)
  assert.match(claimed.issues.join('\n'), /标题里写了「定稿」.*用户本人审核/)
  // 正文里提到「已定稿版本」的课程依据不受影响，只查一级标题。
  const bodyMention = checkDocument(plan, BRIEF, SAFETY_PLAN.replace('为保障师生安全制定本预案。', '课程依据为已定稿版本的课程方案，为保障师生安全制定本预案。'))
  assert.equal(bodyMention.ok, true)
  // 不需要审核的文件不受这条限制。
  const notice = DOC_BY_KEY.get('pre-trip-notice')
  assert.equal(notice.review, undefined)
  assert.doesNotMatch(checkDocument(notice, BRIEF, '# 行前通知（最终版）').issues.join(), /标题里写了/)
})

test('行前通知必须有回执章节（stress6 T1：网页版通知没有回执签名栏）', () => {
  const notice = DOC_BY_KEY.get('pre-trip-notice')
  assert.ok(notice.sections.some(group => group.includes('回执')))
  const body = (extra) => `# 行前通知与物品清单\n\n杭州市西溪实验小学 2027年3月18日 前往良渚古城遗址公园。集合：校门口 7:30。携带：水杯。着装：运动鞋。请勿携带零食。联系：班主任。${'请家长配合做好孩子的行前准备工作。'.repeat(15)}${extra}\n`
  const missing = checkDocument(notice, BRIEF, body(''))
  assert.equal(missing.ok, false)
  assert.match(missing.issues.join(), /缺少「回执」相关内容/)
  assert.equal(checkDocument(notice, BRIEF, body('\n\n## 行前通知回执\n\n学生姓名：＿＿＿\n家长签字：＿＿＿\n')).ok, true)
  assert.match(notice.brief, /## 回执/)
})
