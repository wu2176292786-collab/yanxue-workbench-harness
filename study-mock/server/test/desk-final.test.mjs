import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshDesk } from './desk-fixture.mjs';

const design = {title:'湿地考察',date:'2027-05-15',background:null};
const receipt = () => ({confirmer:'陈老师',confirmedAt:Date.now(),evidence:'回执 0515'});
async function review(t,memberRole='editor',draft=design) {
  const {post,get,B} = await freshDesk(t,{owner:true,memberRole,project:{activityDate:design.date}});
  let revision = 0;
  const send = async (command,payload,status=200,headers) => {
    const res = await post(revision,command,payload,headers);
    assert.equal(res.statusCode,status,res.body);
    if (status===200) revision=res.json().revision;
    return res.json();
  };
  const itemId = (await send('createItem',{})).state.items[0].id;
  for (let version=0; version<3; version++) await send('saveDraft',{itemId,version,design:draft});
  const target={itemId,version:3};
  await send('submitReview',target);
  return {send,get,B,target};
}

test('审稿仅允许负责人登记本版校方确认，编辑者无权锁定，锁定不改变权限',async t=>{
  const {send,get,target,B} = await review(t);
  const input={...target,...receipt(),authorId:'伪造'};
  await send('lockFinal',{...input,confirmed:true},409);
  await send('confirmSchool',input,403,B);
  await send('confirmSchool',{...input,evidence:'  '},400);
  await send('confirmSchool',{...input,confirmedAt:Date.now()+100000},400);
  const doc=await send('confirmSchool',input);
  assert.deepEqual(doc.state.schoolConfirmations[0],{
    ...input,authorId:doc.access.actorId,createdAt:doc.updatedAt,
    facts:{school:'阳光小学',name:'湿地探索营',activityDate:design.date,headcount:'120'},
  });
  await send('lockFinal',target,403,B);
  const locked=await send('lockFinal',target);
  assert.equal(locked.state.items[0].status,'locked');
  assert.deepEqual(locked.effectiveFinalIds,[target.itemId]);
  assert.deepEqual(locked.access,doc.access);
  assert.deepEqual((await get()).json().effectiveFinalIds,[target.itemId]);
});

test('第 3 版确认不批准第 4 版，阻断须处理，普通建议可留理由',async t=>{
  const {send,target} = await review(t);
  await send('confirmSchool',{...target,...receipt()});
  await send('returnReview',target);
  await send('saveDraft',{...target,design});
  const next={...target,version:4};
  await send('submitReview',next);
  await send('lockFinal',next,409);
  await send('confirmSchool',{...next,...receipt()});
  await send('commentReview',{...next,level:'blocking',text:'日期待核'});
  const doc=await send('commentReview',{...next,level:'suggestion',text:'建议抬高'});
  await send('lockFinal',next,409);
  for (const c of doc.state.reviews[1].comments) {
    await send('resolveReview',{...next,commentId:c.id,reason:'已与校方核实'});
  }
  const locked=await send('lockFinal',next);
  assert.equal(locked.state.reviews[1].comments[1].resolution.reason,'已与校方核实');
  assert.equal(locked.state.finalLocks[0].version,4);
});

test('有必改问题不能确认或锁定', async t=>{
  const {send,target}=await review(t,'editor',{...design,title:' '});
  await send('confirmSchool',{...target,...receipt()},409);
  await send('lockFinal',target,409);
});

test('负责人和管理员都不能用内部理由代替校方确认', async t=>{
  const {send,target,B}=await review(t,'admin');
  const payload={...target,reason:'仅内部活动'};
  await send('waiveSchool',payload,400,B);
  await send('waiveSchool',payload,400);
  await send('lockFinal',target,409);
  await send('confirmSchool',{...target,...receipt()},200,B);
  const locked=await send('lockFinal',target,200,B);
  assert.equal(locked.access.role,'admin');
  assert.deepEqual(locked.effectiveFinalIds,[target.itemId]);
});

test('定稿禁止覆盖、退回与删除，恢复独立副本，授权重开保留终稿且不重复计数',async t=>{
  const {send,target,B}=await review(t);
  await send('confirmSchool',{...target,...receipt()});
  const original=await send('lockFinal',target);
  for (const command of ['saveDraft','returnReview','removeItem','submitReview']) {
    await send(command,{...target,design:{...design,title:'覆盖'}},409);
  }
  const restored=await send('restoreCopy',target);
  assert.equal(restored.state.items[1].status,'editing');
  assert.deepEqual(restored.effectiveFinalIds,[target.itemId]);
  const reason='校方要求改日期';
  await send('reopenFinal',{...target,reason},403,B);
  await send('reopenFinal',{...target,reason:'  '},400);
  const reopened=await send('reopenFinal',{...target,reason});
  assert.deepEqual(reopened.effectiveFinalIds,[target.itemId]);
  assert.deepEqual(reopened.state.items.slice(0,2),restored.state.items);
  const item=reopened.state.items[2];
  assert.notEqual(item.id,target.itemId);
  assert.notEqual(item.id,restored.state.items[1].id);
  assert.equal(item.number,3);
  assert.equal(item.status,'editing');
  assert.deepEqual(item.versions.map(v=>v.version),[0,1]);
  assert.deepEqual(item.versions.at(-1).design,design);
  assert.deepEqual(reopened.state.items[0],original.state.items[0]);
  assert.deepEqual(reopened.state.reviews,original.state.reviews);
  await send('saveDraft',{...target,design},409);
  assert.deepEqual(reopened.state.schoolConfirmations,original.state.schoolConfirmations);
  assert.deepEqual(reopened.state.finalLocks,original.state.finalLocks);
  assert.deepEqual(reopened.state.finalReopens,[{...target,reason,nextVersion:1,nextItemId:item.id,
    authorId:reopened.access.actorId,createdAt:reopened.updatedAt}]);
  const next={itemId:item.id,version:1};
  await send('submitReview',next);
  await send('lockFinal',next,409);
  await send('confirmSchool',{...next,...receipt()});
  const relocked=await send('lockFinal',next);
  assert.equal(relocked.state.finalLocks.length,2);
  assert.deepEqual(relocked.effectiveFinalIds,[target.itemId,item.id]);
});
