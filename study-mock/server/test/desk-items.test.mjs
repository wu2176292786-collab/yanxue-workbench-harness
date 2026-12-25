import assert from 'node:assert/strict';
import { test } from 'node:test';
import { freshDesk } from './desk-fixture.mjs';

const poster = { materialId: 'poster', sizeIndex: 3 };
async function ok(response) {
  const res = await response;
  assert.equal(res.statusCode, 200, res.body);
  return res.json().state;
}

test('两张同规格海报分别保存，重新打开项目继续第二件，历史与第一件保持独立', async t => {
  const { post, open, A, url } = await freshDesk(t);
  const first = (await ok(post(0, 'createItem', poster))).items[0];
  assert.equal(first.status, 'pending');
  const save = (rev, itemId, version, title) => post(rev, 'saveDraft', {
    itemId, version, design: { title, background: null },
  });
  const a = (await ok(save(1, first.id, 0, '雨林漫步'))).items[0];
  const b = (await ok(post(2, 'createItem', poster))).items[1];
  assert.notEqual(a.id, b.id);
  assert.deepEqual([a.number, b.number], [1, 2]);
  assert.equal(a.sizeIndex, b.sizeIndex);
  await ok(save(3, b.id, 0, '听海'));
  await ok(save(4, b.id, 1, '听海之声'));
  assert.equal((await save(5, b.id, 1, '冲突')).statusCode, 409);
  const state = await ok(open().inject({url, headers: A}));
  assert.equal(state.recentId, b.id);
  assert.deepEqual(state.items[0], a);
  assert.equal(state.items[1].status, 'editing');
  assert.deepEqual(state.items[1].versions.map(v => [v.version, v.design.title]), [[0, ''], [1, '听海'], [2, '听海之声']]);
});

test('海报沿用默认尺寸，A2 可选，撤销新增保留编号、不串稿、不重复关联项目原行', async t => {
  const { post, projectId, projectStore } = await freshDesk(t);
  const row = {id:'pm_poster', materialId:'poster', quantity:8, specs:{}, status:'pending',
    taskId:null, assetId:null, createdAt:1, updatedAt:1};
  await projectStore.addMaterials(projectId, [row]);
  const first = (await ok(post(0, 'createItem', {rowId:row.id}))).items[0];
  assert.equal(first.sizeIndex, 0);
  assert.equal(first.quantity, 8);
  assert.equal(first.rowId, row.id);
  assert.equal((await post(1,'createItem',{rowId:row.id})).statusCode,409);
  assert.equal((await post(1,'createItem',{rowId:'pm_other'})).statusCode,400);
  assert.equal((await post(1,'createItem',{sizeIndex:2000})).statusCode,400);
  await ok(post(1,'removeItem',{itemId:first.id, version:0}));
  const { items } = await ok(post(2,'createItem',poster));
  assert.ok(items[0].removedAt);
  assert.deepEqual(items.filter(i=>!i.removedAt).map(i=>i.number), [2]);
  assert.notEqual(items[1].id, first.id);
  assert.equal((await post(3,'saveDraft',{itemId:first.id, version:0, design:{title:'未授权',background:null}})).statusCode,409);
  assert.deepEqual(await projectStore.listMaterials(projectId), [row]);
});

test('素材按所有者与版本引用，撤权后当前稿与历史均不可见，不能覆写或复用', async t => {
  const { projectId, get, post, assetStore, workspaceId, workspaceStore, memberId, B } =
    await freshDesk(t, {owner:true, memberRole:'editor'});
  const ownerId = (await get()).json().access.actorId;
  const version = '2026-05-01T00:00:00Z';
  const image = {
    id:'a_abc123', kind:'upload', filename:'湿地.png', contentType:'image/png', size:3, width:1, height:1,
    folderId:null, tags:[], ownerUserId:ownerId, projectId, workspaceId, trashedAt:null, createdAt:version, updatedAt:version,
  };
  await assetStore.create(image);
  const background = {id:image.id, version, ownerId};
  const itemId = (await ok(post(0,'createItem',poster))).items[0].id;
  const save = (revision, ref) => post(revision,'saveDraft',{
    itemId, version:revision-1, design:{title:'湿地之旅', background:ref},
  },B);
  for (const patch of [{version:'过期'}, {id:'a_dead'}, {ownerId:'冒名'}]) {
    assert.equal((await save(1,{...background,...patch})).statusCode,409);
  }
  const saved = await ok(save(1,{...background,url:'https://ignored.invalid'}));
  assert.deepEqual(saved.items[0].versions[1].design.background, background);
  assert.equal(saved.items[0].versions[1].authorId, memberId);
  await ok(save(2,background));
  await assetStore.patch(image.id,ownerId,{filename:'改名.png'},[workspaceId]);
  for (const state of [await ok(get(B)), await ok(post(3,'setLayout',{layout:'list'}))]) {
    for (const v of state.items[0].versions.slice(1)) {
      assert.equal(v.blocked,true);
      assert.equal(v.design.background,null);
      assert.equal(v.design.title,'');
    }
  }
  assert.equal((await save(4,null)).statusCode,409);
  await workspaceStore.deleteMember(workspaceId,memberId);
  assert.equal((await get(B)).statusCode,404);
  assert.equal((await save(4,background)).statusCode,404);
});
