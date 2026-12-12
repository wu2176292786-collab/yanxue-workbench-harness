import { test } from 'node:test'
import assert from 'node:assert/strict'
import { credits, liveDeck, localAction, type LiveDeck, type LivePage } from '../src/client/showcase-live.ts'

const scope = {project:'p_a', artifact:'a_b', version:'a'.repeat(64), pageCount:1}
const sourceSha='b'.repeat(64)
const quote = {managementPath:'/__yx/showcase/review/'+'f'.repeat(32), model:'img-standard',
  maxCostMinor:10001025,expiresAt:Math.floor(Date.now()/1000)+110}
const make = (fields:Partial<LivePage>={}):LiveDeck => ({
  ...scope, mode:'live', exported:false,
  pages:[{number:1, state:'ready', attempt:1, decisionVersion:0, sourceSha,...fields}],
})
const order = make({state:'awaiting-approval',quote})

test('未启用、离线、错项目、错稿或版本、页数不符都不显示正式入口',()=>{
  for (const bad of [null,{}, {mode:'offline'}, {...make(),mode:'offline'}, {...make(),artifact:'else'},
    {...make(),project:'p_b'}, {...make(),version:'c'.repeat(64)}, {...make(),pageCount:2},
    {...make(),pages:[]}, make({number:2}),make({attempt:4}),make({decisionVersion:-1}),
    {...make(),exported:true}]) assert.equal(liveDeck(bad,scope),null)
  assert.deepEqual(liveDeck(make(),scope),make())
})

test('只接收管理页内固定路径与单页整数报价；积分按百万分之一精确显示',()=>{
  assert.deepEqual(liveDeck(order,scope),order)
  for (const path of ['https://wrong.test/', '//wrong.test/', 'javascript:void(0)',
    quote.managementPath+'?token=abc',quote.managementPath+'%2f',quote.managementPath+'/../']) {
    assert.equal(liveDeck(make({state:'awaiting-approval',quote:{...quote,managementPath:path}}),scope),null)
  }
  for (const q of [{maxCostMinor:0},{maxCostMinor:1.1},{maxCostMinor:Number.MAX_SAFE_INTEGER+1},
    {expiresAt:Date.now()},{model:' '}]) {
    assert.equal(liveDeck(make({state:'awaiting-approval',quote:{...quote,...q}}),scope),null)
  }
  assert.equal(credits(10001025),'10.001025')
  assert.equal(credits(1),'0.000001')
  assert.equal(credits(10000000),'10')
})

test('只允许询价，实例不能批准、重发，未知回执不得进入合成或自行退回原页',()=>{
  assert.deepEqual(localAction(make(),1,'prepare'),{
    mode:'live',page:1,expectedAttempt:1,expectedDecisionVersion:0,action:'prepare',
  })
  for(const deck of [order,make({state:'uncertain'}),make({state:'submitted'})]) {
    for(const action of ['prepare','approve','retry','resume','source','candidate','export']) {
      assert.equal(localAction(deck,1,action as never),null)
    }
  }
  assert.equal(localAction(make({state:'blocked'}),1,'prepare'),null)
  assert.equal(localAction(make({state:'expired'}),1,'prepare')?.action,'prepare')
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
