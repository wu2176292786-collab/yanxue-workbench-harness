import {test} from 'node:test';
import assert from 'node:assert/strict';
import {freshDesk} from './desk-fixture.mjs';

async function pending(t, withImage=false, rowId) {
  const api=await freshDesk(t,{owner:true,memberRole:'viewer',project:{activityDate:'2027-05-15'}});
  const read=async()=> (await api.get()).json();
  async function run(command,payload) {
    const res=await api.post((await read()).revision,command,payload);
    assert.equal(res.statusCode,200,res.body.slice(0,200));
    return res.json();
  }
  const ownerId=(await read()).access.actorId;
  const version='2026-05-01T00:00:00Z';
  const background=withImage ? {id:'a_abc123',version,ownerId} : null;
  if (background) await api.assetStore.create({
    id:background.id,kind:'upload',filename:'湿地.png',contentType:'image/png',size:3,width:1,height:1,
    folderId:null,tags:[],ownerUserId:ownerId,projectId:api.projectId,workspaceId:api.workspaceId,
    trashedAt:null,createdAt:version,updatedAt:version,
  });
  if (rowId) await api.projectStore.addMaterials(api.projectId,[{id:rowId,materialId:'poster',quantity:8,
    specs:{},status:'pending',taskId:null,assetId:null,createdAt:1,updatedAt:1}]);
  const itemId=(await run('createItem',{sizeIndex:3,rowId})).state.items[0].id;
  await run('saveDraft',{itemId,version:0,design:{title:'海河探索',date:'2027-05-15',background}});
  const doc=await run('quoteGeneration',{mode:'single',visualVersion:0,
    lines:[{itemId,version:1,model:'ink',quantity:1,useReference:false}]});
  const q=doc.state.quotes[0];
  await run('approveGeneration',{quoteId:q.id,cap:2});
  process.env.YX_DESK_TEST_OUTCOME='unknown';
  t.after(()=>{delete process.env.YX_DESK_TEST_OUTCOME;delete process.env.YX_DESK_TEST_RECEIPT;});
  const job=(await run('submitGeneration',{quoteId:q.id,lineId:q.lines[0].id,entry:'desk'})).state.jobs[0];
  assert.equal(job.status,'unknown');
  return {...api,jobId:job.id,read,run,itemId,background};
}

test('核对迟到回执时费用不符仍占额，回执更正和重复送达只结一次，不重派',async t=>{
  const {run,jobId}=await pending(t);
  process.env.YX_DESK_TEST_RECEIPT='unknown';
  const pendingState=(await run('reconcileGeneration',{jobId})).state;
  assert.equal(pendingState.jobs[0].status,'unknown');
  assert.deepEqual(pendingState.jobs[0].results,[]);
  process.env.YX_DESK_TEST_RECEIPT='mismatch';
  const diff=(await run('reconcileGeneration',{jobId,amount:2})).state;
  const job=diff.jobs[0];
  assert.equal(job.status,'unknown');
  assert.equal(job.receivedAmount,3);
  assert.equal(job.results.length,1);
  assert.equal(diff.testHeld,2);
  assert.equal(diff.testSpent??0,0);
  process.env.YX_DESK_TEST_RECEIPT='success';
  for (let i=0;i<2;i++) {
    const {state}=await run('reconcileGeneration',{jobId});
    assert.equal(state.jobs[0].status,'succeeded');
    assert.deepEqual(state.jobs[0].results,job.results);
    assert.equal(state.jobs[0].receiptId,job.receiptId);
    assert.equal(state.jobs[0].timeline.filter(s=>s.status==='succeeded').length,1);
    assert.equal(state.testHeld,0);
    assert.equal(state.testSpent,2);
    assert.equal(state.testLedger.length,1);
    assert.equal(state.testDispatches.length,1);
  }
});

