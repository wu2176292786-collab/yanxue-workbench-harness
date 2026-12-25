import {test} from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as wait} from 'node:timers/promises';
import {freshDesk} from './desk-fixture.mjs';

async function setup(t,rowId) {
  const api=await freshDesk(t,{owner:true,memberRole:'viewer'});
  if (rowId) await api.projectStore.addMaterials(api.projectId,[{id:rowId,materialId:'poster',quantity:8,
    specs:{},status:'pending',taskId:null,assetId:null,createdAt:1,updatedAt:1}]);
  const read=async()=> (await api.get()).json();
  async function run(command,payload) {
    const res=await api.post((await read()).revision,command,payload);
    assert.equal(res.statusCode,200,res.body);
    return res.json();
  }
  const lines=[];
  for (const model of ['ink','tone','wide','tone']) {
    const itemId=(await run('createItem',{sizeIndex:3,rowId:model==='ink'?rowId:null})).state.items.at(-1).id;
    await run('saveDraft',{itemId,version:0,design:{title:'河流',background:null}});
    lines.push({itemId,version:1,model,quantity:1,useReference:false});
  }
  await run('confirmVisual',{template:'ridge',briefVersion:(await read()).brief.version,previousVersion:0,reference:null,logo:null});
  const batch={mode:'batch',lines,visualVersion:1};
  const q=(await run('quoteGeneration',batch)).state.quotes[0];
  const {revision}=await run('approveGeneration',{quoteId:q.id,cap:13});
  const request={quoteId:q.id,lineIds:q.lines.map(l=>l.id),entry:'desk'};
  return {...api,run,request,revision,read,batch};
}

test('只能提交整份已批准清单，重复并发请求取回同一批任务',async t=>{
  const {post,request,revision,B,open,read}=await setup(t);
  await open().ready();
  assert.equal((await post(revision,'submitBatch',request,B)).statusCode,403);
  for(const lineIds of [[],request.lineIds.slice(1),request.lineIds.toReversed()]) {
    assert.equal((await post(revision,'submitBatch',{...request,lineIds})).statusCode,409);
  }
  const responses=await Promise.all(Array.from({length:10},(_,i)=>
    post(revision,'submitBatch',{...request,entry:i%2?'studio':'desk'})));
  for(const res of responses) {
    assert.equal(res.statusCode,200,res.body);
    assert.deepEqual(res.json().state.jobs.map(j=>j.lineId),request.lineIds);
    assert.deepEqual(res.json().state.jobs.map(j=>j.id),responses[0].json().state.jobs.map(j=>j.id));
  }
  for(let i=0;i<80 && (await read()).state.jobs.some(j=>j.status!=='succeeded');i++) await wait(50);
  const replay=await post(revision,'submitBatch',request);
  assert.equal(replay.statusCode,200,replay.body);
  const {state,generation}=replay.json();
  assert.deepEqual(state.jobs.map(j=>j.id),responses[0].json().state.jobs.map(j=>j.id));
  assert.deepEqual(state.testDispatches.map(d=>d.lineId),request.lineIds);
  assert.deepEqual(state.testLedger.map(l=>l.lineId),request.lineIds);
  assert.deepEqual(state.testLedger.map(l=>l.amount),[2,3,5,3]);
  assert.equal(generation.balance,87);
});

test('重启后无人在线仍逐项完成，派单前取消不收费，失败释放预留，超时保留待核实',async t=>{
  process.env.YX_DESK_TEST_BATCH_OUTCOMES='success,success,failed,unknown';
  t.after(()=>{delete process.env.YX_DESK_TEST_BATCH_OUTCOMES});
  const {app,open,A,url,run,request}=await setup(t,'pm_poster');
  const jobs=(await run('submitBatch',request)).state.jobs;
  await run('cancelBatchJob',{jobId:jobs[1].id});
  const edited=await run('saveDraft',{itemId:jobs[1].itemId,version:1,design:{title:'取消后另改',background:null}});
  assert.equal(edited.state.quotes[0].status,'approved');
  await app.close();
  const second=open();
  await second.ready();
  await wait(1800);
  const {state,generation}=(await second.inject({url,headers:A})).json();
  assert.deepEqual(state.jobs.map(j=>j.id),jobs.map(j=>j.id));
  assert.deepEqual(state.jobs.map(j=>j.status),['succeeded','cancelled','failed','unknown']);
  assert.deepEqual(state.jobs[0].timeline.map(e=>e.status),['queued','dispatched','processing','succeeded']);
  assert.deepEqual(state.testDispatches.map(d=>d.jobId),[jobs[0].id,jobs[2].id,jobs[3].id]);
  assert.deepEqual(state.testLedger.map(l=>l.amount),[2]);
  assert.equal(state.testHeld,3);
  assert.equal(generation.balance,95);
});

