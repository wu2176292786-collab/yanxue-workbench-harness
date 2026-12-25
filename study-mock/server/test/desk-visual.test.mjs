import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshDesk } from './desk-fixture.mjs';

test('同一份简报免费展示三个方向，构图、元素和字体层级可辨', async t => {
  const { get } = await freshDesk(t, { project: { name: '海河探索营', location: '天津' } });
  const { directions, revision } = (await get()).json();
  assert.equal(revision, 0);
  assert.equal(directions.length, 3);
  for (const key of ['composition','motif','hierarchy']) {
    assert.equal(new Set(directions.map(d => d[key])).size, 3);
  }
  for (const d of directions) {
    assert.match(d.reason, /海河探索营|天津/);
    assert.equal(d.title, '海河探索营');
  }
});

test('只有负责人能确认当前版本的授权图，替换保留历史且不改草稿，撤权后屏蔽失效版本', async t => {
  const { post, get, projectId, workspaceId, assetStore, B } = await freshDesk(t, {owner:true,memberRole:'editor'});
  const { access, brief } = (await get()).json();
  const ownerId = access.actorId, version = '2026-04-01T00:00:00Z';
  const reference = { id:'a_abcdef', ownerId, version };
  await assetStore.create({id:reference.id, kind:'upload', filename:'星.png', contentType:'image/png', size:3,
    width:1, height:1, folderId:null, tags:[], ownerUserId:ownerId, projectId, workspaceId,
    trashedAt:null, createdAt:version, updatedAt:version});
  const first = (await post(0,'createItem',{})).json().state.items[0];
  const saved = (await post(1,'saveDraft',{itemId:first.id,version:0,design:{title:'起草',background:null}})).json();
  const confirm = (rev, opts, headers) => post(rev, 'confirmVisual', {
    template:'orbit', briefVersion:brief.version, previousVersion:0, reference, logo:null, ...opts,
  }, headers);
  assert.equal((await confirm(2,{},B)).statusCode,403);
  assert.equal((await confirm(2,{briefVersion:'过期'})).statusCode,409);
  assert.equal((await confirm(2,{template:'bogus'})).statusCode,400);
  assert.equal((await confirm(2,{reference:{...reference,ownerId:'他人'}})).statusCode,409);
  assert.equal((await confirm(2,{logo:{...reference,version:'旧'}})).statusCode,409);
  const initial = (await confirm(2,{logo:reference,font:'serif'})).json().state.visuals[0];
  assert.equal(initial.font,'sans');
  assert.deepEqual(initial.logo,reference);
  assert.equal(initial.authorId,ownerId);
  assert.equal((await confirm(3,{template:'folio'})).statusCode,409);
  assert.equal((await confirm(3,{template:'folio',scene:'lights',previousVersion:1})).statusCode,409);
  const next = (await confirm(3,{template:'folio',scene:'nature',previousVersion:1,reference:null})).json();
  assert.deepEqual(next.state.items,saved.state.items);
  assert.deepEqual(next.state.visuals.map(v=>v.version),[1,2]);
  assert.deepEqual(next.state.visuals[0],initial);
  await assetStore.patch(reference.id,ownerId,{filename:'改名.png'},[workspaceId]);
  for (const res of [await get(),await post(4,'setLayout',{layout:'list'})]) {
    const [old, latest] = res.json().state.visuals;
    assert.equal(old.blocked,true);
    assert.equal(old.reference,null);
    assert.equal(old.logo,null);
    assert.deepEqual(latest,next.state.visuals[1]);
  }
});
