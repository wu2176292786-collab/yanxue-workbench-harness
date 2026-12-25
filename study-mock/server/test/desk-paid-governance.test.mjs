import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {randomBytes} from 'node:crypto';
import {setTimeout as wait} from 'node:timers/promises';
import {setup} from './desk-paid-fixture.mjs';

async function trial(t){
  const timer=setInterval;
  t.mock.method(globalThis,'setInterval',(fn,ms,...args)=>timer(fn,ms===3000?60:ms,...args));
  const secret=process.env.YX_DESK_REVIEW_TOKEN=randomBytes(32).toString('hex');
  const x=await setup(t);
  const db=new DatabaseSync(process.env.YX_DESK_DB);t.after(()=>db.close());
  const get=id=>JSON.parse(db.prepare('SELECT task FROM desk_paid WHERE id=?').get(id).task);
  const review=(id,action='inspect',args={},auth=x.A,key=secret)=>x.app.inject({
    method:'POST',url:'/api/studio/desk-worker/review',headers:{...auth,'x-desk-review':key},
    payload:{id,action,actor:'test-admin',...args}});
  const approve=async(mode='base')=>{
    const q=await x.quote(mode);await x.work('paidConfirm',x.approve(q));return q.id;
  };
  async function disputed(){
    x.amount=11;const id=await approve();await x.step();
    for(let i=0;i<60&&get(id).status!=='unknown';i++)await wait(30);
    assert.equal(get(id).status,'unknown');return id;
  }
  return {x,get,approve,review,disputed,db};
}

test('图片须有一行原生批准，两个领取者只消费一次，批准快照不返回浏览器',async t=>{
  const {x,get,approve}=await trial(t),id=await approve();
  assert.equal(get(id).batch.run.id,id);
  assert.equal(get(id).batch.run.claimedAt,null);
  assert.equal((await x.top()).batch,undefined);
  await Promise.all([x.step(),x.step()]);
  assert.equal(get(id).batch.run.claimedAt,get(id).sent);assert.equal(x.records.length,1);
});
test('缺少原生批准或指纹被替换的排队单不能派发',async t=>{
  const {x,db,approve}=await trial(t),id=await approve();
  db.prepare("UPDATE desk_paid SET task=json_remove(task,'$.batch') WHERE id=?").run(id);
  await x.step();assert.equal(x.records.length,0);
});
test('独立核账权限、账单复查、过期确认、人工结案与防重复',async t=>{
  const {x,get,review,disputed,db}=await trial(t),id=await disputed();
  for(const [auth,key] of [[x.B,undefined],[x.C,undefined],[x.A,x.env.token]]){
    assert.equal((await review(id,'inspect',{},auth,key)).statusCode,404);
  }
  const check=(await review(id)).json();assert.ok(check.stamp);assert.equal(check.charge,11);
  const args={stamp:check.stamp,ticket:'FIN-128',reason:'已与财务核对超额账单，已登记差异'};
  assert.equal((await review(id,'close',{...args,ticket:''})).statusCode,409);
  x.amount=12;assert.equal((await review(id,'close',args)).statusCode,409);
  x.amount=11;assert.equal((await review(id,'close',args)).statusCode,200);
  assert.equal((await review(id,'close',args)).statusCode,409);
  assert.equal(get(id).status,'closed');assert.equal(get(id).actual,11);
  assert.equal(get(id).result,undefined);assert.equal((await x.read()).paid.remaining,10);
  assert.equal(db.prepare('select count(*) n from desk_reviews where task=?').get(id).n,1);
  assert.equal((await x.read()).paid.history[0].evidence,undefined);
  await x.quote('text');assert.equal(x.records.length,1);
});
test('账单消失时禁止结案，管理员复核恢复正确回执，不重新生成',async t=>{
  const {x,get,review,disputed}=await trial(t),id=await disputed();
  x.hold=true;
  const check=(await review(id)).json();
  assert.equal(check.canClose,false);
  assert.equal((await review(id,'close',{stamp:check.stamp,ticket:'FIN-128',reason:'没有账单不应结案'})).statusCode,409);
  x.hold=false;x.amount=10;
  const current=(await review(id)).json();
  assert.equal((await review(id,'recheck',{stamp:current.stamp,ticket:'FIN-129',reason:'原流水已查到，按原记录核对'})).statusCode,200);
  assert.equal(get(id).status,'ready');assert.equal(x.records.length,1);
});
test('批准参数被换掉或已经被消费均拒绝派发',async t=>{
  const {x,db,approve}=await trial(t);
  for(const [path,value] of [['generationKey','changed'],['claimedAt',Date.now()],['inputs.model','other']]){
    const id=await approve();
    db.prepare("UPDATE desk_paid SET task=json_set(task,?,?) WHERE id=?").run('$.batch.run.'+path,value,id);
    await x.step();
    assert.equal((await x.top()).status,'cancelled');assert.equal(x.records.length,0);
  }
});
test('缺少结果时只能对确实存在的实扣结案，不得补造结果',async t=>{
  const {x,get,review,approve}=await trial(t);
  const id=await approve();x.fail=true;await x.step();
  const evidence=(await review(id)).json();
  assert.equal(evidence.output,false);assert.equal(evidence.canRecheck,false);assert.equal(evidence.canClose,true);
  const args={ticket:'FIN-201',reason:'已核实原账单但未取得图片',stamp:evidence.stamp};
  assert.equal((await review(id,'recheck',args)).statusCode,409);
  assert.equal((await review(id,'close',args)).statusCode,200);
  assert.equal(get(id).status,'closed');assert.equal(get(id).result,undefined);
  assert.equal(x.records.length,1);
});

