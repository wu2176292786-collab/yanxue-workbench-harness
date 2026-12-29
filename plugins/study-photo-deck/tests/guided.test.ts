import { test } from 'node:test'
import assert from 'node:assert/strict'
import { designRequest, foldEntry, patchPhoto, photoPlan, requestedCount, validCount } from '../src/entry.ts'
import { apply, joinUrl } from '../src/host/index.ts'
import { bindPhoto, checkCount } from '../../../backend/photo-deck/deck-plan.ts'
import { generateContent, contentToSpecs } from '../../../backend/photo-deck/content-gen.ts'

test('chat opens design for a real request, not diagnosis, negation, or export', () => {
  for (const s of ['帮我给「【验收测试】湿地生态一日研学」设计一份家长会上用的 PPT，图文并茂。', '帮我做个PPT', '请把方案做成幻灯片', '我想要一份１２页演示文稿', '帮我设计一个20页的ppt']) assert.equal(designRequest(s),true,s)
  for (const s of ['不要做PPT','这个PPT怎么导出？','生成PPT失败了','导出 PPTX','只做一份PPT大纲','修改PPT封面','帮我生成PPT配图','设计手册','先不生成 PPT']) assert.equal(designRequest(s),false,s)
  assert.equal(requestedCount('设计１２ 页PPT'),12)
  for (const n of [undefined,5,40.1,'8',41,0]) assert.equal(validCount(n),false)
  for (const n of [6,12,20,30,40]) assert.equal(validCount(n),true)
  assert.ok(checkCount(5))
})

test('only committed user messages can request the workbench', () => {
  const initial = {sessionId:'s1',seq:-1,time:0,prompt:''}
  const event = {type:'user/message',seq:1,time:200,data:{source:{kind:'user'},content:[{type:'text',text:'做一份PPT'}]}}
  const sent = foldEntry(initial,event)
  assert.equal(sent.prompt, '做一份PPT')
  assert.equal(foldEntry(initial,{ ...event, type:'tool/result' }),initial)
  assert.equal(foldEntry(initial,{ ...event, data:{ ...event.data,source:{kind:'notice'} } }),initial)
  assert.equal(foldEntry(sent,{...event,seq:2,data:{...event.data,content:[{type:'text',text:'下一个问题'}]}}).prompt,'')
})

test('deck relay paths include prefix and stay within project', () => {
  for (const path of ['api/state','api/content/generate','api/photos/generate','api/export']) {
    assert.equal(joinUrl('http://app/internal/photo-deck/', '/'+path).pathname,'/internal/photo-deck/'+path)
  }
})

test('exact length, no duplicate filler, and source-driven slides including safety', async () => {
  const prev=process.env.YX_DECK_LLM_MOCK
  process.env.YX_DECK_LLM_MOCK='1'
  try {
    const {content:c} = await generateContent('四年级茶园',6)
    const sections = ['background','grouping','preparation','emergency','staffing','communication','evaluation','cost','faq']
    for(const section of sections) Object.assign(c,{[section]:{heading:section,cards:c.goals.cards}})
    c.venue={heading:'茶园实景',body:'观察梯田'}
    c.tasks.push({heading:'测量',body:'记录'},{heading:'速写',body:'绘画'})
    c.details=Array.from({length:20},(_,i)=>({heading:'要点'+i,body:'分组观察'+i}))
    for (let n=5;n<=40;n++){
      const pages:any[]=contentToSpecs(c,n)
      assert.equal(pages.length,n)
      assert.equal(pages[0].kind,'cover')
      assert.equal(pages.at(-1).kind,'closing')
      assert.ok(pages.some(p=>p.kind==='rules') && pages.some(p=>p.kind==='timeline'))
      assert.equal(new Set(pages.map(p=>p.heading || p.title)).size,n)
    }
    c.details=[]
    assert.throws(()=>contentToSpecs(c,30),/补齐/)
    assert.throws(()=>contentToSpecs(c,0),/页数/)
  } finally { if (prev===undefined) delete process.env.YX_DECK_LLM_MOCK; else process.env.YX_DECK_LLM_MOCK=prev }
})

test('collage uses its image list even when starting empty; skip populated or unfinished pages', () => {
  const page:any={kind:'collage',heading:'栈道',photoScene:'湿地栈道观鸟'}
  assert.deepEqual(patchPhoto(page,'img1'),{photosList:['img1','','']})
  bindPhoto(page,'img1')
  assert.deepEqual(page.photos,['img1','',''])
  const plan=photoPlan([{kind:'cover',title:'湿地'},page,{kind:'split',heading:'目标（待生成）'},{kind:'split',heading:'课程',photoScene:'老师举例'}])
  assert.deepEqual(plan.filter(j=>j.available && j.recommended).map(j=>j.index),[0,3])
})

test('one confirmed entry sends exact page count and project to the relay, never generates a photo', async () => {
  let route:any
  const log:any[]=[]
  const hooks:any={}
  await apply({on:(k:string,cb:any)=>hooks[k]=cb,sessionProjections:{register(){}},tools:{register(){}},effect:(fn:any)=>fn(),skills:{register(){}},webServer:{register:(r:any)=>route=r}} as any,
    {deckApiBase:'http://relay/internal/photo-deck',fetchImpl:async (url:any,options:any)=>{
      log.push([url.pathname,url.search,options.body])
      if (url.pathname.endsWith('/planning')) return Response.json({name:'湿地',requirements:{theme:{value:'观鸟'}}})
      if (url.pathname.endsWith('/student')) return Response.json({})
      return Response.json({pageCount:12,revision:'b',title:'湿地'})
    }})
  const post=async(pages:number)=>{
    let status=0
    await route.handler({method:'POST',url:'/study-photo-deck/enter',async *[Symbol.asyncIterator](){yield Buffer.from(JSON.stringify({projectId:'p_123',pages,revision:'a',focus:'家长会'}))}},
      {writeHead:(x:number)=>status=x,end(){}})
    return status
  }
  assert.equal(await post(12.5),400)
  assert.equal(log.length,0)
  assert.equal(await post(12),200)
  assert.equal(log.length,3)
  assert.equal(log[2][0],'/internal/photo-deck/api/content/generate')
  assert.equal(log[2][1],'?project=p_123')
  assert.equal(JSON.parse(log[2][2]).pageCount,12)
  assert.equal(JSON.parse(log[2][2]).expectedRevision,'a')
  const agent={}
  const messages=[{source:{kind:'user'},content:[{type:'text',text:'帮我设计 PPT'}]}]
  const res=await hooks['agent/pre-step']({agent,messages},async()=>({kind:'enter',messages}))
  assert.equal(res.messages.length,2)
  assert.equal((await hooks['tools/pre-execute']({agent,name:'study_deck_photo'},async()=>({kind:'allow'}))).kind,'deny')
})

test('identical project themes on unrelated tasks are disambiguated using their own activity text', async () => {
  const { taskHeadings } = await import('../../../backend/photo-deck/deck-plan.ts')
  const headings = taskHeadings([
    {heading:'从一滴水认识湿地',body:'每个人完成观察记录，写清看到的现象。'},
    {heading:'从一滴水认识湿地',body:'学生带着个人记录参加小组讨论，对每条现象进行判断。'},
    {heading:'比较不同植物的叶子',body:'记录不同的叶脉。'},
  ])
  assert.deepEqual(headings, ['观察记录','小组讨论','比较不同植物的叶子'])
})
