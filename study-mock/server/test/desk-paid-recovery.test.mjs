import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {setTimeout as wait} from 'node:timers/promises';
import {setup,png} from './desk-paid-fixture.mjs';

async function trial(t) {
  const interval=globalThis.setInterval;
  t.mock.method(globalThis,'setInterval',(cb,ms,...args)=>interval(cb,ms===3000?40:ms,...args));
  const x=await setup(t);
  const db=new DatabaseSync(process.env.YX_DESK_DB);
  t.after(()=>db.close());
  const send=async mode=>{
    const q=await x.quote(mode);
    await x.work('paidConfirm',x.approve(q));
    await x.step();
    return q;
  };
  const expire=q=>db.prepare("UPDATE desk_paid SET task=json_set(task,'$.sent',?) WHERE id=?").run(Date.now()-601000,q.id);
  const row=q=>JSON.parse(db.prepare('SELECT task FROM desk_paid WHERE id=?').get(q.id).task);
  async function until(q,status){
    for(let i=0;i<30;i++){if(row(q).status===status)return row(q);await wait(20)}
    assert.equal(row(q).status,status);
  }
  return Object.assign(x,{send,expire,row,until});
}

test('文案账单缺少用量或错价不能通过',async t=>{
  const x=await trial(t);x.amount=0.99;
  const q=await x.send('text');
  await x.until(q,'unknown');
  assert.equal(x.records.length,1);
});
test('迟到的正确账单自动恢复，只生成一次，允许下一笔',async t=>{
  const x=await trial(t);x.hold=true;
  const q=await x.send('text');x.expire(q);
  await x.until(q,'unknown');x.hold=false;
  await x.until(q,'ready');
  assert.equal(x.records.length,1);await x.quote('base');
});
test('异常账单保留回执和金额，不展示成功',async t=>{
  const x=await trial(t);x.amount=11;
  const q=await x.send('base');await x.until(q,'unknown');
  assert.equal(x.row(q).receipt,'fixture-'+q.id);
  assert.equal(x.row(q).actual,11);
});
test('停用后重启仍完成在途核账，拒绝新任务',async t=>{
  const x=await trial(t);x.hold=true;
  const q=await x.send('text');await x.app.close();
  process.env.YX_DESK_PAID='off';
  const next=x.open();x.hold=false;
  await next.ready();
  await x.until(q,'ready');
  const state=(await x.signed(x.url,undefined,next)).json();
  assert.equal(state.paid.history[0].status,'ready');
  const r=await x.signed(x.url,{command:'paidQuote',revision:state.revision,payload:{topic:'春天',mode:'text',item:x.item,version:1}},next);
  assert.equal(r.statusCode,409);
});
test('1×1 回图不能冒充 1024×1536 合格交付',async t=>{
  const x=await trial(t);x.image=png;
  const q=await x.send('base');assert.equal(q.size,'1024x1536');
  await x.until(q,'invalid');
  assert.equal(x.row(q).actual,10);
  assert.equal((await x.top()).result,undefined);
});
test('分隔的电话号码不进提示词',async t=>{
  const x=await trial(t);
  await x.work('paidQuote',{item:x.item,version:1,topic:'联系 138 0000 0000',mode:'text'},400);
});
test('另一页面请求报价不能悄悄取消原报价',async t=>{
  const x=await trial(t);const q=await x.quote('text');
  await x.work('paidQuote',{item:x.item,version:1,topic:'春风',mode:'base'},409);
  assert.equal(x.row(q).status,'quoted');
});
test('真实用量缺失不能按正确金额猜测通过',async t=>{
  const x=await trial(t);x.usage={};
  const q=await x.send('text');await x.until(q,'unknown');
});
test('网关明确预算拒绝可重新询价，禁止自动重发',async t=>{
  const x=await trial(t);x.reject=true;
  const q=await x.send('text');await x.until(q,'rejected');await x.step();
  await x.quote('base');assert.equal(x.records.length,1);
});
test('超时后首次回传仍登记，重复回传不覆盖',async t=>{
  const x=await trial(t),q=await x.quote('text');
  await x.work('paidConfirm',x.approve(q));
  const post=(path,payload)=>x.app.inject({method:'POST',url:'/api/studio/desk-worker/'+path,headers:{...x.A,'x-desk-worker':x.env.token},payload});
  assert.equal((await post('claim',{})).json().id,q.id);x.expire(q);
  await x.until(q,'unknown');
  const report={id:q.id,data:'迟到结果',ref:'delayed-test'};
  assert.equal((await post('result',report)).json().accepted,true);
  assert.equal((await post('result',{...report,data:'覆盖'})).json().accepted,false);
  await x.until(q,'ready');
  assert.equal((await x.signed(x.url+'/results/'+x.row(q).result)).body,'迟到结果');
});
test('改图或生成前明确确认素材授权和隐私',async t=>{
  const x=await trial(t),q=await x.quote('base');
  await x.work('paidConfirm',{...x.approve(q),privacyChecked:false},409);
  await x.step();assert.equal(x.records.length,0);
});
test('主视觉在批准后变化，旧批准不能派单',async t=>{
  const x=await trial(t);const q=await x.quote('base');
  await x.work('paidConfirm',x.approve(q));
  await x.work('confirmVisual',{template:'orbit',briefVersion:(await x.read()).brief.version,previousVersion:0,reference:null,logo:null});
  await x.step();assert.equal(x.records.length,0);assert.equal(x.row(q).status,'cancelled');
});
test('停用后仍能接收已经派单的结果，取消排队不派新单',async t=>{
  const x=await trial(t),q=await x.quote('text');
  await x.work('paidConfirm',x.approve(q));
  const headers={...x.A,'x-desk-worker':x.env.token};
  const post=(app,path,payload)=>app.inject({method:'POST',url:'/api/studio/desk-worker/'+path,headers,payload});
  assert.equal((await post(x.app,'claim',{})).json().id,q.id);
  await x.app.close();process.env.YX_DESK_PAID='off';const next=x.open();
  assert.deepEqual((await post(next,'claim',{})).json(),{});
  assert.equal((await post(next,'result',{id:q.id,data:'收到',ref:'valid-after-stop'})).json().accepted,true);
  await x.until(q,'ready');
});
test('排队期间停用，重新开启也不能消费旧批准',async t=>{
  const x=await trial(t),q=await x.quote('base');
  await x.work('paidConfirm',x.approve(q));await x.app.close();
  process.env.YX_DESK_PAID='off';const next=x.open();await next.ready();
  assert.equal(x.row(q).status,'cancelled');await next.close();
  process.env.YX_DESK_PAID='on';const resumed=x.open();await resumed.ready();
  assert.equal(x.row(q).status,'cancelled');assert.equal(x.records.length,0);
});
