import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import {
  liveDeck, localAction, reviewDetails, reviewQueue, reviewTarget, showcaseProgress,
  type LiveDeck, type LivePage, type ReviewCheck,
} from '../src/client/showcase-live.ts'
import { registerTsx } from './load-tsx.ts'

const hooks=registerTsx()
const { LiveShowcase }=await import('../src/client/LiveShowcase.tsx')
hooks.deregister()

const changed:ReviewCheck={kind:'date',status:'changed',expected:'4月16日',observed:'4月18日'}
const uncertain:ReviewCheck={kind:'safety',status:'uncertain',expected:'雨天改室内标本观察'}
const matched:ReviewCheck={kind:'people',status:'matched',expected:'100名学生'}
const protectedText:ReviewCheck={kind:'amount',status:'protected',expected:'219元/生'}
const page=(checks?:ReviewCheck[],blocked=false):Partial<LivePage>=>({
  state:'review', canRedo:true,
  candidate:{sha:'e'.repeat(64),verdict:{state:blocked?'blocked':'needs-review',findings:[],checks}},
})
const accepted=(picked:'source'|'candidate',decisionVersion:number):Partial<LivePage>=>({
  ...page([matched]),state:'accepted',canRedo:false,decision:{picked},decisionVersion,
})
function deck(...rows:Partial<LivePage>[]):LiveDeck {
  const pages=rows.map((row,i):LivePage=>({
    number:i+1,attempt:1,decisionVersion:0,state:'ready',sourceSha:'b'.repeat(64),...row,
  }))
  const count=(state:LivePage['state'])=>pages.filter(p=>p.state===state).length
  return {mode:'live',project:'p_a',artifact:'a_b',version:'a'.repeat(64),pageCount:pages.length,exported:false,
    pages,batch:{enabled:true,state:count('submitted')?'running':count('ready')?'idle':'review',total:pages.length,
      queued:count('ready'),active:count('submitted'),completed:count('review')+count('accepted'),
      uncertain:count('uncertain'),failed:count('blocked')}}
}
function render(initial:LiveDeck) {
  assert.ok(liveDeck(initial,initial))
  return renderToStaticMarkup(createElement(LiveShowcase,{initial,entry:true}))
}

test('可疑页、未核实页、失败页、普通页依次集中；已选页和未拿到回执的生成不混入核对列表',()=>{
  const d=deck(page([matched]),page(),page([changed],true),accepted('source',1),
    {state:'uncertain'},{state:'blocked'},page([uncertain,matched]),page([protectedText]),page([changed]))
  const queue=reviewQueue(d)
  assert.deepEqual(queue.ordered.map(p=>p.number),[3,9,2,7,6,1,8])
  assert.equal(reviewTarget(d),3)
  assert.equal(reviewTarget(d,7),7)
  assert.equal(reviewTarget(d,99),3)
  assert.equal(showcaseProgress(d).remaining,8)
  assert.equal(localAction(d,1,'export'),null)
})

test('先到的普通页不固定焦点；后到的疑似变动页优先，但不会打断主动选页',()=>{
  const first=deck(page([matched]),{state:'submitted'})
  const later=deck(page([matched]),page([changed],true))
  assert.equal(reviewTarget(first),1)
  assert.equal(reviewTarget(later),2)
  assert.equal(reviewTarget(later,1),1)
  assert.equal(reviewTarget(deck(page([matched]),accepted('source',2))),1)
})

test('阻断页并排显示两张图及具体日期、人数和安全提示；只能重做该页或保留原页',()=>{
  const d=deck(page([matched]),page([uncertain,matched,protectedText,changed],true))
  const html=render(d)
  assert.match(html,/第 2 页原页/)
  assert.match(html,/第 2 页美化候选/)
  assert.match(html,/grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/)
  assert.match(html,/日期与时间 · 疑似变动.*原稿：4月1<mark[^>]*>6<\/mark>日.*美化后：4月1<mark[^>]*>8<\/mark>日.*安全提示 · 未能核实.*雨天改室内标本观察/)
  assert.match(html,/人数 · 识别一致.*100名学生/)
  assert.match(html,/金额 · 已沿用原稿.*219元/)
  assert.match(html,/只重做第 2 页/)
  assert.match(html,/已核对，保留原页/)
  assert.doesNotMatch(html,/已核对，采用候选|合成并下载/)
  assert.deepEqual(reviewDetails(d.pages[1]).warnings,[changed,uncertain])
  assert.equal(localAction(d,2,'candidate'),null)
  assert.ok(localAction(d,2,'redo'))
})

