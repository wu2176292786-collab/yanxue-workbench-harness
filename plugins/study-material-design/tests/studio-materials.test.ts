/** 物料规格与提示词拼装：对照《研学物料设计与印刷交付规范》第 2–4 节。 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { MATERIALS, materialsByGroup, ratioLabel, sizeLabel } from '../src/client/studio/materials.ts'
import { MATERIAL_PROMPTS, buildPrompt, fieldRoles, materialBrief, missingFields, nearestRatio, paddingEdges, type ScenePlan, type VisualSpec } from '../src/client/studio/prompts.ts'

test('十五种印刷物料 + 项目主视觉齐全，每种都有尺寸、字段和提示词；默认尺寸与规格表一致', () => {
  assert.equal(MATERIALS.length, 16)
  assert.equal(new Set(MATERIALS.map(m => m.id)).size, 16)
  assert.deepEqual(MATERIALS.filter(m => m.group !== 'project').map(m => m.id).sort(), ['award', 'backdrop', 'badge', 'banner', 'certificate', 'checkin', 'flag', 'handbook', 'itinerary', 'poster', 'rollup', 'sign', 'social', 'tent-card', 'wristband'])
  for (const m of MATERIALS) {
    assert.ok(m.sizes.length >= 2, m.id)
    const spec = MATERIAL_PROMPTS[m.id]
    assert.ok(spec, `${m.id} 缺提示词`)
    assert.ok(spec.fields.some(f => f.required), `${m.id} 至少一个必填字段`)
    for (const key of spec.directive.match(/\{\{([^}]+)\}\}/g) ?? []) {
      const name = key.slice(2, -2)
      assert.ok(name === '比例' || spec.fields.some(f => f.key === name), `${m.id} 的指令引用了不存在的字段 ${name}`)
    }
  }
  const first = (id: string) => sizeLabel(MATERIALS.find(m => m.id === id)!.sizes[0]!)
  assert.equal(first('banner'), '500 × 70 cm')
  assert.equal(first('handbook'), 'A5（148 × 210 mm）')
  assert.equal(first('certificate'), 'A4 横（297 × 210 mm）')
  assert.equal(first('social'), '1080 × 1440 px')
  assert.equal(ratioLabel({ w: 500, h: 70 }), '50 : 7')
  assert.deepEqual(materialsByGroup().map(s => s.items.length), [1, 5, 5, 3, 2])
  assert.equal(first('keyvisual'), '1536 × 1024 px')
  assert.deepEqual(materialsByGroup('海报').flatMap(s => s.items.map(m => m.id)), ['poster', 'social'])
})

test('提示词：没填的可选字段不出现，不留占位符，不让模型编造精确信息', () => {
  const size = MATERIALS.find(m => m.id === 'banner')!.sizes[0]!
  assert.deepEqual(missingFields('banner', {}), ['活动主标题'])
  const prompt = buildPrompt({ materialId: 'banner', size, values: { title: '走进自然 · 探索成长', subtitle: '  ' }, activityType: '自然生态类' })
  assert.ok(!/\{\{|\}\}|undefined/.test(prompt))
  assert.match(prompt, /成品规格：宽 500 × 高 70 cm，成品比例 50 : 7/)
  // 【文字层倒置】文字不再由模型绘制：无逐字照写指令，只有分工说明、文字排版预留区和无字禁止
  assert.ok(!prompt.includes('逐字照写'), prompt)
  assert.match(prompt, /分工说明：[^\n]*画面中不出现任何文字/)
  assert.match(prompt, /文字排版预留区：/)
  assert.match(prompt, /整个画面不得出现任何文字、数字、字母/)
  // 主题语义仍经物料指令进提示词（指导画面内容，不是让模型写这几个字）
  assert.ok(prompt.includes('走进自然 · 探索成长'))
  assert.ok(!prompt.includes('副标题'), '没填的副标题不出现')
  assert.ok(!prompt.includes('日期「'), '没填的日期不出现')
  assert.match(prompt, /根据活动主题、物料类型和受众自行选择合适的设计风格/)
  // 精确信息（校名、日期）不进提示词——它们由合成器逐字叠加，模型连看都不该看到
  const full = buildPrompt({ materialId: 'banner', size, values: { title: '走进自然', organization: '演示实验小学', date: '2027年4月15日' } })
  assert.ok(!full.includes('演示实验小学'), '校名不进提示词')
  assert.ok(!full.includes('2027年4月15日'), '日期不进提示词')
})

test('文字层倒置：填写的精确文字一律不进提示词（程序叠加）；二维码、印章、姓名仍然只留位置', () => {
  const poster = buildPrompt({ materialId: 'poster', size: MATERIALS.find(m => m.id === 'poster')!.sizes[0]!, values: { title: '春日研学营', date: '4月15日', place: '演示基地' } })
  assert.ok(!poster.includes('4月15日') && !poster.includes('演示基地'), '时间地点不进提示词')
  assert.match(poster, /精确信息预留区：[^\n]*不要自己填写：报名方式、真实报名二维码、真实 Logo。/)
  const cert = buildPrompt({ materialId: 'certificate', size: MATERIALS.find(m => m.id === 'certificate')!.sizes[0]!, values: { title: '研学结业证书', issuer: '演示实验小学' } })
  assert.ok(!cert.includes('发证机构「演示实验小学」'), '发证机构不作为文字进提示词')
  assert.match(cert, /不要自己填写：获证人姓名、结业正文、日期、证书编号、真实签章（不要画印章）。/)
  assert.ok(!/预留颁发机构/.test(cert), '构图说明不再要求给机构留位置')
  // 没填的不出现：不填时间地点，提示词里就没有这两项
  const bare = buildPrompt({ materialId: 'poster', size: MATERIALS.find(m => m.id === 'poster')!.sizes[0]!, values: { title: '春日研学营' } })
  assert.ok(!bare.includes('时间「') && !bare.includes('地点「'))
  // 现在只留位置的，全是没有填写项的东西；带填写项的要么画、要么是设计参数
  for (const m of MATERIALS) assert.deepEqual(fieldRoles(m.id).reserved, MATERIAL_PROMPTS[m.id]!.reserved ?? [], m.id)
})

test('设计风格是自由输入：用户写的风格进提示词，留空不套用固定预设', () => {
  const size = MATERIALS.find(m => m.id === 'banner')!.sizes[0]!
  const custom = buildPrompt({ materialId: 'banner', size, values: { title: '星际探索营' }, style: '未来科技感，蓝紫渐变，简洁几何插画' })
  assert.match(custom, /视觉风格：未来科技感，蓝紫渐变，简洁几何插画；/)
  assert.ok(!custom.includes('自然探索风格'), '自由输入覆盖旧预设')
  const blank = buildPrompt({ materialId: 'banner', size, values: { title: '春日研学营' } })
  assert.match(blank, /视觉风格：根据活动主题、物料类型和受众自行选择合适的设计风格/)
  for (const fixed of ['自然探索风格', '简约教育风格', '活力插画风格', '中国风：']) assert.ok(!blank.includes(fixed), `留空不套用 ${fixed}`)
})

test('专属指令里用到的字段没填时，整句去掉', () => {
  const size = MATERIALS.find(m => m.id === 'sign')!.sizes[0]!
  const without = buildPrompt({ materialId: 'sign', size, values: { title: '出发吧', shape: '云朵形' } })
  assert.ok(!without.includes('画面里的主题图形是'))
  assert.match(without, /外轮廓为云朵形/)
  const withMotif = buildPrompt({ materialId: 'sign', size, values: { title: '出发吧', shape: '云朵形', motif: '小树苗' } })
  assert.match(withMotif, /画面里的主题图形是小树苗。/)
})

test('模型比例：取最接近的，并如实标出是否一致', () => {
  const supported = ['1:1', '3:2', '2:3', '16:9', '9:16', '21:9', '4:3', '3:4']
  assert.deepEqual(nearestRatio({ w: 500, h: 70 }, supported), { value: '21:9', exact: false })
  assert.deepEqual(nearestRatio({ w: 90, h: 60 }, supported), { value: '3:2', exact: true })
  assert.deepEqual(nearestRatio({ w: 1080, h: 1440 }, supported), { value: '3:4', exact: true })
  assert.equal(nearestRatio({ w: 1, h: 1 }, ['auto']), null)
  // 部署里实测配置的比例：条幅、易拉宝、背景板都能直接对上
  const deployed = ['1:1', '3:2', '2:3', '16:9', '9:16', '2:1', '3:1', '7:1', '4:9']
  assert.deepEqual(nearestRatio({ w: 500, h: 70 }, deployed), { value: '7:1', exact: true })
  assert.deepEqual(nearestRatio({ w: 80, h: 180 }, deployed), { value: '4:9', exact: true })
  assert.deepEqual(nearestRatio({ w: 600, h: 300 }, deployed), { value: '2:1', exact: true })
  assert.deepEqual(nearestRatio({ w: 250, h: 19 }, deployed), { value: '7:1', exact: false })
  assert.deepEqual(nearestRatio({ w: 297, h: 210 }, deployed), { value: '3:2', exact: false })
  assert.deepEqual(nearestRatio({ w: 297, h: 210 }, [...deployed, '7:5']), { value: '7:5', exact: true }, 'A4 横版证书')
})

test('模型给不出成品比例时：提示词要求把成品画面居中摆放并留白；比例一致时不加这句', () => {
  const size = MATERIALS.find(m => m.id === 'banner')!.sizes[0]!
  const mismatch = buildPrompt({ materialId: 'banner', size, values: { title: '走进自然' }, canvasRatio: '3:2' })
  assert.match(mismatch, /输出画布：这次输出的画布比例是 3:2[^\n]*比例为 50 : 7 的成品画面完整、居中[^\n]*左右撑满画布宽度，上下多出来的部分留纯白空白/)
  const tall = buildPrompt({ materialId: 'rollup', size: MATERIALS.find(m => m.id === 'rollup')!.sizes[0]!, values: { title: '春日研学营' }, canvasRatio: '2:3' })
  assert.match(tall, /上下撑满画布高度，左右多出来的部分留纯白空白/)
  assert.ok(!buildPrompt({ materialId: 'banner', size, values: { title: '走进自然' } }).includes('输出画布'))
})

test('填写项的去向：手册的年级和学校画进图里，只有 Logo 留位置；界面说明和提示词一致', () => {
  assert.deepEqual(fieldRoles('handbook'), { drawn: ['研学主题', '年龄段 / 年级', '学校 / 机构名称'], reserved: ['真实 Logo'] })
  const size = MATERIALS.find(m => m.id === 'handbook')!.sizes[0]!
  const prompt = buildPrompt({ materialId: 'handbook', size, values: { title: '探秘湿地', audience: '五年级', organization: '演示实验小学' } })
  // 倒置后：年级学校这些精确文字不进提示词，由合成器叠加
  assert.ok(!prompt.includes('演示实验小学'), prompt)
  assert.match(prompt, /精确信息预留区：[^\n]*不要自己填写：真实 Logo。/)
  // 海报：招生对象画进图里；时间、地点仍然只留位置
  assert.deepEqual(fieldRoles('poster').reserved, ['报名方式', '真实报名二维码', '真实 Logo'])
  assert.deepEqual(fieldRoles('poster').drawn, ['活动主标题', '活动副标题', '课程亮点', '时间', '地点', '招生对象'])
  assert.ok(fieldRoles('poster').drawn.includes('招生对象'))
  // 队色这类设计参数两边都不列
  const flag = fieldRoles('flag')
  assert.ok(!flag.drawn.includes('队色') && !flag.reserved.includes('队色'))
  // 每种物料：每个填写项要么画、要么留位置、要么是设计参数，不能填了没用
  for (const m of MATERIALS) {
    const spec = MATERIAL_PROMPTS[m.id]!
    const roles = fieldRoles(m.id)
    for (const f of spec.fields) assert.ok(f.strategy === 'context' || roles.drawn.includes(f.label) || roles.reserved.includes(f.label) || spec.directive.includes(`{{${f.key}}}`), `${m.id} 的「${f.label}」填了没有任何作用`)
  }
})

test('风格选项：界面上是一个词，发给模型的是完整描述；「自动」不指定风格', async () => {
  const { STYLE_CHOICES } = await import('../src/client/studio/prompts.ts')
  assert.equal(STYLE_CHOICES[0].label, '自动')
  assert.equal(STYLE_CHOICES[0].prompt, '')
  for (const choice of STYLE_CHOICES.slice(1)) assert.ok(choice.prompt.length > choice.label.length + 10, choice.label)
})

// ── 图像工作台差异化第一期：画面方案、项目视觉规范、项目主视觉 ──────────
const PLAN: ScenePlan = {
  mainVisual: '一只白鹭从芦苇荡中起飞，占据画面中部',
  coreElements: ['白鹭', '芦苇', '水面波纹'],
  primaryColor: '湿地绿',
  secondaryColor: '天空蓝',
  titleDirection: '标题放在上部，字形圆润，和芦苇的弧线呼应',
  mood: '明亮、开阔、有探索感',
  styleSummary: '清新的水彩自然插画',
}
const SPEC: VisualSpec = {
  revision: 3,
  source: 'user',
  primaryColor: '湿地绿 #2E7D32',
  secondaryColor: '天空蓝 #7FB8E6',
  accentColor: '暖橙 #F5A623',
  illustrationStyle: '清新的水彩自然插画，线条柔和',
  coreElements: ['候鸟', '芦苇', '望远镜'],
  titleStyle: '圆润的手写感标题字',
  forbiddenElements: ['不要出现印章', '写实照片风格', '非湿地主题装饰'],
}
const bannerSize = MATERIALS.find(m => m.id === 'banner')!.sizes[0]!
const bannerValues = { title: '湿地观鸟' }

test('有画面方案：画面方案取代固定的风格描述；尺寸、预留区、禁止事项仍然由程序写入；标题设计方向不进提示词（合成器的关注点）', () => {
  const prompt = buildPrompt({ materialId: 'banner', size: bannerSize, values: bannerValues, scenePlan: PLAN })
  assert.match(prompt, /画面方案：主视觉：一只白鹭从芦苇荡中起飞[^\n]*核心元素：白鹭、芦苇、水面波纹[^\n]*整体氛围：明亮、开阔、有探索感[^\n]*风格总结：清新的水彩自然插画。/)
  assert.match(prompt, /画面方案只描述画面，不因此增加任何文字。/)
  assert.ok(!prompt.includes('根据活动主题、物料类型和受众自行选择'), '不再用固定的风格描述')
  assert.match(prompt, /成品规格：宽 500 × 高 70 cm，成品比例 50 : 7。/)
  assert.ok(!prompt.includes('逐字照写'), '倒置后无逐字照写')
  assert.ok(!prompt.includes('标题设计方向'), '标题排版是合成器的事，模型听到反而会画标题')
  assert.match(prompt, /精确信息预留区：[^\n]*真实 Logo/)
  assert.match(prompt, /整个画面不得出现任何文字、数字、字母、符号/)
})

test('用户选了风格词：画面方案之外，它作为风格约束出现在提示词里', () => {
  const prompt = buildPrompt({ materialId: 'banner', size: bannerSize, values: bannerValues, scenePlan: PLAN, style: '国潮中国风：朱红、石青、鎏金配色' })
  assert.match(prompt, /风格约束：国潮中国风：朱红、石青、鎏金配色。/)
  assert.ok(!prompt.includes('视觉风格：'))
})

test('没有画面方案（退回固定模板）：有项目视觉规范就按规范来，保证同一项目是一套', () => {
  const prompt = buildPrompt({ materialId: 'poster', size: MATERIALS.find(m => m.id === 'poster')!.sizes[0]!, values: { title: '春日研学营' }, visualSpec: SPEC })
  assert.match(prompt, /项目视觉规范：主色 湿地绿 #2E7D32；辅色 天空蓝 #7FB8E6；强调色 暖橙 #F5A623；插画风格 清新的水彩自然插画，线条柔和；核心元素 候鸟、芦苇、望远镜；禁用元素 写实照片风格、非湿地主题装饰。/)
  assert.ok(!prompt.includes('标题风格'), '标题风格是合成器排版关注点，不进提示词')
  // 「不要出现印章」和固定禁止项重复，不进提示词——负面清单越短，生图模型的注意力越集中。
  assert.ok(!prompt.includes('不要出现印章'))
  assert.match(prompt, /禁止事项：/)
  assert.match(prompt, /视觉风格：按项目视觉规范：清新的水彩自然插画，线条柔和；/)
  assert.ok(!prompt.includes('根据活动主题、物料类型和受众自行选择'))
  // 画面方案 + 规范同时有：两段都在，方案在前。
  const both = buildPrompt({ materialId: 'banner', size: bannerSize, values: bannerValues, scenePlan: PLAN, visualSpec: SPEC })
  assert.ok(both.indexOf('项目视觉规范：') < both.indexOf('画面方案：'))
  // 没有规范也没有方案：和原来完全一样。
  assert.ok(!buildPrompt({ materialId: 'banner', size: bannerSize, values: bannerValues }).includes('项目视觉规范：'))
})

test('项目主视觉：主题只作为画面依据，绝不画成文字', () => {
  const size = MATERIALS.find(m => m.id === 'keyvisual')!.sizes[0]!
  const prompt = buildPrompt({ materialId: 'keyvisual', size, values: { title: '湿地观鸟' } })
  assert.match(prompt, /准确文字：画面中不出现任何文字。/)
  assert.match(prompt, /画面依据（只画场景，不把主题写在图里）：湿地观鸟。/)
  assert.equal(prompt.match(/湿地观鸟/g)?.length, 1)
  assert.doesNotMatch(prompt, /艺术字|标题|「湿地观鸟」/)
  assert.match(prompt, /画面中不出现任何文字、标志、二维码和印章/)
  assert.deepEqual(fieldRoles('keyvisual'), { drawn: [], reserved: [] })
  assert.deepEqual(missingFields('keyvisual', {}), ['活动主题'])
})

test('交给文字模型的物料规则：构图指令已填好字段，画什么、留什么都列清楚', () => {
  const brief = materialBrief('banner', bannerSize, { title: '湿地观鸟', subtitle: '  ', organization: '阳光实验小学' })
  assert.deepEqual(brief, {
    materialId: 'banner', name: '研学条幅', ratio: '50 : 7',
    directive: '设计一张用于集体合影的超宽研学条幅插画底稿，成品比例 50 : 7，主题为「湿地观鸟」。把完整的插画主体分别放在成品左右各约五分之一的区域，距离上下边至少一成，不让人物、船或建筑跨过中线，色彩明快、远距离有气势；画面中部横贯的主标题横带保持干净平整（后续程序在此叠加标题大字），不画任何文字。',
    craft: '四周保留缝边和安装安全区；不出现旗杆、挂绳、人物持旗等实体效果。',
    drawn: [{ label: '活动主标题', value: '湿地观鸟' }, { label: '学校 / 机构名称', value: '阳光实验小学' }],
    reserved: ['真实 Logo'],
  })
  const hero = materialBrief('keyvisual', MATERIALS.find(m => m.id === 'keyvisual')!.sizes[0]!, { title: '湿地观鸟' })
  assert.deepEqual(hero.drawn, [], '主视觉没有要画进图里的文字')
  assert.deepEqual(hero.reserved, [])
  assert.throws(() => materialBrief('nope', bannerSize, {}), /未知物料/)
})


test('无字主视觉只保留画面要素，固定模板和智能构思均不重新注入标题或文字要求', () => {
  const size = MATERIALS.find(m => m.id === 'keyvisual')!.sizes[1]!
  for (const scenePlan of [null, { ...PLAN, mainVisual: '白鹭在水边飞翔，上方标题放大', coreElements: ['芦苇', '书法艺术字'] }]) {
    const prompt = buildPrompt({ materialId: 'keyvisual', size, values: { title: '【仿真】一滴水的旅程' },
      scenePlan, visualSpec: SPEC, style: '清新水彩，加入标题', extra: '放大字体；一只水鸟' })
    assert.doesNotMatch(prompt, /仿真|标题|字体|艺术字|「一滴水的旅程」/)
    assert.match(prompt, /画面依据[^\n]*一滴水的旅程/)
    assert.match(prompt, /湿地绿/)
    assert.match(prompt, /一只水鸟/)
    if (scenePlan) assert.match(prompt, /白鹭在水边飞翔/)
    assert.match(prompt, /仅输出纯插画/)
  }
  assert.doesNotMatch(buildPrompt({ materialId: 'banner', size: bannerSize, values: bannerValues, scenePlan: PLAN, visualSpec: SPEC }), /标题设计方向/, '标题排版是合成器的事，不进提示词')
})

test('留白方向按成品与画布相对宽高比计算，而不是看横版或竖版', () => {
  assert.equal(paddingEdges({ w: 500, h: 70 }, '3:1'), '上下')
  assert.equal(paddingEdges({ w: 297, h: 210 }, '3:2'), '左右')
  assert.equal(paddingEdges({ w: 80, h: 180 }, '2:3'), '左右')
  assert.equal(paddingEdges({ w: 1080, h: 1440 }, '9:16'), '上下')
  assert.match(buildPrompt({ materialId: 'certificate', size: { w: 297, h: 210, unit: 'mm' }, values: { title: '研学证书' }, canvasRatio: '3:2' }), /上下撑满画布高度，左右/)
})

test('模型画字模式（YX_STUDIO_MODEL_TEXT）：逐字照写回提示词，指令用倒置前版本，无程序叠加语义', () => {
  process.env.YX_STUDIO_MODEL_TEXT = '1'
  try {
    const size = MATERIALS.find(m => m.id === 'banner')!.sizes[0]!
    const prompt = buildPrompt({ materialId: 'banner', size, values: { title: '六朝古都文化寻根', organization: '演示实验小学', date: '2027年4月15日' } })
    // 逐字照写恢复：填写的精确文字全部进提示词
    assert.match(prompt, /准确文字：画面中只出现下面这些文字，逐字照写，不增加、不删改、不翻译/)
    assert.ok(prompt.includes('活动主标题「六朝古都文化寻根」'), prompt)
    assert.ok(prompt.includes('学校 / 机构名称「演示实验小学」'), '校名进提示词')
    assert.ok(prompt.includes('日期「2027年4月15日」'), '日期进提示词')
    // 倒置语义全部撤场：无分工说明、无文字排版预留区、无纯插画禁止
    assert.ok(!prompt.includes('分工说明'), '无分工说明')
    assert.ok(!prompt.includes('文字排版预留区'), '无程序叠加预留区')
    assert.ok(!prompt.includes('仅输出纯插画'), '无纯插画禁止')
    // 倒置前的物料指令恢复：艺术字指令回来了
    assert.match(prompt, /中文艺术字作为视觉中心/)
    assert.ok(!prompt.includes('后续程序在此叠加'), '程序叠加语义退出指令')
    // 任务行与融合指令恢复倒置前
    assert.match(prompt, /生成最终的平面设计画面/)
    assert.match(prompt, /让中文艺术字与插画、色彩、造型和空间深度融合/)
    assert.match(prompt, /不编造学校、机构、日期/)
    // 没有文字字段的物料（主视觉）仍是纯插画——模式不改变它的本性
    const hero = buildPrompt({ materialId: 'keyvisual', size: MATERIALS.find(m => m.id === 'keyvisual')!.sizes[0]!, values: { title: '湿地观鸟' } })
    assert.match(hero, /准确文字：画面中不出现任何文字。/)
    assert.match(hero, /仅输出纯插画/)
  } finally {
    delete process.env.YX_STUDIO_MODEL_TEXT
  }
  // 开关关闭后回到倒置世界（默认行为不变）
  const size = MATERIALS.find(m => m.id === 'banner')!.sizes[0]!
  const back = buildPrompt({ materialId: 'banner', size, values: { title: '六朝古都文化寻根', organization: '演示实验小学' } })
  assert.ok(!back.includes('逐字照写'))
  assert.match(back, /分工说明：/)
  assert.ok(!back.includes('演示实验小学'), '校名重新退出提示词')
})

test('模型画字模式：标题风格与标题设计方向重新进提示词；inkedDirective 占位符与字段一致', () => {
  for (const [id, spec] of Object.entries(MATERIAL_PROMPTS)) {
    if (!spec.inkedDirective) continue
    for (const key of spec.inkedDirective.match(/\{\{([^}]+)\}\}/g) ?? []) {
      const name = key.slice(2, -2)
      assert.ok(name === '比例' || spec.fields.some(f => f.key === name), `${id} 的 inkedDirective 引用了不存在的字段 ${name}`)
    }
  }
  process.env.YX_STUDIO_MODEL_TEXT = '1'
  try {
    const prompt = buildPrompt({ materialId: 'banner', size: bannerSize, values: bannerValues, scenePlan: PLAN, visualSpec: SPEC })
    assert.match(prompt, /标题风格/, '视觉规范的标题风格回来')
    assert.match(prompt, /标题设计方向/, '画面方案的标题设计方向回来')
  } finally {
    delete process.env.YX_STUDIO_MODEL_TEXT
  }
})
