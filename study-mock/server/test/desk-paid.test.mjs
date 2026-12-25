import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {randomBytes,randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {join} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {pilot} from './desk-pilot-fixture.mjs';
import {paidStep} from '../../../plugins/study-material-design/src/desk-worker.ts';

const text='MiniMax-M3.1-Flash',base='gpt-image-2.6-flare',edit='gpt-image-2.6-sunburst';
const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const secret=()=>randomBytes(32).toString('hex');
async function setup(t) {
  const records=[],billing=secret(),token=secret(),key=secret();
  const fixture={price:10,balance:60,records,hold:false,fail:false,amount:null};
  const http=createServer(async(req,res)=>{
    const chunks=[];for await(const chunk of req)chunks.push(chunk);
    const body=Buffer.concat(chunks).toString();
    function reply(data,status=200){res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(data))}
    if(req.url==='/internal/desk-paid'){
      assert.equal(req.headers.authorization,'Bearer '+billing);
      const q=JSON.parse(body);
      if(!q.id)return reply({available:fixture.balance,rates:{[text]:[12,48],[base]:[fixture.price],[edit]:[10]}});
      if(fixture.hold)return reply({});
      return reply({receipt:'fixture-'+q.id,charge:fixture.amount??(q.model===text?0.014:10)});
    }
    assert.equal(req.headers.authorization,'Bearer '+key);
    assert(!body.includes('阳光小学')&&!body.includes('学生名单'));
    assert.equal(req.headers['x-request-id'],req.headers['idempotency-key']);
    records.push({url:req.url,id:req.headers['x-request-id'],multipart:body.includes('filename="background.png"')});
    if(fixture.fail)return reply({},502);
    if(req.url==='/v1/chat/completions')return reply({id:'test-'+randomUUID(),choices:[{message:{content:'城市里的课堂'}}]});
    reply({data:[{b64_json:png}]});
  });
  http.listen(0,'127.0.0.1');await once(http,'listening');t.after(()=>{http.closeAllConnections();http.close()});
  const gateway='http://127.0.0.1:'+http.address().port;
  Object.assign(process.env,{YX_DESK_DB:join(process.env.YX_DATA_DIR,randomUUID()+'.sqlite'),YX_DESK_PAID:'on',YX_DESK_SPEND_LIMIT:'21',
    YX_DESK_WORKER_TOKEN:token,YX_DESK_BILLING_TOKEN:billing,YX_DESK_BILLING_URL:gateway});
  const f=await pilot(t);
  const api=await f.app.listen({host:'127.0.0.1',port:0});
  const env={api,token,key,gateway,tenant:()=>f.A.authorization.slice(7)};
  const step=()=>paidStep(env,new AbortController().signal);
  const read=async()=> (await f.get()).json();
  const work=async(command,payload,code=200)=>{
    const r=await f.post((await read()).revision,command,payload);
    assert.equal(r.statusCode,code,r.body.slice(0,220));return r.json();
  };
  const item=(await work('createItem',{materialId:'poster'})).state.items[0].id;
  await work('saveDraft',{itemId:item,version:0,design:{title:'海河',background:null}});
  const quote=async(mode,version=1)=> (await work('paidQuote',{item,version,mode,topic:'天津海河风景，暖色水彩'})).paid.history[0];
  const approve=q=>({id:q.id,version:q.version,cap:q.cap,item,model:q.model,consent:true});
  const top=async()=> (await read()).paid.history[0];
  await step();
  return Object.assign(fixture,f,{step,read,work,quote,item,approve,top});
}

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

test('文案走用量账单，底图与改图走单张账单，跨请求累计上限有效',async t=>{
  const x=await setup(t);
  for(const mode of ['text','base','edit']){
    if(mode==='edit'){
      const form=new FormData();
      form.set('projectId',x.projectId);form.set('file',new Blob([Buffer.from(png,'base64')],{type:'image/png'}),'ref.png');
      const req=new Request('http://localhost',{method:'POST',body:form});
      const res=await x.app.inject({url:'/api/assets/upload',method:'POST',headers:{...x.A,'content-type':req.headers.get('content-type')},payload:Buffer.from(await req.arrayBuffer())});
      assert.equal(res.statusCode,201,res.body.slice(0,180));
      const {id,version,ownerId}=(await x.read()).assets[0];
      await x.work('saveDraft',{itemId:x.item,version:1,design:{title:'海河',background:{id,version,ownerId}}});
    }
    const q=await x.quote(mode,mode==='edit'?2:1);
    await x.work('paidConfirm',x.approve(q));await x.step();await wait(3200);
    const r=await x.top();assert.equal(r.status,'ready');assert.equal(r.actual,mode==='text'?0.014:10);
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
  assert.equal((await x.read()).paid.remaining,11);
});
