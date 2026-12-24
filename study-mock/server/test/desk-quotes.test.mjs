import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshDesk } from './desk-fixture.mjs';

async function setup(t) {
  const {get,post,B}=await freshDesk(t,{owner:true,memberRole:'editor'});
  let doc=(await get()).json();
  async function run(command,payload,actor,status=200) {
    const res=await post(doc.revision,command,payload,actor);
    assert.equal(res.statusCode,status,res.body);
    if (status===200) doc=res.json();
    return doc;
  }
  const lines=[];
  for (const model of ['ink','tone','wide']) {
    const itemId=(await run('createItem',{sizeIndex:3})).state.items.at(-1).id;
    await run('saveDraft',{itemId,version:0,design:{title:'海河',background:null}});
    lines.push({itemId,version:1,model,quantity:1,useReference:false});
  }
  const confirm=()=>run('confirmVisual',{template:'ridge',briefVersion:doc.brief.version,previousVersion:0,reference:null,logo:null});
  const read=async()=>doc=(await get()).json();
  return {run,confirm,read,B,batch:{mode:'batch',lines,visualVersion:1}};
}

test('衍生先确认主视觉，三件报价由服务端核价，编辑无权批准，确认不扣款',async t=>{
  const {run,confirm,B,batch}=await setup(t);
  await run('quoteGeneration',batch,B,409);
  await confirm();
  const doc=await run('quoteGeneration',batch,B);
  const q=doc.state.quotes[0];
  assert.deepEqual(q.lines.map(l=>l.unitPrice),[2,3,5]);
  assert.equal(q.cap,10);
  const payload={quoteId:q.id,cap:10};
  await run('approveGeneration',payload,B,403);
  await run('approveGeneration',{...payload,cap:11},undefined,409);
  const next=await run('approveGeneration',payload);
  assert.equal(next.state.quotes[0].approvedBy,next.access.actorId);
  assert.equal(next.state.quotes[0].status,'approved');
  assert.equal(next.generation.balance,100);
  assert.equal(next.state.testSpent??0,0);
});

test('单独主视觉、拒绝、改价、余额不足与失效审批都不触发执行',async t=>{
  const {run,batch,read}=await setup(t);
  const line={...batch.lines[0],itemId:null,version:0};
  const payload={mode:'visual',visualVersion:0,lines:[line]};
  await run('quoteGeneration',payload,undefined,400);
  line.model='tone';
  const {state,access}=await run('quoteGeneration',payload);
  const q=state.quotes[0];
  const approval={quoteId:q.id,cap:3};
  assert.equal((await run('rejectGeneration',approval)).state.quotes[0].rejectedBy,access.actorId);
  await run('approveGeneration',approval,undefined,409);
  const single={mode:'single',visualVersion:0,lines:[batch.lines[0]]};
  const fresh=async()=>({quoteId:(await run('quoteGeneration',single)).state.quotes.at(-1).id,cap:2});
  const first=await fresh();
  try {
    process.env.YX_DESK_TEST_BALANCE='1';
    await run('approveGeneration',first,undefined,409);
    delete process.env.YX_DESK_TEST_BALANCE;
    process.env.YX_DESK_TEST_PRICES='4,3,5';
    await run('approveGeneration',first,undefined,409);
    assert.equal((await read()).state.quotes.at(-1).status,'expired');
    process.env.YX_DESK_TEST_PRICES='off';
    await run('quoteGeneration',single,undefined,409);
  } finally {
    delete process.env.YX_DESK_TEST_BALANCE;
    delete process.env.YX_DESK_TEST_PRICES;
  }
  await run('approveGeneration',await fresh());
  const next=await run('quoteGeneration',{...single,lines:[{...batch.lines[0],quantity:2,model:'wide'}]});
  assert.equal(next.state.quotes.at(-2).status,'expired');
  assert.equal(next.state.quotes.at(-1).cap,10);
  await run('approveGeneration',{quoteId:next.state.quotes.at(-1).id,cap:10});
  const edited=await run('saveDraft',{...batch.lines[0],design:{title:'新文案',background:null}});
  assert.equal(edited.state.quotes.at(-1).status,'expired');
  assert.equal(edited.state.testSpent??0,0);
});

test('修改清单前先撤销现有授权，不能重复使用旧批准',async t=>{
  const {run,batch,confirm}=await setup(t);
  await confirm();
  const quoteId=(await run('quoteGeneration',batch)).state.quotes[0].id;
  await run('approveGeneration',{quoteId,cap:10});
  const changed=await run('expireGeneration',{quoteId});
  assert.equal(changed.state.quotes[0].status,'expired');
  await run('approveGeneration',{quoteId,cap:10},undefined,409);
});
