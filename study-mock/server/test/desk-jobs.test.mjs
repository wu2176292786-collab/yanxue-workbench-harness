import {test} from 'node:test';
import assert from 'node:assert/strict';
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
  const itemId=(await run('createItem',{sizeIndex:3,rowId})).state.items[0].id;
  await run('saveDraft',{itemId,version:0,design:{title:'海河探索',background:null}});
  async function approve() {
    const doc=await run('quoteGeneration',{mode:'single',visualVersion:0,
      lines:[{itemId,version:1,model:'ink',quantity:1,useReference:false}]});
    const q=doc.state.quotes.at(-1);
    const {revision}=await run('approveGeneration',{quoteId:q.id,cap:2});
    return {revision,request:{quoteId:q.id,lineId:q.lines[0].id,entry:'desk'}};
  }
  return {...api,read,run,itemId,approve,...await approve()};
}

test('两台实例同一批准行并发十次，重复回执、刷新与旧请求只对应一次执行和扣款',async t=>{
  const {post,open,url,A,request,revision,approve}=await setup(t);
  const other=open();
  const second=()=>other.inject({url,method:'POST',headers:A,
    payload:{command:'submitGeneration',revision,payload:{...request,entry:'studio'}}});
  process.env.YX_DESK_TEST_REPEAT_RECEIPT='1';
  t.after(()=>{delete process.env.YX_DESK_TEST_REPEAT_RECEIPT});
  const all=await Promise.all(Array.from({length:10},(_,i)=>i%2?second():post(revision,'submitGeneration',request)));
  const fresh=(await open().inject({url,headers:A})).json();
  for (const res of [...all,await second()]) {
    assert.equal(res.statusCode,200,res.body);
    assert.equal(res.json().revision,revision+1);
    assert.deepEqual(res.json().state.jobs,fresh.state.jobs);
  }
  const {jobs,testLedger,testDispatches}=fresh.state;
  assert.equal(jobs.length,1);
  assert.equal(testLedger.length,1);
  assert.equal(testDispatches.length,1);
  assert.equal(jobs[0].status,'succeeded');
  assert.equal(jobs[0].results.length,1);
  assert.equal(jobs[0].lineId,request.lineId);
  assert.equal(testDispatches[0].jobId,jobs[0].id);
  assert.equal(testLedger[0].receiptId,jobs[0].receiptId);
  assert.equal(testLedger[0].amount,2);
  assert.equal(fresh.generation.balance,98);
  const next=await approve();
  const res=await post(next.revision,'submitGeneration',next.request);
  assert.equal(res.statusCode,200,res.body);
  assert.equal(res.json().state.jobs.length,2);
  assert.equal(res.json().generation.balance,96);
  assert.deepEqual((await second()).json().state.jobs[0],jobs[0]);
});

test('接单不明时预留预算，不扣款，不允许新授权绕过待核实状态重发',async t=>{
  const {post,read,request,revision,approve}=await setup(t);
  process.env.YX_DESK_TEST_OUTCOME='unknown';
  try {
    assert.equal((await post(revision,'submitGeneration',request)).statusCode,200);
  } finally {
    delete process.env.YX_DESK_TEST_OUTCOME;
  }
  const fresh=(await post(revision,'submitGeneration',request)).json();
  assert.equal(fresh.state.jobs[0].status,'unknown');
  assert.equal(fresh.state.testSpent??0,0);
  assert.equal(fresh.generation.balance,98);
  assert.deepEqual(fresh.state.jobs[0].results,[]);
  const next=await approve();
  assert.equal((await post(next.revision,'submitGeneration',next.request)).statusCode,409);
  assert.equal((await read()).state.testDispatches.length,1);
});

test('派单重新核查角色、价格、批准、内容，错误提交无流水',async t=>{
  const {post,read,run,request,revision,B,itemId}=await setup(t);
  assert.equal((await post(revision,'submitGeneration',request,B)).statusCode,403);
  assert.equal((await post(revision,'submitGeneration',{...request,lineId:'wrong'})).statusCode,409);
  process.env.YX_DESK_TEST_PRICES='3,3,5';
  try {
    assert.equal((await post(revision,'submitGeneration',request)).statusCode,409);
  } finally {
    delete process.env.YX_DESK_TEST_PRICES;
  }
  const changed=await run('saveDraft',{itemId,version:1,design:{title:'新文案',background:null}});
  assert.equal((await post(changed.revision,'submitGeneration',request)).statusCode,409);
  const {state}=await read();
  assert.equal(state.testDispatches,undefined);
  assert.equal(state.testLedger,undefined);
});

test('模拟样图按结果编号取回，重启后内容一致，查看者与错误编号不可取',async t=>{
  const {post,open,app,url,request,revision,A,B}=await setup(t);
  const job=(await post(revision,'submitGeneration',request)).json().state.jobs[0];
  const path=url+'/results/'+job.results[0];
  const first=await app.inject({url:path,headers:A});
  assert.equal(first.statusCode,200);
  assert.equal(first.headers['content-type'],'image/png');
  assert.deepEqual((await open().inject({url:path,headers:A})).rawPayload,first.rawPayload);
  assert.equal((await app.inject({url:path,headers:B})).statusCode,404);
  assert.equal((await app.inject({url:path+'x',headers:A})).statusCode,404);
});

