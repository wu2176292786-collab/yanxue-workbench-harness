import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { localAction, type LiveDeck, type LivePage } from '../src/client/showcase-live.ts'
import { registerTsx } from './load-tsx.ts'

const hook=registerTsx()
const {LiveShowcase}=await import('../src/client/LiveShowcase.tsx')
hook.deregister()
function fixture(fields:Partial<LivePage>={}, waiting=false):LiveDeck {
  return {project:'p_test',artifact:'af_test',version:'a'.repeat(64),pageCount:1,mode:'live',exported:false,
    pages:[{number:1,state:'blocked',canRetry:true,sourceSha:'b'.repeat(64),attempt:1,decisionVersion:0,maxCostMinor:10000000,...fields}],
    batch:{enabled:true,state:waiting?'waiting':'blocked',active:0,completed:0,failed:waiting?0:1,queued:0,uncertain:waiting?1:0,total:1}}
}
const markup=(deck:LiveDeck)=>renderToStaticMarkup(createElement(LiveShowcase,{initial:deck}))

test('明确可重试页在原页大图上方有重新生成，费用和页号明确',()=>{
  const deck=fixture()
  const html=markup(deck)
  assert.match(html,/第 1 页未生成.*预计 10 积分.*aria-label="重新生成第 1 页（1 张）">重新生成<.*原页 · 点击放大/s)
  assert.equal((html.match(/>重新生成<\/button>/g)??[]).length,1)
  assert.deepEqual(localAction(deck,1,'retry'),{mode:'live',page:1,expectedAttempt:1,expectedDecisionVersion:0,action:'retry'})
})

test('没有价格时禁用；等待回执、不可确认失败或次数用完时不提供重新生成按钮',()=>{
  assert.match(markup(fixture({maxCostMinor:undefined})),/disabled="" aria-label="重新生成第 1 页（1 张）"/)
  for(const deck of [fixture({state:'uncertain',canRetry:false},true),fixture({canRetry:false}),fixture({attempt:3}),fixture({},true)]){
    assert.doesNotMatch(markup(deck),/aria-label="重新生成/)
    assert.equal(localAction(deck,1,'retry'),null)
  }
})
