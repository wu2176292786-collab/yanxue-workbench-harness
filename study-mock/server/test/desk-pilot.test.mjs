import {test} from 'node:test';
import assert from 'node:assert/strict';
import {pilot} from './desk-pilot-fixture.mjs';

test('指定租户与实例均须匹配，个人项目还要核验浏览器，不能拿团队稿',async t=>{
  const {A,B,C,app,open,url,get,projectId,store}=await pilot(t);
  const flag='/api/studio/desk';
  assert.equal((await app.inject(flag)).statusCode,401);
  assert.deepEqual((await app.inject({url:flag,headers:A})).json(),{enabled:true,hidden:false});
  for(const headers of [B,C]){
    assert.deepEqual((await app.inject({url:flag,headers})).json(),{enabled:false,hidden:true});
    for(const path of [flag+'/projects',url,url+'/assets/a_1',url+'/results/test']){
      assert.equal((await app.inject({url:path,headers})).statusCode,404);
    }
  }
  for(const bad of ['', '*', 'inst_123']) {
    assert.equal((await open(bad).inject({url:flag,headers:A})).json().enabled,false);
  }
  assert.equal((await app.inject({url,headers:A})).statusCode,404);
  assert.equal((await app.inject({url,method:'POST',headers:A,payload:{revision:0,command:'setLayout',payload:{layout:'list'}}})).statusCode,404);
  assert.equal((await get()).json().access.role,'owner');
  await store.patchProject(projectId,{workspaceId:'team_backup'});
  assert.equal((await get()).statusCode,404);
  assert.deepEqual((await app.inject({url:flag+'/projects',headers:A})).json().projects,[]);
});

test('试点禁止全部模拟计费、派单和结果，关闭再开保留版本',async t=>{
  const {A,app,open,url,get,post,signed}=await pilot(t);
  assert.deepEqual((await get()).json().generation,{canQuote:false,canApprove:false,balance:0,models:[],textPrice:null});
  for(const cmd of ['quoteGeneration','approveGeneration','rejectGeneration','expireGeneration',
    'submitGeneration','submitBatch','cancelBatchJob','adoptGeneration','reconcileGeneration']){
    const res=await post(0,cmd,{});
    assert.equal(res.statusCode,403,cmd);
    assert.equal(res.json().error,'generation_disabled');
  }
  assert.equal((await signed(url+'/results/test')).statusCode,404);
  const doc=(await post(0,'createItem',{materialId:'badge'})).json();
  assert.equal(doc.revision,1);
  await app.close();
  const off=open('');
  assert.equal((await off.inject({url,headers:A})).statusCode,404);
  const resumed=(await signed(url,undefined,open())).json();
  assert.equal(resumed.revision,1);
  assert.deepEqual(resumed.state,doc.state);
});
