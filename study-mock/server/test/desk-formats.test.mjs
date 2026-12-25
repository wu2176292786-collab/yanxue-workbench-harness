import assert from 'node:assert/strict';
import { test } from 'node:test';
import { freshDesk } from './desk-fixture.mjs';
import { MATERIAL_BY_ID, sizeLabel } from '../src/studio/materials.ts';

test('四类物料按目录新增，保留默认规格与旧清单中的 800 × 100 厘米条幅', async t => {
  const { get, post, projectId, projectStore } = await freshDesk(t);
  const original = {id:'pm_banner', materialId:'banner', quantity:2, specs:{size:'800 × 100 cm'},
    status:'pending', taskId:null, assetId:null, createdAt:1, updatedAt:1};
  await projectStore.addMaterials(projectId, [original]);
  for (const payload of [{materialId:'flag'}, {materialId:'banner',sizeIndex:4},
    {materialId:'handbook',sizeIndex:1}, {materialId:'badge',rowId:original.id}]) {
    assert.equal((await post(0,'createItem',payload)).statusCode,400);
  }
  const additions = [{materialId:'poster'}, {materialId:'banner',rowId:original.id}, {materialId:'badge'},
    {materialId:'badge',sizeIndex:3}, {materialId:'handbook'}];
  for (const [revision,payload] of additions.entries()) {
    const res = await post(revision,'createItem',payload);
    assert.equal(res.statusCode,200,res.body);
  }
  const { items } = (await get()).json().state;
  assert.deepEqual(items.map(i => sizeLabel(MATERIAL_BY_ID.get(i.materialId).sizes[i.sizeIndex])),
    ['60 × 90 cm','800 × 70 cm','70 × 100 mm','90 × 130 mm','A5（148 × 210 mm）']);
  assert.equal(items[1].quantity,2);
  assert.equal(items[2].name,'胸牌母版');
  assert.equal(items[4].name,'手册封面');
  assert.deepEqual(await projectStore.listMaterials(projectId),[original]);
});

test('独立建稿按指定印量记录初版，拒绝非法份数，关联清单时不可篡改来源印量', async t => {
  const {post,projectId,projectStore} = await freshDesk(t);
  for (const quantity of [0,-1,1.5,'2',100001]) {
    assert.equal((await post(0,'createItem',{materialId:'poster',quantity})).statusCode,400);
  }
  const row = {id:'pm_poster',materialId:'poster',quantity:8,specs:{},status:'pending',
    taskId:null,assetId:null,createdAt:1,updatedAt:1};
  await projectStore.addMaterials(projectId,[row]);
  assert.equal((await post(0,'createItem',{rowId:row.id,quantity:9})).statusCode,400);
  const created = await post(0,'createItem',{materialId:'badge',quantity:7});
  assert.equal(created.statusCode,200);
  const [badge] = created.json().state.items;
  assert.equal(badge.quantity,7);
  assert.equal(badge.versions[0].quantity,7);
  assert.equal(badge.perStudent,false);
});

test('换规格时只创建支持尺寸的新副本，原件、文字和指定印量保留', async t => {
  const {post} = await freshDesk(t);
  const created = (await post(0,'createItem',{materialId:'badge',purpose:'教师',quantity:6})).json();
  const [original] = created.state.items;
  const copy = sizeIndex => post(1,'copyDraft',{itemId:original.id,version:0,expectedActorId:created.access.actorId,
    design:original.versions[0].design,sizeIndex});
  assert.equal((await copy(4)).statusCode,400);
  const response = await copy(3);
  assert.equal(response.statusCode,200);
  const [source,duplicate] = response.json().state.items;
  assert.deepEqual(source,original);
  assert.notEqual(duplicate.id,source.id);
  assert.equal(duplicate.sizeIndex,3);
  assert.equal(duplicate.quantity,6);
  assert.equal(duplicate.name,'教师胸牌母版');
  assert.equal(duplicate.versions.at(-1).design.title,'教师');
});