test('授权人按原件和当前版本采纳，保留来源、作者和已核费用。素材撤权后列表、操作响应和已知地址均不可见',async t=>{
  const {run,jobId,itemId,background,get,post,B,A,url,app,assetStore,workspaceId}=await pending(t,true);
  const done=await run('reconcileGeneration',{jobId});
  const resultId=done.state.jobs[0].results[0];
  const path=url+'/results/'+resultId;
  const input={jobId,resultId,itemId,version:1,authorId:'伪造',cost:77};
  assert.equal((await app.inject({url:path,headers:A})).statusCode,200);
  assert.ok(!(await get(B)).body.includes(resultId));
  assert.equal((await post(done.revision,'adoptGeneration',{...input,version:2})).statusCode,409);
  const adopted=await run('adoptGeneration',input);
  const entry=adopted.state.resultLibrary[0];
  assert.equal(entry.resultId,resultId);
  assert.equal(entry.jobId,jobId);
  assert.equal(entry.authorId,done.access.actorId);
  assert.equal(entry.adoptedBy,done.access.actorId);
  assert.equal(entry.cost,2);
  assert.deepEqual(adopted.state.items,done.state.items);
  await assetStore.patch(background.id,background.ownerId,{filename:'更新.png'},[workspaceId]);
  assert.ok(!(await get()).body.includes(resultId));
  assert.equal((await app.inject({url:path,headers:A})).statusCode,404);
  assert.equal((await post(adopted.revision,'adoptGeneration',input)).statusCode,409);
  assert.ok(!JSON.stringify(await run('setLayout',{layout:'grid'})).includes(resultId));
});

for (const change of ['改稿','改期','定稿','移除并重建']) {
  test(change+'后迟到结果仅归旧版，伪造当前版本不能采纳',async t=>{
    const {run,jobId,itemId,post,app,projectId,A}=await pending(t);
    const target={itemId,version:1};
    if (change==='改稿') await run('saveDraft',{...target,design:{title:'第二稿',background:null}});
    if (change==='改期') {
      const res=await app.inject({method:'PATCH',url:'/api/projects/'+projectId,headers:A,payload:{activityDate:'2027-06-01'}});
      assert.equal(res.statusCode,200,res.body);
    }
    if (change==='定稿') {
      await run('submitReview',target);
      await run('confirmSchool',{...target,confirmer:'合成代表',confirmedAt:Date.now(),evidence:'合成校方回执'});
      await run('lockFinal',target);
    }
    if (change==='移除并重建') {
      await run('removeItem',target);
      await run('createItem',{sizeIndex:3});
    }
    const {revision,state}=await run('reconcileGeneration',{jobId});
    const job=state.jobs[0];
    assert.equal(job.itemId,itemId);
    assert.equal(job.version,1);
    assert.equal(job.results.length,1);
    assert.ok(job.candidateReason);
    assert.equal(state.testSpent,2);
    if (change==='定稿') assert.equal(state.items[0].status,'locked');
    if (change==='移除并重建') assert.notEqual(state.items[1].id,itemId);
    if (change==='改稿') assert.equal(state.items[0].versions.at(-1).design.title,'第二稿');
    for (const version of [1,2]) {
      const res=await post(revision,'adoptGeneration',{itemId,version,jobId,resultId:job.results[0]});
      assert.equal(res.statusCode,409);
    }
  });
}

test('派单后删除原清单行，结果留在原任务，拒绝采纳',async t=>{
  const {projectStore,projectId,run,jobId,itemId,post}=await pending(t,false,'pm_poster');
  await projectStore.deleteMaterial(projectId,'pm_poster');
  const {revision,state}=await run('reconcileGeneration',{jobId});
  const job=state.jobs[0];
  assert.ok(job.candidateReason);
  assert.equal(job.results.length,1);
  const attempt=await post(revision,'adoptGeneration',{itemId,version:1,jobId,resultId:job.results[0]});
  assert.equal(attempt.statusCode,409);
});