test('单件明确失败释放占额，重复提交不派单，原模式重报需重新批准',async t=>{
  const {post,run,request,revision}=await setup(t);
  process.env.YX_DESK_TEST_OUTCOME='failed';
  t.after(()=>{delete process.env.YX_DESK_TEST_OUTCOME});
  await run('submitGeneration',request);
  const {state,generation}=(await post(revision,'submitGeneration',request)).json();
  assert.equal(state.jobs[0].status,'failed');
  assert.deepEqual(state.jobs[0].results,[]);
  assert.equal(state.testHeld,0);
  assert.equal(state.testLedger,undefined);
  assert.equal(state.testDispatches.length,1);
  assert.equal(generation.balance,100);
  const {mode,visualVersion,lines}=state.quotes[0];
  const next=await run('quoteGeneration',{mode,visualVersion,lines});
  assert.equal(next.state.quotes.at(-1).status,'pending');
  assert.equal(next.state.quotes.at(-1).mode,'single');
});

for (const mode of ['single','text','visual','batch']) {
  test(mode+' 批准人降为编辑后旧批准不能新派单', async t=>{
    const {get,post,workspaceStore,workspaceId,memberId,B}=await freshDesk(t,{owner:true,memberRole:'admin'});
    let doc=(await get()).json();
    async function run(command,payload,headers) {
      const res=await post(doc.revision,command,payload,headers);
      assert.equal(res.statusCode,200,res.body);
      doc=res.json();
    }
    await run('createItem',{sizeIndex:3});
    const itemId=doc.state.items[0].id;
    await run('saveDraft',{itemId,version:0,design:{title:'海河探索',background:null}});
    if (mode==='batch') await run('confirmVisual',{template:'ridge',briefVersion:doc.brief.version,previousVersion:0,reference:null,logo:null});
    const line=mode==='visual' ? {itemId:null,version:0,model:'tone'} : {itemId,version:1,model:mode==='text'?'copy':'ink'};
    await run('quoteGeneration',{mode,visualVersion:mode==='batch'?1:0,lines:[{...line,quantity:1,useReference:false}]});
    const q=doc.state.quotes[0];
    await run('approveGeneration',{quoteId:q.id,cap:q.cap},B);
    const member=await workspaceStore.getMember(workspaceId,memberId);
    await workspaceStore.putMember({...member,role:'editor',updatedAt:Date.now()});
    const res=await post(doc.revision,mode==='batch'?'submitBatch':'submitGeneration',
      {quoteId:q.id,lineId:q.lines[0].id,lineIds:[q.lines[0].id],entry:'desk'});
    assert.equal(res.statusCode,409);
    const {state}=(await get()).json();
    assert.equal(state.jobs,undefined);
    assert.equal(state.testDispatches,undefined);
  });
}

for (const removed of [true,false]) {
  test('绑定来源'+(removed?'移除':'改量')+'后拒绝旧授权派单',async t=>{
    const row='pm_poster';
    const {projectStore,projectId,post,read,revision,request}=await setup(t,row);
    if (removed) await projectStore.deleteMaterial(projectId,row);
    else await projectStore.patchMaterial(projectId,row,{quantity:9});
    assert.equal((await post(revision,'submitGeneration',request)).statusCode,409);
    assert.equal((await read()).state.testDispatches,undefined);
  });
}

test('价格变动使旧批准永久失效，恢复原价及重启后均不可派单',async t=>{
  const {get,open,A,url,post,request,revision}=await setup(t);
  process.env.YX_DESK_TEST_PRICES='4,3,5';
  try {
    assert.equal((await get()).json().state.quotes[0].status,'expired');
  } finally {delete process.env.YX_DESK_TEST_PRICES;}
  const next=(await open().inject({url,headers:A})).json();
  assert.equal(next.state.quotes[0].status,'expired');
  assert.equal(next.revision,revision+1);
  assert.equal((await post(next.revision,'submitGeneration',request)).statusCode,409);
  assert.equal((await get()).json().state.testDispatches,undefined);
});

test('查看者只读设计稿，不能读取报价、账本、派单或结果库',async t=>{
  const {get,B,request,run}=await setup(t);
  const {state:{jobs:[job]}}=await run('submitGeneration',request);
  await run('adoptGeneration',{jobId:job.id,resultId:job.results[0],itemId:job.itemId,version:job.version});
  const {state,generation}=(await get(B)).json();
  assert.equal(state.items.length,1);
  for (const key of ['quotes','jobs','resultLibrary','testDispatches','testLedger','testSpent','testHeld']) {
    assert.equal(state[key],undefined,key);
  }
  assert.equal(generation.balance,0);
  assert.equal((await get()).json().state.resultLibrary.length,1);
});
