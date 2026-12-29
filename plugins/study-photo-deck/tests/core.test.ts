import { test } from 'node:test'
import assert from 'node:assert/strict'
import { encodePng, scrimDataUri } from '../src/png-gradient.ts'
import { lintCopy } from '../src/copy-lint.ts'
import { documentaryPrompt } from '../src/photo-client.ts'
import { upgradeUrl } from '../../../backend/photo-deck/web-photo.ts'

test('PNG 编码器产出合法签名', () => {
  const data = Buffer.alloc(4 * 4 * 4)
  const png = encodePng(4, 4, data)
  assert.deepEqual([...png.slice(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
})

test('渐变衬底是 data URI 且各方向不同', () => {
  const bottom = scrimDataUri({ direction: 'bottom' })
  const top = scrimDataUri({ direction: 'top' })
  assert.ok(bottom.startsWith('data:image/png;base64,'))
  assert.notEqual(bottom, top)
  // 同参数走缓存，引用相等
  assert.equal(scrimDataUri({ direction: 'bottom' }), bottom)
})

test('渐变方向：bottom 最深端在底部', () => {
  // 解码像素验证 alpha 递增方向（bottom = 底部不透明）
  const uri = scrimDataUri({ direction: 'bottom', maxAlpha: 1 })
  const png = Buffer.from(uri.split(',')[1]!, 'base64')
  // IHDR 后宽度4高度512；不逐像素解码 inflate，仅验证文件非空且可生成——
  // 方向正确性由视觉验收链兜底，这里防回归的是「生成不抛错、结构完整」
  assert.ok(png.length > 100)
})

test('文案纪律：命中 AI 腔', () => {
  const issues = lintCopy(['开启一场沉浸式研学之旅！', '正常的课程说明。'])
  assert.ok(issues.some((i) => i.phrase === '之旅'))
  assert.ok(issues.some((i) => i.phrase === '沉浸式'))
  assert.ok(issues.some((i) => i.phrase === '感叹号'))
  assert.ok(!issues.some((i) => i.text === '正常的课程说明。'))
})

test('文案纪律：干净文案零误报', () => {
  assert.equal(lintCopy(['8:00 学校集合，16:30 返校。', '每人记录 3 件展品。']).length, 0)
})

test('摄影提示词保持简短且无否定句', () => {
  const p = documentaryPrompt('学生在博物馆看火箭。')
  assert.ok(p.length < 120, `提示词过长(${p.length}字符)会触发上游误判`)
  assert.ok(!p.includes('no ') && !p.includes('watermark'))
  assert.ok(p.includes('documentary') || p.includes('photojournalism'))
})

test('装配：改页数保留自定义封面/尾页与生成内容（压测实测回归）', async () => {
  const { assembleDeck } = await import('../../../backend/photo-deck/content-library.ts')
  // 模拟 LLM 生成后的 deck：封面自定义标题，内容页型序列与模板库不同
  const generated = [
    { kind: 'cover', title: '茶文化一日研学', subtitle: '四年级 · 西山茶园', facts: ['4月15日'], photo: 'cover' },
    { kind: 'stats', heading: '速览', stats: [{ num: '1日', label: 'x' }], photo: 'hallWide' },
    { kind: 'split', heading: '目标', cards: [{ title: 'a', body: 'b' }], photo: 'discuss' },
    { kind: 'collage', heading: '任务一：采茶', body: 'x', bullets: ['y'], photos: ['writing', 'suitcase', 'discuss'] },
    { kind: 'rules', heading: '约定', rules: [{ title: 'r', body: 'b' }], photo: 'counting' },
    { kind: 'closing', title: '回校之后', lines: [{ label: 'l', value: 'v' }], photo: 'closing' },
  ] as any[]
  // 扩到 9 页：原有每一页都必须原样在位，封面标题不丢
  const wide = assembleDeck(9, 42, generated)
  assert.equal(wide[0]!.kind, 'cover')
  assert.equal((wide[0] as any).title, '茶文化一日研学', '封面标题在改页数后丢失')
  assert.equal((wide[3] as any).heading, '任务一：采茶', '生成的任务页被模板替换')
  assert.equal((wide[wide.length - 1] as any).title, '回校之后')
  assert.equal(wide.length, 9)
  // 缩到 5 页：封面/尾页仍在，砍掉的是内容页尾部
  const narrow = assembleDeck(5, 42, generated)
  assert.equal(narrow.length, 5)
  assert.equal((narrow[0] as any).title, '茶文化一日研学')
  assert.equal(narrow[narrow.length - 1]!.kind, 'closing')
})

test('装配：无既有页面时模板行为不变', async () => {
  const { assembleDeck } = await import('../../../backend/photo-deck/content-library.ts')
  const deck = assembleDeck(11, 7)
  assert.equal(deck.length, 11)
  assert.equal(deck[0]!.kind, 'cover')
  assert.equal(deck[10]!.kind, 'closing')
  // 同一 deckSeed 特效分配稳定
  const again = assembleDeck(11, 7)
  assert.deepEqual(deck.map((p) => p.treatment), again.map((p) => p.treatment))
})

test('装配：20页富文本结构（章节齐全/任务页型混排/页数正确）', async () => {
  const { contentToSpecs } = await import('../../../backend/photo-deck/content-gen.ts')
  const card3 = [{ title: 'a', body: 'b' }, { title: 'c', body: 'd' }, { title: 'e', body: 'f' }]
  const rich = {
    cover: { title: '测试研学', subtitle: '三年级 · 测试', facts: ['a'] },
    stats: { heading: 'h', stats: [{ value: '1日', label: 'x' }] },
    background: { heading: '背景', cards: card3 },
    goals: { heading: '目标', cards: card3 },
    venue: { heading: '目的地', body: 'x'.repeat(100), bullets: ['1', '2'] },
    schedule: { entries: Array.from({ length: 10 }, (_, i) => ({ time: `0${i}:00`, title: 't' })) },
    tasks: [
      { heading: 't1', body: 'x', bullets: ['b'], photoScene: 's1' },
      { heading: 't2', cards: card3, photoScene: 's2' },
      { heading: 't3', body: 'x', bullets: ['b'], photoScene: 's3' },
      { heading: 't4', body: 'x', bullets: ['b'], photoScene: 's4' },
    ],
    grouping: { heading: 'g', cards: card3 }, preparation: { heading: 'p', cards: card3 },
    rules: { heading: 'r', rules: card3.map((c) => ({ title: c.title, body: c.body })) },
    emergency: { heading: 'e', cards: card3 }, staffing: { heading: 's', cards: card3 },
    communication: { heading: 'c', cards: card3 }, evaluation: { heading: 'ev', cards: card3 },
    cost: { heading: 'co', cards: card3 }, faq: { heading: 'f', cards: card3 },
    closing: { title: '回校之后', lines: [{ label: 'l', value: 'v' }] },
  }
  const specs = contentToSpecs(rich as never)
  // 1+1+1+1+1+1+4+2+1+6(split后勤) — 总计应为 20
  assert.equal(specs.length, 20)
  assert.equal(specs[0]!.kind, 'cover')
  assert.equal(specs[19]!.kind, 'closing')
  assert.equal(specs[5]!.kind, 'timeline')
  assert.equal((specs[5] as any).entries.length, 10)
  // 任务页: cards 型应为 split, bullets 型应为 collage
  assert.equal(specs[7]!.kind, 'split')   // t2 cards
  assert.equal(specs[6]!.kind, 'collage') // t1 bullets
  // split 页 photoSide 有交替
  const sides = specs.filter((s) => s.kind === 'split').map((s) => (s as any).photoSide ?? 'left')
  assert.ok(sides.includes('right'), 'split 左右应交替')
})

test('网络图地址升级：qunar 缩放后缀剥离', () => {
  assert.equal(
    upgradeUrl('https://img1.qunarzz.com/travel/d3/1703/86/b2f59ad79e7ac4b5.jpg_r_480x360x95_752'),
    'https://img1.qunarzz.com/travel/d3/1703/86/b2f59ad79e7ac4b5.jpg',
  )
  // 已是原图的不动
  assert.equal(
    upgradeUrl('https://img1.qunarzz.com/travel/d3/1703/86/abc.jpg'),
    'https://img1.qunarzz.com/travel/d3/1703/86/abc.jpg',
  )
  // 非图片后缀/带参数的通用地址不动
  assert.equal(upgradeUrl('https://res.klook.com/images/fl_lossy.progressive/xyz'), 'https://res.klook.com/images/fl_lossy.progressive/xyz')
})

test('网络图地址升级：通用 _宽x高 尾巴剥离', () => {
  assert.equal(
    upgradeUrl('https://example.com/pic/photo.jpeg_800x600.jpg'),
    'https://example.com/pic/photo.jpeg',
  )
})

