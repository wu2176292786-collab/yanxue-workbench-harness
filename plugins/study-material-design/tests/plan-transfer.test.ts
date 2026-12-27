import {test} from 'node:test'
import assert from 'node:assert/strict'
import {team} from '../src/team.ts'
import {promptFor,suggestions} from '../src/team-suggestions.ts'
import {alternatives,routes,formFor,payload,writePlan} from '../src/client/plan-transfer.ts'

function setup(){
  return {plan:{projectId:'p_demo',revision:2,requirements:{theme:{value:'古桥'},teachers:{value:4}},proposal:[],itinerary:[],resources:[],budgetItems:[],review:null},book:{chapters:{}}} as any
}
const source=(index:number)=>({role:team[routes[index].job].role,state:'done',result:{reply:'实地考察'}} as any)
test('六卷覆盖七岗，仅投影目标字段，旧对话也可入稿',()=>{
  const d=setup()
  assert.equal(new Set(routes.map(r=>r.job)).size,7)
  assert.equal(new Set(routes.map(r=>r.stage)).size,6)
  for (const [i] of routes.entries()){
    const f=formFor(d,i,source(i))
    for(const field of f.fields)if(['startAt','endAt','quantity'].includes(field.key))field.value=({startAt:'09:00',endAt:'11:00',quantity:'1'} as any)[field.key]
    assert.equal(Object.keys(payload(d,f))[0],['requirements','itinerary','resources','budget','resources','proposal','proposal','proposal','chapters','chapters','summary'][i])
  }
  assert.deepEqual(payload(d,formFor(d,0,source(0))),{requirements:{notes:{value:'实地考察'}}})
  assert.throws(()=>formFor(d,0,source(1)),/对应专家/)
})
test('无权附带价格、审批、行号、其它岗字段、隐私信息及无效时间',()=>{
  assert.match(promptFor(4),/"draft":\{"tasks":"","intro":""\}/)
  assert.deepEqual(suggestions(1,{activity:' 纸桥 ',title:'电话13812345678',startAt:'25:60',approve:true,role:'other',itemId:'it_1',note:'不准入'}),{activity:'纸桥'})
  assert.deepEqual(suggestions(3,{unitPrice:30,unit:'份',name:'印刷',status:'confirmed'}),{unit:'份',name:'印刷'})
})
test('企业库、已核实资源、已报价费用均不能被协同覆盖',()=>{
  const d=setup()
  d.plan.resources=[{resourceId:'a',hubRef:{},name:'库'},{resourceId:'b',availability:'confirmed'}]
  d.plan.budgetItems=[{itemId:'c',priceSource:'estimate',unitPriceMinor:1},{itemId:'d',priceSource:'quote',unitPriceMinor:null}]
  assert.deepEqual(alternatives(d.plan,2),[])
  assert.deepEqual(alternatives(d.plan,3),[])
  assert.throws(()=>formFor(d,3,source(3),'c'))
})
test('时段、缺价、超长正文和待复核问题',()=>{
  const d=setup()
  assert.throws(()=>payload(d,formFor(d,1,source(1))),/时间/)
  const f=formFor(d,3,source(3))
  assert.throws(()=>payload(d,f),/数量/)
  f.fields.find(x=>x.key==='quantity')!.value='52'
  assert.equal(payload(d,f).budget!.upsert[0].unitPrice,null)
  const book=formFor(d,8,source(8))
  book.fields[0].value='文'.repeat(4001)
  assert.throws(()=>payload(d,book),/精简/)
  d.plan.review={issues:[{problem:'原问题'}],summary:'待核'}
  const review=formFor(d,10,source(10))
  review.fields[1].value='新问题'
  assert.equal(payload(d,review).issues!.length,2)
})
test('预览零请求，手册走浏览器原生 PATCH，冲突拒绝且不重试',async t=>{
  const d=setup()
  let n=0
  t.mock.method(global,'fetch',async(url:string,opts:any)=>{
    n++
    assert.equal(url,'/study/api/projects/p_demo/planning/handbooks/student')
    assert.equal(opts.method,'PATCH')
    assert.deepEqual(JSON.parse(opts.body),{expectedRevision:2,idempotencyKey:'team-test',chapters:{tasks:'改过的观察笺'}})
    return Response.json({message:'版本变化'},{status:409})
  })
  const f=formFor(d,8,source(8))
  f.fields[0].value='改过的观察笺'
  payload(d,f)
  assert.equal(n,0)
  await assert.rejects(writePlan(d,f,'team-test'))
  assert.equal(n,1)
})
