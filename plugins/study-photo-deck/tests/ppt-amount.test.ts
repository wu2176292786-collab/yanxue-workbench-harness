import { test } from 'node:test'
import assert from 'node:assert/strict'
import { generateContent, contentToSpecs } from '../server/content-gen.ts'
import { privatePrice, projectFacts, ReviewError, schoolText } from '../src/school-copy.ts'
import { review } from '../server/ppt-review.ts'
import { assembleProjectBrief } from '../src/host/index.ts'

const itinerary = Array.from({length:12}, (_,i) => ({
  title:i===11?'返校交接':'观察任务'+(i+1), day:i<8?1:2, startAt:'09:00',
}))
const facts = projectFacts({requirements:{students:38},itinerary})

// Synthetic reply with all high-priority sections. The real rejected text was not stored.
test('12 页方案的第 9 页组织安排允许每人领取材料，实际采购价仍拒绝，均不重试', async t => {
  const names = ['YX_DECK_LLM_MOCK','YX_DECK_LLM_KEY','YX_DECK_LLM_BASE']
  const env = Object.fromEntries(names.map(k=>[k,process.env[k]]))
  t.after(() => {
    for (const k of names) {
      if (env[k] === undefined) delete process.env[k]
      else process.env[k] = env[k]
    }
  })
  process.env.YX_DECK_LLM_MOCK = '1'
  const {content:c} = await generateContent('茶园',6)
  const section = (heading:string) => ({heading,cards:[{title:'分工',body:'小组长点名'}]})
  c.grouping=section('小组安排')
  c.preparation=section('出发准备')
  c.venue={heading:'茶园',body:'记录芽叶形态',bullets:[],photoScene:'茶园'}
  c.cost=section('费用说明')
  const card=c.grouping.cards[0]!
  const pages = contentToSpecs(c,12,facts)
  assert.equal(pages[8]?.kicker,'组织安排')
  assert.equal(pages.length,12)
  delete process.env.YX_DECK_LLM_MOCK
  process.env.YX_DECK_LLM_BASE = 'http://127.0.0.1:1'
  process.env.YX_DECK_LLM_KEY = 'fixture'
  const model=t.mock.method(globalThis,'fetch',async () => Response.json({choices:[{message:{content:JSON.stringify(c)}}]}))
  const generate=()=>generateContent('茶园',12,facts,false)
  card.body='每人1份观察记录单'
  await generate()
  card.body='完成本次观察任务'
  await generate()
  card.body='每人1份观察记录单，内部采购成本617.89元'
  await assert.rejects(generate(),(err:unknown)=>{
    assert(err instanceof ReviewError)
    assert.equal(err.status,422)
    assert.equal(err.rule.key,'POL_AGENT_READ_REDACTED')
    assert.match(err.message,/第 9 页/)
    assert.doesNotMatch(err.message,/617|记录单/)
    return true
  })
  assert.equal(model.mock.callCount(),3)
})

const publicCopy=[
  '每人1份观察记录单','每人 ２ 支铅笔','每人1张任务卡','每人1本研学手册','每人1瓶水',
  '人均3分钟','每人1次发言机会','38名学生，每人1项职责','每人1份表格，每人2支笔',
  '完成本次观察任务','小组完成本页练习','完成本组记录','每人一张卡片，费用另行通知。',
  '每人1份任务单，完成本次练习','每人1个角色','每人1张照片','每人1条建议','完成本次评价','每人1张任务卡，08:30集合',
]
const protectedCopy=[
  '内部采购成本617.89元','成本','毛 利 20%','返佣','每人38','每人 ５００','人均约120','每人1.5',
  '每人1元','每人1块钱','每人1万元','每人68/份','每人 ￥30','单价15','人均1.5元',
  '人民币300','RMB 100','12/车','一百元','供应商内部价格','采购价','车费：300','人均预算',
  '每人1份记录单，另收38','每人1份，617.89','每人1份，采购价6.5','每人1份，另每人40',
  '完成本次成本核算','完成本组任务，毛利18%','完 成 本 次 观 察，供应商协议价 450',
  '每人1张卡片，内部费用','完成本次任务，每人50元','每人1份，单\u200b价3','每人1份，底价',
  '每人1张车票，每人另付20','人均1瓶水，报价另附','每人1块','每人100台币','每人1份，另付8.5','每人1份成本表','每人1份，收费标准待定',
]
test('活动数量和教学用语在输入、行程和定稿三个位置都能保留',()=>{
  for (const s of publicCopy) {
    assert.equal(privatePrice(s),false,s)
    assert.equal(schoolText(s),s.replace(/。$/,''),s)
    assert.equal(projectFacts({itinerary:[{title:s}]}).stops[0]?.title,s)
    review([{kind:'split',heading:s,cards:[{body:s}]}])
  }
})
test('金额和经营信息优先，正常活动用语不得掩盖同字段、相邻卡片或配图中的价格',()=>{
  for(const s of protectedCopy) {
    assert.equal(privatePrice(s),true,s)
    for (const safe of publicCopy) {
      assert.ok(privatePrice(safe+'，'+s))
      assert.ok(privatePrice(s+'。'+safe))
    }
    assert.throws(()=>projectFacts({itinerary:[{title:s}]}),ReviewError)
    for (const fields of [{note:s},{photoScene:s},{heading:s},{cards:[{body:'完成本次记录'},{title:s}]}]) {
      assert.throws(()=>review([{kind:'split',...fields}]),(e:unknown)=>
        e instanceof ReviewError && e.rule.key==='POL_AGENT_READ_REDACTED' && e.status===422)
    }
  }
})
test('公开简报保留活动材料，不带预算字段、m09 或混入的单价',()=>{
  const {brief}=assembleProjectBrief({
    requirements:{students:38,budgetPerHead:715},
    itinerary:[{title:'完成本组观察任务',activity:'每人1份记录单'},
      {title:'茶园观察1',startAt:'09:00',endAt:'10:00',activity:'每人1份任务卡'}],
    proposal:{m09:{content:'内部采购价617.89元'},m01:{content:'每人2支笔。单价65元'}},
    budgetItems:[{name:'车辆',unitPriceMinor:61789}],
  },{},'茶园')
  assert.match(brief,/每人1份记录单/)
  assert.match(brief,/茶园观察1 每人1份任务卡/)
  assert.match(brief,/每人2支笔/)
  assert.doesNotMatch(brief,/715|617|65|单价|采购|预算/)
})
test('拦截提示仅显示页码、位置与类别，不回显内容、未知字段名或金额',()=>{
  for (const [fields,location] of [
    [{cards:[{body:'秘密记录：内部成本617.89'}]},'第 1 张卡片正文'],
    [{photoScene:'秘密记录：内部成本617.89'},'配图说明'],
    [{'秘密记录':'内部成本617.89'},'页面内容'],
  ] as const){
    assert.throws(()=>review([{kind:'split',...fields}]),(e:unknown)=>{
      assert(e instanceof ReviewError)
      assert(e.message.includes(location))
      assert.match(e.message,/内部经营信息/)
      assert.doesNotMatch(e.message,/617|秘密记录/)
      return true
    })
  }
})
