import { test } from 'node:test'
import assert from 'node:assert/strict'
import { credits, liveDeck, localAction, showcaseProgress, type LiveDeck, type LivePage } from '../src/client/showcase-live.ts'

const scope = {project:'p_a', artifact:'a_b', version:'a'.repeat(64), pageCount:1}
const sourceSha='b'.repeat(64)
const make = (fields:Partial<LivePage>={}):LiveDeck => ({
  ...scope, mode:'live', exported:false,
  pages:[{number:1, state:'ready', attempt:1, decisionVersion:0, sourceSha,...fields}],
})


test('未启用、离线、错项目、错稿或版本、页数不符都不显示正式入口',()=>{
  for (const bad of [null,{}, {mode:'offline'}, {...make(),mode:'offline'}, {...make(),artifact:'else'},
    {...make(),project:'p_b'}, {...make(),version:'c'.repeat(64)}, {...make(),pageCount:2},
    {...make(),pages:[]}, make({number:2}),make({attempt:4}),make({decisionVersion:-1}),
    {...make(),exported:true}]) assert.equal(liveDeck(bad,scope),null)
  assert.deepEqual(liveDeck(make(),scope),make())
})

test('可选服务端单张价格用百万分之一积分显示，非法价格不开放制作',()=>{
  assert.ok(liveDeck(make(),scope))
  assert.ok(liveDeck(make({maxCostMinor:10001025}),scope))
  for (const maxCostMinor of [0,-1,1.1,Number.MAX_SAFE_INTEGER+1]) {
    assert.equal(liveDeck(make({maxCostMinor}),scope),null)
  }
  assert.equal(credits(10001025),'10.001025')
  assert.equal(credits(1),'0.000001')
  assert.equal(credits(10000000),'10')
})

test('一次点击限本页本次，命令不传价格或身份；无审批或自动重试',()=>{
  const job=make({maxCostMinor:10001025})
  assert.deepEqual(localAction(job,1,'generate'),{
    mode:'live',page:1,expectedAttempt:1,expectedDecisionVersion:0,action:'generate',
  })
  for (const action of ['prepare','approve','retry','resume','start']) {
    assert.equal(localAction(job,1,action as never),null)
  }
  for(const deck of [make({state:'uncertain'}),make({state:'submitted'})]) {
    for(const action of ['generate','source','candidate','export'] as const) {
      assert.equal(localAction(deck,1,action),null)
    }
  }
  assert.equal(localAction(make({state:'blocked'}),1,'generate'),null)
  assert.equal(localAction(make(),2,'generate'),null)
})

test('逐页审核绑定图片、尝试和决定版本；事实阻断时只能明确选择原页，全确认才可导出',()=>{
  const blocked=make({state:'review',attempt:2,decisionVersion:4,
    candidate:{sha:'d'.repeat(64),verdict:{state:'blocked',findings:['金额不符']}}})
  assert.equal(localAction(blocked,1,'candidate'),null)
  assert.deepEqual(localAction(blocked,1,'source'),{
    mode:'live',page:1,expectedAttempt:2,expectedDecisionVersion:4,
    action:'choose',picked:'source',confirmReviewed:true,sha:sourceSha,
  })
  assert.equal(localAction(blocked,1,'export'),null)
  assert.equal(liveDeck(make({...blocked.pages[0],state:'accepted',decision:{picked:'candidate'}}),scope),null)
  const accepted=make({...blocked.pages[0],state:'accepted',decision:{picked:'source'},decisionVersion:5})
  assert.deepEqual(localAction(accepted,1,'export'),{mode:'live',action:'export',expectedDecisions:[5]})
  assert.equal(localAction({...accepted,exported:true},1,'source'),null)
})

import { LIVE_SHOWCASE_PAGE_LIMIT, proposalDeckRequest, showcaseConflict } from '../src/client/proposal-deck.ts'

test('方案入口区分两种稿件，绑定项目和版本，不自动生图或覆盖原稿', () => {
  for (const edition of ['full', 'brief'] as const) {
    const request = proposalDeckRequest('p_demo', 37, edition)
    if (edition === 'brief') assert.match(request, /目标 24 页，通常 20–30 页.*不足.*不凑页/)
    assert.match(request, /study_generate_proposal_deck/)
    assert.match(request, /study_planning_record_artifact/)
    assert.ok(request.includes(JSON.stringify({ projectId: 'p_demo', expectedRevision: 37, edition, layout: 'landscape_16_9' })))
    assert.match(request, /不生图、不覆盖旧文件/)
  }
  assert.equal(LIVE_SHOWCASE_PAGE_LIMIT, 40)
})

test('超页、旧稿、竖版和未知冲突不共用刷新提示', () => {
  const issue = showcaseConflict({code:'showcase_page_limit', pageCount:86, limit:40})
  assert.match(issue, /86 页.*40 页.*校方汇报精简版/)
  assert.doesNotMatch(issue, /刷新/)
  assert.match(showcaseConflict({code:'source_changed'}), /刷新展播/)
  assert.match(showcaseConflict({code:'stale_artifact'}), /策划已过期/)
  assert.match(showcaseConflict({code:'bad_source_aspect'}), /16:9/)
  assert.equal(showcaseConflict({message:'这份文稿超过了限制。'}), '这份文稿超过了限制。')
  for (const bad of [null, {}, {code:'showcase_page_limit', limit:-1, pageCount:1}, {message:42}]) {
    assert.doesNotMatch(showcaseConflict(bad), /刷新|undefined|已变/)
  }
})

test('放映版只有每页均采用模型结果时才算全套美化', () => {
  const original = make({state:'accepted',decision:{picked:'source'}}).pages[0]
  const generated = make({state:'accepted',decision:{picked:'candidate'},
    candidate:{sha:'d'.repeat(64),verdict:{state:'needs-review',findings:[]}}}).pages[0]
  const pending = make({state:'review',candidate:generated.candidate}).pages[0]
  const job:LiveDeck = {...make(),pageCount:3,
    pages:[generated,{...original,number:2},{...pending,number:3}]}
  assert.deepEqual(showcaseProgress(job),{adopted:1,original:1,remaining:1,allEnhanced:false})
  assert.equal(showcaseProgress({...job,pages:[generated,{...original,number:2},{...generated,number:3}]}).allEnhanced,false)
  assert.equal(showcaseProgress({...job,pages:[generated,{...generated,number:2},{...generated,number:3}]}).allEnhanced,true)
})
