import { test } from 'node:test';
import assert from 'node:assert/strict';
import { A, B, AGENT, fresh, createProject, seedSupplier } from './context-helpers.mjs';

async function fixture(t) {
  const {app,call} = fresh();
  t.after(()=>app.close());
  const id = await createProject(app,A);
  const url = '/api/projects/'+id+'/planning';
  let rev = 0;
  const send = async (path, body, headers = AGENT, status = 200) => {
    const result = await call(path ? 'POST' : 'PATCH',url+path,{expectedRevision:rev,...body},headers);
    assert.equal(result.statusCode,status,result.body);
    if (status === 200) rev = result.json().revision;
    return result.json();
  };
  const ticket = { name:'门票',category:'base',unit:'人',quantity:105,unitPrice:'52.30' };
  const first = await send('',{requirements:{students:100,teachers:5},budget:{upsert:[
    ticket,{...ticket,name:'午餐',category:'catering',unitPrice:'20.01',quantity:100},
    {...ticket,priceSource:'confirmed'}]}},A);
  const items = first.budgetItems;
  const suggest = (rows,status) => send('/suggestions',{suggestions:rows},AGENT,status);
  const accept = (row,status,headers=A) => send('/suggestions/'+row.suggestionId+'/decision',{decision:'accept'},headers,status);
  return { send,call,items,suggest,accept };
}
const evidence = {sourceRef:'运营确认单',excerpt:'供应商免教师门票，午餐按师生收取',unit:'人'};
const teacher = (item,fee,waived,payer='supplier')=>({...evidence,itemId:item.itemId,kind:'teacherPolicy',fee,waived,payer});
test('100 学生 + 5 教师，供应商只免教师门票；人工核对后票 100 餐 105，保留分价',async t=>{
  const {items,suggest,accept}=await fixture(t);
  const d=await suggest([teacher(items[0],'ticket',true),teacher(items[1],'meal',false)]);
  assert.deepEqual(d.budgetItems,items);
  await accept(d.suggestions[0],403,AGENT);
  const first=await accept(d.suggestions[0]);
  assert.equal(first.budgetItems[1].quantityMilli,100000);
  const second=await accept(first.suggestions[0]);
  assert.deepEqual(second.budgetItems.map(i=>[i.quantityMilli,i.unitPriceMinor]),[[100000,5230],[105000,2001],[105000,5230]]);
});
test('机构免收、已确认行仅记录，错行与缺口径拒绝，师生变化使建议过期',async t=>{
  const {items,suggest,accept,send}=await fixture(t);
  const row=teacher(items[0],'ticket',true);
  for(const invalid of [{...row,fee:'meal'},{...row,payer:undefined},{...row,waived:undefined},{...row,unit:'车'},{...row,quantity:0}])
    await suggest([invalid],400);
  const draft=await suggest([teacher(items[2],'ticket',true),teacher(items[1],'meal',true,'institution'),row]);
  for(const only of draft.suggestions.slice(0,2)) {
    assert.equal(only.reviewOnly,true);
    await accept(only,400);
  }
  const changed=await send('',{requirements:{teachers:7}},A);
  assert.equal(changed.suggestions[2].stale,true);
  await accept(changed.suggestions[2],409);
  assert.deepEqual(changed.budgetItems,items);
});
test('更换意向要求本企业唯一服务和报价，禁止自动替换同名成本',async t=>{
  const {call,items,suggest,accept}=await fixture(t);
  const replacement=async (headers)=> {
    const {serviceId,quoteId}=await seedSupplier(call,headers);
    return {...evidence,kind:'supplierChange',itemId:items[2].itemId,serviceId,quoteId,excerpt:'申请更换门票供应商'};
  };
  await suggest([await replacement(B)],404);
  const row=await replacement(A);
  await suggest([{...row,serviceId:undefined}],400);
  const d=await suggest([row]);
  assert.match(d.suggestions[0].after,/阳光农场/);
  assert.doesNotMatch(JSON.stringify(d.suggestions),/13800000000/);
  assert.equal(d.suggestions[0].itemId,items[2].itemId);
  await accept(d.suggestions[0],400);
  assert.deepEqual(d.budgetItems,items);
});
test('手工报价有效期校验和采用',async t=>{
  const {items,suggest,accept}=await fixture(t);
  const row={...evidence,kind:'quote',itemId:items[1].itemId,unitPriceMinor:2550,validUntil:'2099-12-31',excerpt:'午餐每人25.50元'};
  await suggest([{...row,validUntil:'2020-12-12'}],400);
  const d=await suggest([row]);
  assert.equal((await accept(d.suggestions[0])).budgetItems[1].validUntil,row.validUntil);
});
test('已核实成本的改价意向只能记录，不允许采用',async t=>{
  const {items,suggest,accept}=await fixture(t);
  const row={...evidence,kind:'quote',itemId:items[2].itemId,unitPriceMinor:2550,excerpt:'申请改门票参考价25.50元'};
  await suggest([row],400);
  const d=await suggest([{...row,requestOnly:true}]);
  assert.equal(d.suggestions[0].reviewOnly,true);
  await accept(d.suggestions[0],400);
  assert.deepEqual(d.budgetItems,items);
});
