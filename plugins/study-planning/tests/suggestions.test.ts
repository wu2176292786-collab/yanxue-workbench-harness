import { test } from 'node:test'
import assert from 'node:assert/strict'
import { apply } from '../src/host/index.ts'
import { pendingFields, moduleIssues, decisionRequest, type Suggestion } from '../src/client/suggestions.ts'
import { planningApi } from '../src/client/api.ts'

const evidence = { sourceRef: '报价单第2页', excerpt: '120名学生，每人12.30元' }
const row: Suggestion = { ...evidence, kind:'requirement', suggestionId:'sg_abc', field:'students', label:'学生人数', before:'80', after:'120', stale:false }

test('助手只提交建议，元准确转分，无数量时不猜，不能附带采用操作', async () => {
  const tools = new Map<string, any>()
  const calls: any[] = []
  apply({ tools: { register: (tool:any) => tools.set(tool.name,tool) }, skills:{register:()=>()=>{}}, on(){}, effect:(fn:()=>void)=>fn() } as any,
    { studyApiBase:'http://backend.test', fetchImpl:async (url,init) => {
      assert.equal(new URL(String(url)).pathname, '/api/projects/p_abc/planning/suggestions')
      assert.equal(init?.method,'POST')
      assert.equal(new Headers(init?.headers).get('x-yx-actor'),'agent')
      calls.push(JSON.parse(String(init?.body)))
      return Response.json({ revision:11 })
    } })
  assert.ok(![...tools.keys()].some(k=>k.includes('decision')))
  const suggest = (suggestions:any[])=>tools.get('study_planning_suggest').execute({projectId:'p_abc', expectedRevision:10,suggestions,decision:'accept'}, {})
  const req = {...evidence, kind:'requirement',field:'students', value:'120'}
  const quote = {...evidence,kind:'quote',itemId:'b_1',unit:'人'}
  await assert.rejects(async()=>suggest([{...quote,unitPrice:'12.30',actor:'user',decision:'accept'}]),/not a declared property/)
  const args = [req,{...quote,unitPrice:'12.30'}]
  assert.match((await suggest(args)).text,/尚未改动/)
  await suggest(args)
  assert.deepEqual(calls[0],{expectedRevision:10,idempotencyKey:calls[1].idempotencyKey,suggestions:[{...req,value:120},{...quote,unitPriceMinor:1230}]})
  for (const bad of [{...req,excerpt:''},{...req,value:''},{...req,value:'约120'},{...quote,unitPrice:'1.234'},quote]) {
    await assert.rejects(async()=>suggest([bad]), /invalid_suggestion/)
  }
  assert.equal(calls.length,2)
})

test('批量确认排除未处理建议；旧建议只能忽略；逐条提交用户看见的版本', async t => {
  const field = { value:80,status:'pending',source:'agent',sourceRef:null,updatedAt:1 } as const
  const spec = {type:'int',label:'人数'} as const
  assert.deepEqual(pendingFields({fields:{students:spec, teachers:spec},requirements:{students:field, teachers:field},suggestions:[row]}),['teachers'])
  assert.throws(()=>decisionRequest({...row,stale:true},'accept',10),/重新提取/)
  assert.throws(()=>decisionRequest({...row,suggestionId:'..'},'dismiss',10))
  const bodies: unknown[] = []
  const mock = t.mock.method(globalThis,'fetch', async (url:string,init:RequestInit)=>{
    assert.equal(url,'/study/api/projects/p_abc/planning/suggestions/sg_abc/decision')
    assert.equal(init.method,'POST')
    assert.equal(init.credentials,'same-origin')
    bodies.push(JSON.parse(String(init.body)))
    return Response.json({revision:11})
  })
  for (const intent of ['accept','dismiss'] as const) {
    const request=decisionRequest({...row,stale:intent==='dismiss'},intent,10)
    await planningApi.post('p_abc',request.path,request.body)
  }
  assert.equal(mock.mock.callCount(),2)
  assert.deepEqual(bodies,[{decision:'accept',expectedRevision:10},{decision:'dismiss',expectedRevision:10}])
})

