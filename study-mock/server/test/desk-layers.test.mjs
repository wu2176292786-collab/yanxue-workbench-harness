import assert from 'node:assert/strict';
import { test } from 'node:test';
import { freshDesk } from './desk-fixture.mjs';

test('A2 分层稿重新打开后保留文字、模板和位置，标识失效时遮蔽历史', async t => {
  const { get, post, assetStore, projectId, workspaceId } = await freshDesk(t, {owner:true});
  const ownerId = (await get()).json().access.actorId;
  const version = '2026-05-01T00:00:00Z';
  const logo = {id:'a_ac001', ownerId, version};
  await assetStore.create({
    id:logo.id, kind:'upload', filename:'校徽.png', contentType:'image/png', size:10, width:1, height:1,
    folderId:null, tags:[], ownerUserId:ownerId, projectId, workspaceId, trashedAt:null, createdAt:version, updatedAt:version,
  });
  const itemId = (await post(0,'createItem',{materialId:'poster',sizeIndex:3})).json().state.items[0].id;
  const title = {x:50, y:30.5, color:'#223344', size:72, align:'center', font:'serif'};
  const design = {title:'听风', date:'5月1日', activity:'春季研学', template:'orbit', logo, background:null, styles:{title}};
  const save = (patch={}) => post(1,'saveDraft',{itemId, version:0, design:{...design,...patch}});
  assert.equal((await save({logo:{...logo,ownerId:'other'}})).statusCode,409);
  for (const patch of [{template:'bad'}, {date:42}, {palette:['#ffffff']}, {palette:['url(x)','#ffffff','#ffffff']}, ...[{color:'url(x)'},{size:0},{y:-1},{font:'other'},{align:'bad'}]
    .map(change => ({styles:{title:{...title,...change}}}))]) {
    assert.equal((await save(patch)).statusCode,400);
  }
  const saved = await save({logo:{...logo,url:'untrusted'}, styles:{title:{...title,extra:'ignored'}}});
  assert.equal(saved.statusCode,200,saved.body);
  const latest = async () => (await get()).json().state.items[0].versions.at(-1);
  assert.deepEqual((await latest()).design,{...design,palette:['#fff2d0','#fcb650','#142654']});
  await assetStore.patch(logo.id,ownerId,{filename:'新版.png'},[workspaceId]);
  assert.equal((await latest()).blocked,true);
  assert.deepEqual((await latest()).design,{title:'',background:null});
});