test('旧稿没有逐项证据仍需人工核对；只有点击审核且预览已加载才可采用',()=>{
  for (const checks of [undefined,[],[uncertain]]) {
    const d=deck(page(checks))
    const html=render(d)
    assert.match(html,/需人工核对/)
    if(!checks?.length)assert.match(html,/未完成自动比对/)
    assert.match(html,/disabled="">已核对，采用候选/)
    assert.doesNotMatch(html,/合成并下载|下载放映版/)
    assert.equal(showcaseProgress(d).remaining,1)
  }
  const matchedOnly=deck(page([protectedText,matched]))
  assert.match(render(matchedOnly),/仍需核对整页/)
  assert.equal(localAction(matchedOnly,1,'export'),null)
})

test('不接受未知类型、非法值和超限的核对证据，也不把文字当网页解释',()=>{
  const good=deck(page([{...changed,observed:'<svg onload=alert(1)>'}]))
  const html=render(good)
  assert.match(html,/&lt;svg onload=alert\(1\)&gt;/)
  assert.doesNotMatch(html,/<svg onload/)
  for(const bad of [null,[null],[{...changed,kind:'toString'}],[{...changed,status:'ok'}],
    [{...matched,expected:12}],[{...changed,expected:'文'.repeat(301)}],[{...changed,observed:1}],
    Array(41).fill(matched)]) {
    const d=deck(page(bad as ReviewCheck[]))
    assert.equal(liveDeck(d,d),null)
  }
})

test('新稿只提供有报价的整套美化入口，无价格不开放付费按钮',()=>{
  const html=render(deck({maxCostMinor:10_000_000},{maxCostMinor:10_000_000}))
  assert.match(html,/2 页 · 预计 20 积分/)
  assert.match(html,/>美化整套 PPT</)
  assert.doesNotMatch(html,/生成第 1 页|只查询进度|核对页面|下一处待核对/)
  assert.match(render(deck({})),/disabled="">美化整套 PPT/)
})

test('导出前列明美化与原页数量；已导出仍有独立放映版下载链接，不再提供生成或覆盖操作',()=>{
  const d=deck(accepted('candidate',2),accepted('source',3),accepted('candidate',1))
  const before=render(d)
  assert.match(before,/混合放映版（含原页）.*已采用美化图 2 页 · 保留原页 1 页.*可编辑原稿保留.*合成并下载放映版/)
  assert.doesNotMatch(before,/showcase\/download/)
  assert.deepEqual(localAction(d,1,'export'),{mode:'live',action:'export',expectedDecisions:[2,3,1]})
  const after=render({...d,exported:true})
  assert.match(after,/已采用美化图 2 页 · 保留原页 1 页/)
  assert.match(after,/showcase\/download\?project=p_a&amp;artifact=a_b&amp;version=a{64}&amp;mode=live" download=""/)
  assert.match(after,/下载混合放映版（含原页） PPTX/)
  assert.doesNotMatch(after,/<button|全套美化/)
  assert.match(render({...deck(accepted('candidate',1)),exported:true}),/下载全套美化放映版 PPTX/)
  assert.match(render({...deck(accepted('source',1)),exported:true}),/下载放映版（全部保留原页） PPTX/)
})

test('旧实例只有单页入口时仍先询价；整套暂不可用时不声称已开通',()=>{
  const missing=render({...deck({}),batch:undefined})
  assert.match(missing,/当前仅支持单页美化/)
  assert.match(missing,/disabled="">生成第 1 页/)
  const quoted=render({...deck({maxCostMinor:10_000_000}),batch:undefined})
  assert.match(quoted,/本页生成 1 张，预计 10 积分/)
  assert.doesNotMatch(quoted,/disabled="">生成第 1 页|美化整套 PPT/)
})

test('无法识别整页时不把提醒冒充为原稿内容',()=>{
  const d=deck(page([{kind:'text',status:'uncertain',expected:''},protectedText]))
  const html=render(d)
  assert.match(html,/请对照原页核实文字和版式/)
  assert.doesNotMatch(html,/原稿：请对照原页|原稿：请查看原页/)
  assert.equal(reviewQueue(d).groups.uncertain.length,1)
  assert.equal(localAction(d,1,'export'),null)
})

test('错字高亮不改原句；多字或漏字只在实际存在的一侧标出',()=>{
  const extra={...uncertain,status:'changed' as const,observed:'雨天改变室内标本观察'}
  const missing={...matched,status:'changed' as const,observed:'10名学生'}
  const html=render(deck(page([extra,missing])))
  assert.match(html,/原稿：雨天改室内标本观察.*美化后：雨天改<mark[^>]*>变<\/mark>室内标本观察/)
  assert.match(html,/原稿：10<mark[^>]*>0<\/mark>名学生.*美化后：10名学生/)
})
