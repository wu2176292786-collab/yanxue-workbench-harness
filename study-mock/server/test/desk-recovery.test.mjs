import assert from 'node:assert/strict';
import { test } from 'node:test';
import { freshDesk } from './desk-fixture.mjs';

test('过期账号不得代写，版本冲突时保留双方并独立编号', async t => {
  const {post, get, B, memberId} = await freshDesk(t, {owner:true, memberRole:'editor'});
  const itemId = (await post(0,'createItem',{sizeIndex:3})).json().state.items[0].id;
  const local = {itemId, version:0, expectedActorId:memberId, design:{title:'本地稿',background:null}};
  assert.equal((await post(1,'saveDraft',local)).statusCode,403);
  const saved = (await post(1,'saveDraft',{itemId,version:0,design:{title:'项目稿',background:null}})).json().state.items[0];
  assert.equal((await post(2,'saveDraft',local,B)).statusCode,409);
  assert.equal((await post(2,'copyDraft',{...local,version:9},B)).statusCode,409);
  assert.equal((await post(2,'copyDraft',local,B)).statusCode,200);
  const [original, copy] = (await get()).json().state.items;
  assert.deepEqual(original,saved);
  assert.notEqual(original.id,copy.id);
  assert.equal(copy.sizeIndex,3);
  assert.equal(copy.rowId,null);
  assert.equal(copy.versions[1].design.title,'本地稿');
  assert.equal(copy.versions[1].authorId,memberId);
});
