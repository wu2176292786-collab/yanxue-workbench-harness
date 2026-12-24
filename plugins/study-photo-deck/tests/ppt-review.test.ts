import { test } from 'node:test'
import assert from 'node:assert/strict'
import { assembleProjectBrief } from '../src/host/index.ts'
import { privatePrice, projectFacts, schoolText, validateFacts, ReviewError } from '../src/school-copy.ts'
import { rules } from '../src/ppt-rules.ts'
import { checkCapacity, review, timelines, useFacts } from '../server/ppt-review.ts'
import { contentToSpecs, generateContent } from '../server/content-gen.ts'

function project(count = 12) {
  return {
    requirements: { students: { value: 38 }, teachers: 4, budgetPerHead: 711 },
    itinerary: Array.from({ length: count }, (_,i) => ({
      title: '环节' + (i + 1), startAt: String(i).padStart(2,'0') + ':00',
      activity: i === count - 1 ? '返校交接终点' : '交流',
    })),
    budgetItems: [{ name: '代采费用', unitPriceMinor: 61789 }],
    proposal: [{key: 'm09', section: {content: '车辆|12345'}}, {key: 'm01', section: {content: '观察昆虫。底价 230 元'}}],
  }
}
async function fixture() {
  const prev = process.env.YX_DECK_LLM_MOCK
  process.env.YX_DECK_LLM_MOCK = '1'
  try { return (await generateContent('四年级',6)).content }
  finally {
    if (prev === undefined) delete process.env.YX_DECK_LLM_MOCK
    else process.env.YX_DECK_LLM_MOCK = prev
  }
}

test('本体来源保留原标签，价格保护是本地校方稿策略', () => {
  assert.equal(rules.facts.key, 'R_FACTS_BY_PROGRAM')
  assert.equal(rules.facts.enforcement,'hard')
  assert.equal(rules.privacy.key, 'POL_AGENT_READ_REDACTED')
  assert.ok(rules.privacy.provenance.length && rules.facts.provenance.length)
})

test('校方稿只传公开素材，预算、成本表、手册夹带金额不进文案输入', () => {
  const snap = project(32)
  const {brief} = assembleProjectBrief(snap,{chapters:{c:{content:'小组观察。内部采购价 620 元'}}},'春游')
  assert.doesNotMatch(brief,/617|711|12345|230|620|预算|底价|采购价|代采费用/)
  assert.match(brief,/小组观察/)
  assert.match(brief,/返校交接终点/)
  assert.equal(schoolText('校方汇报，不要放入内部采购成本'), '校方汇报')
  assert.equal(JSON.stringify(projectFacts(snap)).includes('617'),false)
})

test('价格出现在其他标题、备注、卡片或配图文字时，拒绝导出且错误信息不回显金额', () => {
  for (const value of ['毛 利 20%', '采购单价617.89','结算价','６１７．８９ 元','¥320','供应商协议价']) {
    assert.ok(privatePrice(value))
    assert.throws(()=>review([{kind:'split',cards:[{body:value}]}]), (e: unknown) =>
      e instanceof ReviewError && e.rule.key === rules.privacy.key && !e.message.includes(value))
  }
  assert.equal(privatePrice('四年级，38人，分6组。费用另行通知。'),false)
})

test('项目资料缺项和行程含成本时明确提示', () => {
  for (const v of [0, -1, 2.5, '38/83',true]) assert.throws(()=>projectFacts({requirements:{students:v}}), ReviewError)
  assert.throws(()=>validateFacts({stops:[{day:1,title:''}]}), /第 1 条/)
  assert.throws(()=>projectFacts({itinerary:[{title:'采购价 600 元'}]}), /公开行程/)
})

test('封面与统计由项目覆盖，教师人数和分组保留', async () => {
  const c = await fixture()
  c.cover.facts=['83名学生','4名带队教师']
  c.stats.stats[1]!.value='83人'
  c.cost={heading:'内部成本',cards:[{title:'成本',body:'617.89元'}]}
  const facts=projectFacts(project(8))
  useFacts(c,facts)
  assert.deepEqual(c.cover.facts,['38名学生','4名带队教师'])
  assert.equal(c.stats.stats[1]!.value,'38人')
  assert.doesNotMatch(JSON.stringify(c),/617|83名|成本/)
  review([{kind:'split',cards:[{body:'每组6名学生，4名带队教师，共38名学生'}]}],{students:38,stops:[]})
})