test('审查意见按完整标题定位，避免把相似标题串在一起',()=>{
  const issues=['课程：下午','课程设计','课程'].map(location=>({location,problem:'目标未写明',dimension:'教育性',level:'warning' as const,fix:null}))
  assert.deepEqual(moduleIssues({inputRevision:10,at:1,by:'agent',summary:'',issues,stale:true},'课程'),[issues[0],issues[2]])
})

test('教师费用和更换供应商出现在报价区，变更请求不能直接采用',async()=>{
  const { visibleSuggestions } = await import('../src/client/suggestions.ts')
  const change: Suggestion = {...row,kind:'supplierChange',reviewOnly:true}
  const meal: Suggestion = {...row,kind:'teacherPolicy',reviewOnly:true}
  const ticket: Suggestion = {...row,kind:'teacherPolicy',reviewOnly:false}
  assert.deepEqual(visibleSuggestions([row,change,meal,ticket],'quote'),[change,meal,ticket])
  for (const candidate of [change,meal]) {
    assert.throws(()=>decisionRequest(candidate,'accept',1),/原记录/)
    assert.equal(decisionRequest(candidate,'dismiss',1).body.decision,'dismiss')
  }
  assert.equal(decisionRequest(ticket,'accept',1).body.decision,'accept')
})

test('宿主保留教师餐费明确收费、唯一企业服务和改价意向，不猜免单', async () => {
  const tools = new Map<string, any>()
  const calls: any[] = []
  apply({ tools: { register: (tool:any) => tools.set(tool.name,tool) }, skills:{register:()=>()=>{}}, on(){}, effect:(fn:()=>void)=>fn() } as any,
    { studyApiBase:'http://backend.test', fetchImpl:async (_url,init) => {
      calls.push(JSON.parse(String(init?.body)))
      return Response.json({ revision:11 })
    } })
  const submit=(suggestions:any[])=>tools.get('study_planning_suggest').execute({projectId:'p_abc',expectedRevision:10,suggestions},{})
  const meal={...evidence,kind:'teacherPolicy',fee:'meal',payer:'supplier',waived:false,itemId:'bi_1',unit:'人'}
  const change={...evidence,kind:'supplierChange',serviceId:'sv_3',quoteId:'qt_4',itemId:'bi_2',unit:'人'}
  const changePrice={...evidence,kind:'quote',itemId:'bi_3',unit:'人',unitPrice:'12.30',requestOnly:true,validUntil:'2099-01-03'}
  await assert.rejects(async()=>submit([{...meal,waived:undefined}]))
  await assert.rejects(async()=>submit([{...change,serviceId:undefined}]))
  await submit([meal,change,changePrice])
  assert.equal(calls.length,1)
  assert.deepEqual(calls[0].suggestions.slice(0,2),[meal,change])
  assert.equal(calls[0].suggestions[2].requestOnly,true)
  assert.equal(calls[0].suggestions[2].unitPriceMinor,1230)
  assert.equal(calls[0].suggestions[2].validUntil,'2099-01-03')
})

test('EXP12 章节建议只发送正文和来源，不能混在费用列表',async()=>{
  const {visibleSuggestions}=await import('../src/client/suggestions.ts')
  const proposal={...row,kind:'proposal',key:'m05'} as const
  assert.deepEqual(visibleSuggestions([proposal],'quote'),[])
  const tools=new Map<string,any>()
  let received:any
  apply({tools:{register:(t:any)=>tools.set(t.name,t)},skills:{register:()=>()=>{}},on(){},effect:(f:()=>void)=>f()} as any,
    {studyApiBase:'http://backend.test',fetchImpl:async(_,init)=>{
      received=JSON.parse(String(init?.body));return Response.json({revision:2})
    }})
  const draft={kind:'proposal',key:'m05',content:'古桥观察',...evidence}
  await tools.get('study_planning_suggest').execute({projectId:'p_abc',expectedRevision:1,suggestions:[draft]}, {})
  assert.deepEqual(received.suggestions,[draft])
})
