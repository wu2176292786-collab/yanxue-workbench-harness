import { batchPriceFromCatalog } from '../src/client/showcase-live.ts'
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
  assert.equal(localAction(make(),1,'source'),null)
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
  assert.match(showcaseConflict({code:'stale_artifact'}), /策划数据已修改/)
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

import { batchEstimate, generationFence, progressDelay, type LiveBatch } from '../src/client/showcase-live.ts'

function batchJob(state:LiveBatch['state'],...rows:Partial<LivePage>[]):LiveDeck {
  const pages=rows.map((r,i)=>({...make(r).pages[0],number:i+1}))
  const count=(s:LivePage['state'])=>pages.filter(p=>p.state===s).length
  return {...make(),pageCount:pages.length,pages,batch:{enabled:true,state,total:pages.length,
    queued:count('ready'),active:count('submitted'),completed:count('review')+count('accepted'),
    uncertain:count('uncertain'),failed:count('blocked')}}
}

test('整套美化只在主机开放时显示，页数、状态和重试权限必须可信',()=>{
  const d=batchJob('idle',{},{})
  assert.deepEqual(liveDeck(d,d),d)
  assert.equal(localAction(make(),1,'batch'),null)
  assert.equal(localAction(make({state:'blocked',canRetry:true}),1,'retry'),null)
  for (const bad of [{total:3},{queued:1},{completed:1},{active:-1},{uncertain:'0'},
    {failed:NaN},{state:'bad'},{enabled:false}]) {
    assert.equal(liveDeck({...d,batch:{...d.batch,...bad}},d),null)
  }
  assert.equal(liveDeck({...d,pages:[{...d.pages[0],canRetry:'true'},d.pages[1]]},d),null)
  assert.deepEqual(localAction(d,2,'batch'),{mode:'live',action:'batch'})
  const blocked=batchJob('blocked',{state:'blocked'},{})
  assert.deepEqual(localAction(blocked,1,'batch'),{mode:'live',action:'batch'})
  assert.equal(localAction(batchJob('blocked',{state:'blocked'}),1,'batch'),null)
})

test('预计积分仅汇总本轮未开始的页；缺价格、超安全整数不报假总价',()=>{
  const d=batchJob('idle',{maxCostMinor:1234567},{maxCostMinor:7654321},
    {state:'accepted',decision:{picked:'source'}})
  assert.equal(credits(batchEstimate(d)!),'8.888888')
  assert.equal(batchEstimate(batchJob('idle',{maxCostMinor:1},{})),undefined)
  assert.equal(batchEstimate(batchJob('idle',{maxCostMinor:Number.MAX_SAFE_INTEGER},{maxCostMinor:1})),undefined)
  assert.equal(batchEstimate(batchJob('done',{state:'accepted',decision:{picked:'source'}})),undefined)
})

test('后台运行或等待回执时刷新只查询；能审已完成页，不能并行提交、补发或擅自采用',()=>{
  const review:Partial<LivePage>={state:'review',candidate:{sha:'d'.repeat(64),verdict:{state:'needs-review',findings:[]}}}
  for (const state of ['running','waiting'] as const) {
    const d=batchJob(state,{},{state:'blocked',canRetry:true},review)
    assert.ok(progressDelay(d,0,false)!>0)
    assert.equal(localAction(d,1,'batch'),null)
    assert.equal(localAction(d,1,'generate'),null)
    assert.equal(localAction(d,2,'retry'),null)
    assert.ok(localAction(d,3,'candidate'))
    assert.equal(localAction(d,3,'export'),null)
  }
  assert.ok(progressDelay(make({state:'submitted'}),0,false))
  assert.ok(progressDelay(make({state:'uncertain'}),0,false))
  assert.equal(progressDelay(batchJob('review',review),0,false),null)
  assert.equal(progressDelay(make(),0,false),null)
  assert.equal(progressDelay(make(),10,false),30000)
})

test('只有明确可重试的失败页才可由用户发起重试，尝试和版本不可错配',()=>{
  const d=batchJob('blocked',{state:'blocked',attempt:2,decisionVersion:4,canRetry:true})
  assert.deepEqual(localAction(d,1,'retry'),{
    mode:'live',action:'retry',page:1,expectedAttempt:2,expectedDecisionVersion:4,
  })
  for (const row of [{},{canRetry:false},{canRetry:true,attempt:3},{canRetry:true,state:'uncertain'},
    {canRetry:true,state:'ready'}] as Partial<LivePage>[]) {
    assert.equal(localAction(batchJob('blocked',{state:'blocked',...row}),1,'retry'),null)
  }
  assert.ok(localAction(batchJob('blocked',{state:'blocked',canRetry:false}),1,'source'))
})