test('手动修改后的冲突在导出前复核，旧稿也检查跨页矛盾', () => {
  const cover = {kind:'cover',facts:['38名学生']}
  for (const text of ['学生人数：83 人','83名学生','本次有８３位同学']) {
    assert.throws(()=>review([cover,{kind:'split',intro:text}]),/第 2 页学生人数/)
  }
  assert.throws(()=>review([cover,{kind:'stats',stats:[{label:'参加学生',value:'83人'}]}]),/第 2 页学生人数/)
  assert.throws(()=>review([{...cover,facts:['4名老师']}],{students:38,stops:[]}),/保留项目人数/)
})

test('同日 11、12、22、23、31、64 条按顺序续页，模型遗漏末条也保留', async () => {
  const c=await fixture()
  for(const n of [11,12,22,23,31,64]){
    const facts=projectFacts(project(n))
    const needed=Math.ceil(n/11)
    const pages=contentToSpecs(c,needed+4,facts) as any[]
    const ts=pages.filter(p=>p.kind==='timeline')
    assert.equal(ts.length,needed)
    assert.ok(ts.every(p=>p.entries.length<=11))
    assert.equal(ts.at(-1).entries.at(-1).detail,'返校交接终点')
    assert.equal(ts.flatMap(p=>p.entries).length,n)
    assert.ok(pages.some(p=>p.kind==='rules'))
    assert.ok(pages.some(p=>p.kicker==='实践任务 01'))
    ts.at(-1).entries.pop()
    assert.throws(()=>review(pages,facts),/原行程/)
  }
})
test('两天行程各有标题，删除续页、数量相同但调换内容均报错', () => {
  const facts=projectFacts(project(12))
  facts.stops.slice(8).forEach(s=>s.day=2)
  const pages=timelines([],facts)
  assert.deepEqual(pages.map(p=>p.heading),['第1天日程','第2天日程'])
  assert.throws(()=>review(pages.slice(0,1),facts),/缺失/)
  pages[1]!.entries.reverse()
  assert.throws(()=>review(pages,facts),/第 2 页/)
})
test('不能用减少日程换取页数，页数不足明确给出最小值', () => {
  assert.throws(()=>checkCapacity(3,6),/至少需要 7 页/)
  assert.throws(()=>checkCapacity(37,40),/分册/)
})
test('只有一句话、无项目行程时也完整拆分页', async () => {
  const c=await fixture()
  c.schedule.entries.push(...c.schedule.entries)
  const pages=contentToSpecs(c,6) as any[]
  assert.equal(pages.filter(p=>p.kind==='timeline').flatMap(p=>p.entries).length,16)
})

test('指定不重试时，文案残缺只提交一次', async t => {
  const before = process.env.YX_DECK_LLM_MOCK
  const key = process.env.YX_DECK_LLM_KEY
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => Response.json({choices:[{message:{content:'{}'}}]}))
  try {
    delete process.env.YX_DECK_LLM_MOCK
    process.env.YX_DECK_LLM_KEY = 'fixture'
    await assert.rejects(generateContent('只提交一次',12,{stops:[]},false),/未重试/)
    assert.equal(fetchMock.mock.callCount(),1)
  } finally {
    if (before === undefined) delete process.env.YX_DECK_LLM_MOCK
    else process.env.YX_DECK_LLM_MOCK=before
    if (key === undefined) delete process.env.YX_DECK_LLM_KEY
    else process.env.YX_DECK_LLM_KEY=key
  }
})

test('空白方案补齐学生数后，费用页的默认文字不会拦住草稿导出', async () => {
  const { assembleDeck } = await import('../server/content-library.ts')
  const draft = assembleDeck(11, 20260415)
  const cost = draft.find(p => p.kicker === '费用说明')
  assert.ok(cost && cost.kind === 'split' && cost.intro?.includes('校方稿不列金额'))
  for (const p of draft) if (p.kind === 'stats') {
    for (const stat of p.stats) if (stat.label === '参加学生') stat.value = '38人'
  }
  review(draft)
  cost.intro = '内部采购成本617.89元'
  assert.throws(() => review(draft), ReviewError)
})
