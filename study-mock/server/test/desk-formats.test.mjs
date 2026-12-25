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
