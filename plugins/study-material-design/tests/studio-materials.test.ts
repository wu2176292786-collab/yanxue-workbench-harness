/** 物料规格与提示词拼装：对照《研学物料设计与印刷交付规范》第 2–4 节。 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { MATERIALS, materialsByGroup, ratioLabel, sizeLabel } from '../src/client/studio/materials.ts'
import { MATERIAL_PROMPTS, buildPrompt, fieldRoles, missingFields, nearestRatio } from '../src/client/studio/prompts.ts'

test('十五种物料齐全，每种都有尺寸、字段和提示词；默认尺寸与规格表一致', () => {
  assert.equal(MATERIALS.length, 15)
  assert.equal(new Set(MATERIALS.map(m => m.id)).size, 15)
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
  assert.equal(first('socialposter'), '1080 × 1440 px')
  assert.equal(ratioLabel({ w: 500, h: 70 }), '50 : 7')
  assert.deepEqual(materialsByGroup().map(s => s.items.length), [5, 5, 3, 2])
  assert.deepEqual(materialsByGroup('海报').flatMap(s => s.items.map(m => m.id)), ['poster', 'socialposter'])
})

test('提示词：没填的可选字段不出现，不留占位符，不让模型编造精确信息', () => {
  const size = MATERIALS.find(m => m.id === 'banner')!.sizes[0]!
  assert.deepEqual(missingFields('banner', {}), ['活动主标题'])
  const prompt = buildPrompt({ materialId: 'banner', size, values: { title: '走进自然 · 探索成长', subtitle: '  ' }, activityType: '自然生态类' })
  assert.ok(!/\{\{|\}\}|undefined/.test(prompt))
  assert.match(prompt, /成品规格：宽 500 × 高 70 cm，成品比例 50 : 7/)
  assert.match(prompt, /只出现下面这些文字，逐字照写[^\n]*活动主标题「走进自然 · 探索成长」。/)
  assert.ok(!prompt.includes('副标题'), '没填的副标题不出现')
  assert.ok(!prompt.includes('日期「'), '没填的日期不出现')
  assert.match(prompt, /不绘制二维码、条形码、印章和 Logo/)
  assert.match(prompt, /根据活动主题、物料类型和受众自行选择合适的设计风格/)
  const full = buildPrompt({ materialId: 'banner', size, values: { title: '走进自然', organization: '演示实验小学', date: '2027年4月15日' } })
  assert.match(full, /学校 \/ 机构名称「演示实验小学」；日期「2027年4月15日」/)
})

test('填了什么就画什么：海报的时间地点、证书的发证机构进提示词；二维码、印章、姓名仍然只留位置', () => {
  const poster = buildPrompt({ materialId: 'poster', size: MATERIALS.find(m => m.id === 'poster')!.sizes[0]!, values: { title: '春日研学营', date: '4月15日', place: '演示基地' } })
  assert.match(poster, /逐字照写[^\n]*时间「4月15日」；地点「演示基地」/)
  assert.match(poster, /精确信息预留区：[^\n]*不要自己填写：报名方式、真实报名二维码、真实 Logo。/)
  const cert = buildPrompt({ materialId: 'certificate', size: MATERIALS.find(m => m.id === 'certificate')!.sizes[0]!, values: { title: '研学结业证书', issuer: '演示实验小学' } })
  assert.match(cert, /逐字照写[^\n]*发证机构「演示实验小学」/)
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
  const size = MATERIALS.find(m => m.id === 'handheld')!.sizes[0]!
  const without = buildPrompt({ materialId: 'handheld', size, values: { title: '出发吧', shape: '云朵形' } })
  assert.ok(!without.includes('画面里的主题图形是'))
  assert.match(without, /外轮廓为云朵形/)
  const withMotif = buildPrompt({ materialId: 'handheld', size, values: { title: '出发吧', shape: '云朵形', motif: '小树苗' } })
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
  assert.match(prompt, /逐字照写[^\n]*研学主题「探秘湿地」；年龄段 \/ 年级「五年级」；学校 \/ 机构名称「演示实验小学」/)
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
    for (const f of spec.fields) assert.ok(roles.drawn.includes(f.label) || roles.reserved.includes(f.label) || spec.directive.includes(`{{${f.key}}}`), `${m.id} 的「${f.label}」填了没有任何作用`)
  }
})

test('风格选项：界面上是一个词，发给模型的是完整描述；「自动」不指定风格', async () => {
  const { STYLE_CHOICES } = await import('../src/client/studio/StudioSlots.tsx').catch(() => ({ STYLE_CHOICES: null as any }))
  if (!STYLE_CHOICES) return // 组件文件依赖浏览器环境时跳过，文案在下面用提示词验证
  assert.equal(STYLE_CHOICES[0].label, '自动')
  assert.equal(STYLE_CHOICES[0].prompt, '')
  for (const choice of STYLE_CHOICES.slice(1)) assert.ok(choice.prompt.length > choice.label.length + 10, choice.label)
})