test('清单来源的图片报价在响应和刷新后均可确认，派单不改原清单',async t=>{
  const {x}=await trial(t);
  const row={id:'row-test',materialId:'poster',quantity:8,specs:{},status:'pending',taskId:null,assetId:null,createdAt:1,updatedAt:1};
  await x.store.addMaterials(x.projectId,[row]);
  const before=await x.store.listMaterials(x.projectId);
  const item=(await x.work('createItem',{materialId:'poster',rowId:row.id})).state.items.find(i=>i.rowId===row.id).id;
  await x.work('saveDraft',{itemId:item,version:0,design:{title:'天津',background:null}});
  const q=(await x.work('paidQuote',{item,version:1,mode:'base',topic:'海河'})).paid.history[0];
  assert.equal(q.expired,false);assert.equal((await x.top()).expired,false);
  await x.work('paidConfirm',{...x.approve(q),item});
  await x.step();assert.equal(x.records.length,1);
  assert.deepEqual(await x.store.listMaterials(x.projectId),before);
});

test('结案后的首份迟到结果单独留存，恢复仍须管理员重读账单',async t=>{
  const {x,review,get,approve}=await trial(t);
  x.fail=true;const id=await approve('text');await x.step();
  const args={ticket:'FIN-503',reason:'已核对文字账单，无返回结果'};
  const view=(await review(id)).json();
  assert.deepEqual([view.input,view.outputTokens,view.expectedCharge,view.uncovered,view.output],[1000,50,0.0144,0,false]);
  assert.equal((await review(id,'close',{...args,stamp:view.stamp})).statusCode,200);
  const late=()=>x.app.inject({method:'POST',url:'/api/studio/desk-worker/result',
    headers:{...x.A,'x-desk-worker':x.env.token},payload:{id,data:'迟到的文案'}});
  assert.equal((await late()).json().accepted,true);
  assert.equal((await late()).json().accepted,false);
  assert.equal(get(id).status,'closed');assert.equal(get(id).result,undefined);
  const v=(await review(id)).json();
  assert.ok(v.lateAt);assert.equal(v.canClose,false);assert.equal(v.canRecheck,true);
  const next={ticket:'FIN-504',reason:'已核实迟到的文字结果与账单相符',stamp:v.stamp};
  for(const reuse of [{ticket:'fin-503'},{reason:args.reason}]){
    assert.equal((await review(id,'recheck',{...next,...reuse})).statusCode,409);
  }
  assert.equal((await review(id,'recheck',next)).statusCode,200);
  assert.equal(get(id).status,'ready');assert.equal(x.records.length,1);
});

test('管理员查看账单满十分钟后，即使实扣未变也须重查再确认',async t=>{
  const {x,review,disputed}=await trial(t),id=await disputed();
  let now=Date.now();
  t.mock.method(Date,'now',()=>now);
  const args={ticket:'FIN-612',reason:'已核实图片对应的超额账单'};
  const {stamp}=(await review(id)).json();
  now+=600_000;
  assert.equal((await review(id,'close',{...args,stamp})).statusCode,409);
  assert.equal((await x.top()).status,'unknown');
  const fresh=(await review(id)).json();
  assert.equal((await review(id,'close',{...args,stamp:fresh.stamp})).statusCode,200);
  assert.equal((await x.top()).status,'closed');
  assert.equal(x.records.length,1);
});

test('文案实扣即使唯一，缺少实际用量也不能结案或恢复',async t=>{
  const {x,review,approve}=await trial(t);
  x.fail=true;
  x.usage={input:1000};
  const id=await approve('text');
  await x.step();
  const view=(await review(id)).json();
  assert.equal(view.charge,0.0144);
  assert.equal(view.expectedCharge,null);
  const args={stamp:view.stamp,ticket:'FIN-613',reason:'仅有实扣，缺少文案输出用量'};
  for(const action of ['recheck','close'])assert.equal((await review(id,action,args)).statusCode,409);
  assert.equal(view.canClose,false);
  assert.equal((await x.top()).status,'unknown');
  await x.work('paidQuote',{item:x.item,version:1,topic:'海河',mode:'text'},409);
  await x.step();
  assert.equal(x.records.length,1);
});
