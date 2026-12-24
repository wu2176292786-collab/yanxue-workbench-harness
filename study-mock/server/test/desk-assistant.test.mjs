import {test} from 'node:test';
import assert from 'node:assert/strict';
import {freshDesk} from './desk-fixture.mjs';

test('助手文字处理沿用授权、版本和防重，只外发模拟派单编号',async t=>{
  const {get,post,app,url,A,B,assetStore,projectId,workspaceId}=await freshDesk(t,{owner:true,memberRole:'editor'});
  async function run(command,payload,expected=200,headers=A) {
    const res=await post((await get()).json().revision,command,payload,headers);
    assert.equal(res.statusCode,expected,res.body);
    return res.json().state;
  }
  const itemId=(await run('createItem',{sizeIndex:3})).items[0].id;
  const ownerId=(await get()).json().access.actorId;
  const version='2026-05-01T00:00:00Z';
  const background={id:'a_abc123',version,ownerId};
  await assetStore.create({
    id:background.id,kind:'upload',filename:'湿地.png',contentType:'image/png',size:3,width:1,height:1,
    folderId:null,tags:[],ownerUserId:ownerId,projectId,workspaceId,trashedAt:null,createdAt:version,updatedAt:version,
  });
  await run('saveDraft',{itemId,version:0,design:{title:'测试私人字段',background}});
  const line={itemId,version:1,model:'copy',quantity:1,useReference:false};
  const quote=(patch={})=>({mode:'text',visualVersion:0,lines:[{...line,...patch}]});
  process.env.YX_DESK_TEST_TEXT_PRICE='off';
  try { await run('quoteGeneration',quote(),409); }
  finally { delete process.env.YX_DESK_TEST_TEXT_PRICE; }
  const pending=(await run('quoteGeneration',quote(),200,B)).quotes[0];
  assert.equal(pending.cap,1);
  const request=q=>({entry:'desk',quoteId:q.id,lineId:q.lines[0].id});
  const approve=q=>({quoteId:q.id,cap:1});
  await run('submitGeneration',request(pending),409);
  await run('approveGeneration',approve(pending),403,B);
  await run('rejectGeneration',{quoteId:pending.id});
  await run('submitGeneration',request(pending),409);
  assert.equal((await get()).json().state.testDispatches,undefined);
  for(const change of [{model:'tone'},{useReference:true},{quantity:2}]) {
    await run('quoteGeneration',quote(change),400);
  }
  await run('quoteGeneration',{...quote(),mode:'single'},400);
  const q=(await run('quoteGeneration',quote())).quotes.at(-1);
  await run('approveGeneration',approve(q));
  const {jobs}=await run('submitGeneration',request(q));
  const again=await run('submitGeneration',{...request(q),entry:'studio'});
  assert.deepEqual(again.jobs,jobs);
  assert.equal(again.testSpent,1);
  assert.equal(again.testLedger.length,1);
  assert.equal(again.testDispatches.length,1);
  assert.deepEqual(Object.keys(again.testDispatches[0]).sort(),['at','id','jobId','lineId']);
  const result=await app.inject({url:url+'/results/'+jobs[0].results[0],headers:A});
  assert.equal(result.statusCode,200);
  assert.match(result.headers['content-type'],/^text\/plain/);
  assert.doesNotMatch(result.body,/测试私人字段/);
  const latest=(await run('quoteGeneration',quote())).quotes.at(-1);
  await run('approveGeneration',approve(latest));
  await assetStore.patch(background.id,ownerId,{filename:'更新.png'},[workspaceId]);
  await run('submitGeneration',request(latest),409);
  const after=(await get()).json().state;
  assert.equal(after.testDispatches.length,1);
  assert.deepEqual(after.jobs[0].results,[]);
  assert.equal((await app.inject({url:url+'/results/'+jobs[0].results[0],headers:A})).statusCode,404);
});
