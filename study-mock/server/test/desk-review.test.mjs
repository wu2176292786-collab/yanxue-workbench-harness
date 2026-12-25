import assert from 'node:assert/strict';
import { test } from 'node:test';
import { freshDesk } from './desk-fixture.mjs';

async function ok(request) {
  const res = await request;
  assert.equal(res.statusCode, 200, res.body);
  return res.json();
}

const design = title => ({title, background:null});
async function draft(t) {
  const team = await freshDesk(t, {owner:true, memberRole:'editor'});
  const {post, B} = team;
  const itemId = (await ok(post(0,'createItem',{sizeIndex:3},B))).state.items[0].id;
  for (const [version,title] of ['出发','出发啦','明天出发'].entries()) {
    await ok(post(version+1,'saveDraft',{itemId, version, design:design(title)},B));
  }
  return {...team, target:{itemId, version:3}};
}

test('编辑送审指定的第 3 版，普通保存、重复送审和错版送审均被拒绝', async t => {
  const {post,target,B,memberId} = await draft(t);
  assert.equal((await post(4,'submitReview',{...target,version:2},B)).statusCode,409);
  const {state} = await ok(post(4,'submitReview',{...target,authorId:'冒名'},B));
  assert.equal(state.items[0].status,'review');
  assert.equal(state.reviews[0].authorId,memberId);
  assert.equal(state.reviews[0].itemId,target.itemId);
  assert.equal(state.reviews[0].version,3);
  assert.ok(state.reviews[0].createdAt);
  assert.equal((await post(5,'saveDraft',{...target,design:design('偷改')},B)).statusCode,409);
  assert.equal((await post(5,'submitReview',target,B)).statusCode,409);
});

test('仅负责人能审稿和退回。原意见与处理说明随第 3 版保留，不能跨版处理', async t => {
  const {post,target,B} = await draft(t);
  await ok(post(4,'submitReview',target,B));
  const note = {...target, level:'blocking', text:'请写清日期',authorId:'冒名'};
  assert.equal((await post(5,'commentReview',note,B)).statusCode,403);
  assert.equal((await post(5,'returnReview',target,B)).statusCode,403);
  assert.equal((await post(5,'commentReview',{...note,level:'urgent'})).statusCode,400);
  const {state,access} = await ok(post(5,'commentReview',note));
  const comment = state.reviews[0].comments[0];
  assert.equal(comment.authorId,access.actorId);
  assert.equal(comment.level,'blocking');
  assert.equal(comment.resolution,null);
  assert.ok(comment.createdAt);
  const decision = {...target, commentId:comment.id, reason:'日期已核实，建议改用绝对日期'};
  assert.equal((await post(6,'resolveReview',decision,B)).statusCode,403);
  await ok(post(6,'resolveReview',decision));
  const returned = (await ok(post(7,'returnReview',target))).state;
  assert.equal(returned.items[0].status,'editing');
  assert.equal(returned.reviews[0].returned.authorId,access.actorId);
  assert.equal(returned.reviews[0].comments[0].resolution.reason,decision.reason);
  assert.equal((await post(8,'submitReview',target,B)).statusCode,409);
  await ok(post(8,'saveDraft',{...target,design:design('五月一日出发')},B));
  const next = (await ok(post(9,'submitReview',{...target,version:4},B))).state;
  assert.deepEqual(next.reviews[0],returned.reviews[0]);
  assert.deepEqual(next.reviews[1].comments,[]);
  assert.equal((await post(10,'resolveReview',{...decision,version:4})).statusCode,409);
  assert.equal((await post(10,'commentReview',note)).statusCode,409);
});

test('按历史版恢复独立新件，移除原件后旧意见仍可按编号查阅', async t => {
  const {post,get,target,B} = await draft(t);
  await ok(post(4,'submitReview',target,B));
  await ok(post(5,'commentReview',{...target,level:'suggestion',text:'仅属临时件'}));
  const before = (await ok(post(6,'returnReview',target))).state;
  assert.equal((await post(7,'restoreCopy',{...target,version:0},B)).statusCode,409);
  const copy = (await ok(post(7,'restoreCopy',{...target,version:1},B))).state;
  assert.deepEqual(copy.items[0],before.items[0]);
  assert.equal(copy.items[1].versions.at(-1).design.title,'出发');
  assert.equal(copy.items[1].sizeIndex,3);
  assert.equal(copy.items[1].status,'editing');
  assert.equal(copy.items[1].versions.at(-1).version,1);
  await ok(post(8,'removeItem',target,B));
  await ok(post(9,'createItem',{},B));
  const state = (await ok(get(B))).state;
  const [old, restored, added] = state.items;
  assert.ok(old.removedAt);
  assert.deepEqual([old.number,restored.number,added.number],[1,2,3]);
  assert.equal(new Set(state.items.map(i=>i.id)).size,3);
  assert.deepEqual(state.reviews.map(r=>[r.itemId,r.comments[0].text]),[[old.id,'仅属临时件']]);
  assert.equal((await post(10,'restoreCopy',target,B)).statusCode,409);
});