test('断网后读到相同页面仍冻结生成，确认任务已受理后才解除',()=>{
  const d=batchJob('idle',{},{})
  const unresolved=generationFence(d,2,'batch')!
  assert.equal(unresolved(structuredClone(d)),true)
  assert.ok(progressDelay(d,0,unresolved(d)))
  assert.equal(unresolved(batchJob('running',{},{})),false)
  assert.equal(unresolved(batchJob('waiting',{state:'uncertain'},{})),false)
  const single=generationFence(d,1,'generate')!
  assert.equal(single(batchJob('running',{},{state:'submitted'})),true)
  assert.equal(single(batchJob('running',{state:'submitted'},{})),false)
  const blocked=batchJob('blocked',{state:'blocked',canRetry:true})
  const retry=generationFence(blocked,1,'retry')!
  assert.equal(retry(structuredClone(blocked)),true)
  assert.equal(retry(batchJob('blocked',{state:'blocked',attempt:2,canRetry:true})),false)
  assert.equal(generationFence(d,1,'source'),null)
})

test('整套预估读取正式同源积分目录，不取别的模型或伪造价格',()=>{
  const model='gpt-image-2.6-sunburst'
  const quote=(creditsPerImage:unknown)=>({model,creditsPerImage})
  const catalog=(...imageModels:unknown[])=>({pricing:{imageModels}})
  assert.equal(batchPriceFromCatalog(catalog({model:'other',creditsPerImage:1},quote(10))),10_000_000)
  for(const bad of [null,{},catalog(),catalog({model:'other',creditsPerImage:5}),catalog(quote(10),quote(5)),catalog(quote('10')),catalog(quote(-1))]){
    assert.equal(batchPriceFromCatalog(bad),undefined)
  }
})

test('付费重做只绑定当前未采纳候选；不冒充失败重试，不带积分或审批',()=>{
  const candidate={sha:'e'.repeat(64),verdict:{state:'needs-review' as const,findings:[]}}
  const row:Partial<LivePage>={state:'review',candidate,canRedo:true,attempt:2,decisionVersion:3}
  const d=batchJob('review',row)
  assert.ok(liveDeck(d,d))
  assert.deepEqual(localAction(d,1,'redo'),{
    mode:'live',action:'redo',page:1,expectedAttempt:2,expectedDecisionVersion:3,sha:candidate.sha,
  })
  assert.equal(localAction(d,1,'retry'),null)
  assert.equal(localAction(d,1,'generate'),null)
  // A detected text error must block adoption, not the operator's explicit redo.
  const mismatch=batchJob('review',{...row,candidate:{...candidate,verdict:{state:'blocked',findings:['往程误写成住宿']}}})
  assert.equal(localAction(mismatch,1,'candidate'),null)
  assert.ok(localAction(mismatch,1,'redo'))
  assert.ok(localAction(mismatch,1,'source'))
})

test('无重做权限、已选择、已导出、未结清、达到上限等都没有重做操作',()=>{
  const row:Partial<LivePage>={state:'review',canRedo:true,
    candidate:{sha:'d'.repeat(64),verdict:{state:'needs-review',findings:[]}}}
  const d=batchJob('review',row)
  assert.equal(liveDeck({...d,pages:[{...d.pages[0],canRedo:1}]},d),null)
  for(const next of [{...d,batch:undefined},{...d,exported:true},
    batchJob('review',{...row,canRedo:undefined}),batchJob('review',{...row,canRedo:false}),
    batchJob('review',{...row,attempt:3}),batchJob('review',{...row,candidate:undefined}),
    batchJob('review',{...row,state:'accepted',decision:{picked:'source'}}),
    batchJob('review',{...row,state:'accepted',decision:{picked:'candidate'}}),
    batchJob('blocked',{...row,state:'blocked',canRetry:true}),batchJob('waiting',row),
    batchJob('running',row),batchJob('review',row,{state:'uncertain'})]){
    assert.equal(localAction(next,1,'redo'),null)
  }
})

test('重做断线后老候选不能再次发出，只有尝试更新才解除冻结',()=>{
  const row:Partial<LivePage>={state:'review',canRedo:true,
    candidate:{sha:'d'.repeat(64),verdict:{state:'needs-review',findings:[]}}}
  const d=batchJob('review',row)
  const pending=generationFence(d,1,'redo')!
  assert.equal(pending(structuredClone(d)),true)
  assert.ok(progressDelay(d,0,pending(d)))
  assert.equal(pending(batchJob('running',{state:'submitted',attempt:2})),false)
  assert.equal(pending(batchJob('review',{...row,attempt:2})),false)
})