test('批准后价格、可用余额及主视觉均须复核，旧清单不能派发',async t=>{
  const {post,revision,request,run,read}=await setup(t);
  for (const [key,value] of [['YX_DESK_TEST_BALANCE','12'],['YX_DESK_TEST_PRICES','2,4,5']]) {
    process.env[key]=value;
    try {
      assert.equal((await post(revision,'submitBatch',request)).statusCode,409);
    } finally { delete process.env[key]; }
  }
  const next=await run('confirmVisual',{template:'orbit',briefVersion:(await read()).brief.version,previousVersion:1,reference:null,logo:null});
  assert.equal((await post(next.revision,'submitBatch',request)).statusCode,409);
  assert.equal((await read()).state.jobs,undefined);
});

test('已入队未派单时主视觉变化，原批准下余件全部停止',async t=>{
  const {run,request,read}=await setup(t);
  const doc=await run('submitBatch',request);
  await run('confirmVisual',{template:'orbit',briefVersion:doc.brief.version,previousVersion:1,reference:null,logo:null});
  await wait(400);
  const {state}=await read();
  assert.deepEqual(state.jobs.map(j=>j.status),Array(4).fill('cancelled'));
  assert.equal(state.testDispatches,undefined);
});

test('派单后不得撤回，两实例接续处理与超时重报拦截',async t=>{
  const {run,read,post,request,open,batch}=await setup(t);
  process.env.YX_DESK_TEST_BATCH_OUTCOMES='unknown';
  t.after(()=>{delete process.env.YX_DESK_TEST_BATCH_OUTCOMES});
  await open().ready();
  const doc=await run('submitBatch',request);
  const jobId=doc.state.jobs[0].id;
  await wait(1900);
  const next=await read();
  assert.equal((await post(next.revision,'cancelBatchJob',{jobId})).statusCode,409);
  assert.equal(next.state.testDispatches.length,4);
  assert.equal(next.state.testLedger.length,3);
  const quote=(await run('quoteGeneration',{...batch,lines:[batch.lines[0]]})).state.quotes.at(-1);
  const {revision}=await run('approveGeneration',{quoteId:quote.id,cap:2});
  assert.equal((await post(revision,'submitBatch',{quoteId:quote.id,lineIds:[quote.lines[0].id],entry:'desk'})).statusCode,409);
  assert.equal((await read()).state.testDispatches.length,4);
});

test('后台派单重新读取清单，关联行移除后停止原批',async t=>{
  process.env.YX_DESK_TEST_STEP_MS='120';
  t.after(()=>{delete process.env.YX_DESK_TEST_STEP_MS});
  const {projectStore,projectId,run,request,read}=await setup(t,'pm_poster');
  await run('submitBatch',request);
  await projectStore.deleteMaterial(projectId,'pm_poster');
  await wait(400);
  const {state}=await read();
  assert.equal(state.jobs[0].status,'cancelled');
  assert.equal(state.testDispatches,undefined);
});

for (const [change,update,cap] of [
  ['缩小范围',lines=>lines.slice(0,3),10],
  ['调换模型且总价相同',([first,second,...rest])=>[{...first,model:'tone'},{...second,model:'ink'},...rest],13],
  ['增加一张',([first,...rest])=>[{...first,quantity:2},...rest],15],
]) {
  test('重新报价时'+change+'，旧批准失效，新清单未经确认不可派单',async t=>{
    const {batch,run,post,request,read}=await setup(t);
    const {state,revision}=await run('quoteGeneration',{...batch,lines:update(batch.lines)});
    const [old,next]=state.quotes;
    assert.equal(old.status,'expired');
    assert.equal(next.status,'pending');
    assert.equal(next.cap,cap);
    for(const payload of [request,{quoteId:next.id,lineIds:next.lines.map(l=>l.id),entry:'desk'}]){
      assert.equal((await post(revision,'submitBatch',payload)).statusCode,409);
    }
    const after=await read();
    assert.deepEqual(after.state.jobs??[],[]);
    assert.deepEqual(after.state.testDispatches??[],[]);
    assert.deepEqual(after.state.testLedger??[],[]);
    assert.equal(after.generation.balance,100);
  });
}
