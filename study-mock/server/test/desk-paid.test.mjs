import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as wait} from 'node:timers/promises';
import {setup,png} from './desk-paid-fixture.mjs';

test('报价仅本人，异租户与错误工作凭据拒绝，模型变价、余额不足和改稿不得发出',async t=>{
  const x=await setup(t);
  for(const headers of [x.A,x.B,x.C])assert.equal((await x.app.inject({url:'/api/studio/desk-worker/claim',method:'POST',headers})).statusCode,404);
  const q=await x.quote('base');
  assert.equal(q.cap,10);
  await x.work('paidConfirm',{...x.approve(q),cap:0},409);
  await x.work('paidConfirm',{...x.approve(q),consent:false},409);
  x.price=11;await x.work('paidConfirm',x.approve(q),409);
  x.price=10;await x.work('paidConfirm',x.approve(q),409);x.balance=9;await x.work('paidQuote',{item:x.item,version:1,mode:'base',topic:'城市'},409);
  x.balance=60;const q2=await x.quote('base');
  await x.work('saveDraft',{itemId:x.item,version:1,design:{title:'新版本',background:null}});
  await x.work('paidConfirm',x.approve(q2),409);await x.step();assert.equal(x.records.length,0);
});

test('十次确认并发与双工作进程只送一次，回执延后仍不重发，旧图不覆盖新稿',async t=>{
  const x=await setup(t);x.hold=true;
  const q=await x.quote('base');
  await Promise.all(Array.from({length:10},()=>x.work('paidConfirm',x.approve(q))));
  await Promise.all([x.step(),x.step()]);
  assert.equal(x.records.length,1);
  assert.equal((await x.top()).status,'checking');
  await x.work('saveDraft',{itemId:x.item,version:1,design:{title:'新稿件',background:null}});
  await x.step();assert.equal(x.records.length,1);
  x.hold=false;await wait(3200);
  const r=await x.top();assert.equal(r.status,'ready');assert.equal(r.actual,10);assert(r.stale);
  const url=x.url+'/results/'+r.result;
  const file=await x.signed(url);assert.equal(file.statusCode,200);assert.equal(file.headers['content-type'],'image/png');
  assert.equal((await x.app.inject({url,headers:x.B})).statusCode,404);
  assert.equal((await x.app.inject({url,headers:x.A})).statusCode,404);
});

async function attachReference(x){
  const form=new FormData();
  form.set('projectId',x.projectId);form.set('file',new Blob([Buffer.from(png,'base64')],{type:'image/png'}),'ref.png');
  const req=new Request('http://localhost',{method:'POST',body:form});
  const res=await x.app.inject({url:'/api/assets/upload',method:'POST',headers:{...x.A,'content-type':req.headers.get('content-type')},payload:Buffer.from(await req.arrayBuffer())});
  assert.equal(res.statusCode,201,res.body.slice(0,180));
  const {id,version,ownerId}=(await x.read()).assets[0];
  await x.work('saveDraft',{itemId:x.item,version:1,design:{title:'海河',background:{id,version,ownerId}}});
}

test('文案走用量账单，底图与改图走单张账单，跨请求累计上限有效',async t=>{
  const x=await setup(t);
  for(const mode of ['text','base','edit']){
    if(mode==='edit') await attachReference(x);
    const q=await x.quote(mode,mode==='edit'?2:1);
    await x.work('paidConfirm',x.approve(q));await x.step();await wait(3200);
    const r=await x.top();assert.equal(r.status,'ready');assert.equal(r.actual,mode==='text'?0.0144:10);
    if(mode==='text')assert.equal((await x.signed(x.url+'/results/'+r.result)).body,'城市里的课堂');
  }
  assert.deepEqual(x.records.map(r=>r.url),['/v1/chat/completions','/v1/images/generations','/v1/images/edits']);
  assert(x.records.at(-1).multipart);
  await x.work('paidQuote',{mode:'base',topic:'城市',item:x.item,version:2},409);
  assert.equal((await x.read()).state.testLedger,undefined);
});

test('取消未派单任务，模拟上游断线后仍可查待核实且禁止自动重试',async t=>{
  const x=await setup(t);const q=await x.quote('text');
  await x.work('paidConfirm',x.approve(q));await x.work('paidCancel',{id:q.id});await x.step();assert.equal(x.records.length,0);
  const q2=await x.quote('base');x.fail=true;
  await x.work('paidConfirm',x.approve(q2));await x.step();await x.step();
  assert.equal((await x.top()).status,'unknown');assert.equal(x.records.length,1);
  await x.work('paidQuote',{mode:'text',topic:'海河',item:x.item,version:1},409);
});

test('账单金额超上限时不标成功，也不释放该笔额度',async t=>{
  const x=await setup(t);x.amount=11;
  await x.work('paidConfirm',x.approve(await x.quote('base')));await x.step();await wait(3200);
  const q=await x.top();assert.equal(q.status,'unknown');assert(!q.result);
  assert.equal((await x.read()).paid.remaining,10);
});

test('手选模型不适用于当前用途时拒绝报价，不自动替换模型',async t=>{
  const x=await setup(t);
  const request={item:x.item,version:1,mode:'base',topic:'天津城市风景'};
  await x.work('paidQuote',{...request,model:'MiniMax-M3.1-Flash'},409);
  assert.equal(await x.top(),undefined);
  const model='gpt-image-2.6-flare';
  const quote=await x.work('paidQuote',{...request,model});
  assert.equal(quote.paid.history[0].model,model);
  await x.step();
  assert.equal(x.records.length,0);
});

test('未查到单价不能报价，改要求不能沿用上次确认',async t=>{
  const x=await setup(t);
  const request={item:x.item,version:1,mode:'base',topic:'海河日出'};
  x.price=null;
  await x.work('paidQuote',request,409);
  assert.equal(await x.top(),undefined);
  x.price=10;
  const q=await x.quote('base');
  await x.work('paidConfirm',{...x.approve(q),topic:request.topic},409);
  await x.work('paidCancel',{id:q.id});
  await x.work('paidQuote',request);
  await x.work('paidConfirm',x.approve(q),409);
  await x.step();
  assert.equal((await x.top()).status,'quoted');
  assert.equal(x.records.length,0);
  assert.equal(x.checks??0,0);
});

test('内部成本或学生资料不进入文案、底图和改图报价及派单',async t=>{
  const x=await setup(t);
  await attachReference(x);
  for (const mode of ['text','base','edit']) {
    for (const topic of ['内部成本：500元','人均成本为５００元','学生姓名为合成甲']) {
      await x.work('paidQuote',{item:x.item,version:2,mode,topic},400);
    }
  }
  await x.step();
  assert.equal(await x.top(),undefined);
  assert.deepEqual(x.records,[]);
  assert.equal(x.checks??0,0);
});
