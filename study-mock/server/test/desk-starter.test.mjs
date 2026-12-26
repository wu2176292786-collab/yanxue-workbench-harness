import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { freshDesk } from './desk-fixture.mjs';

async function ok(response) {
  const res = await response;
  assert.equal(res.statusCode, 200, res.body);
  return res.json();
}

const rows = [
  {materialId:'poster', purpose:'活动海报', quantity:2},
  {materialId:'banner', purpose:'欢迎条幅', quantity:1},
  {materialId:'badge', purpose:'学生'},
  {materialId:'handbook', quantity:120},
];
const input = doc => ({
  projectId:doc.projectId, expectedActorId:doc.access.actorId, briefVersion:doc.brief.version, theme:'neutral', rows,
});
const design = item => item.versions.at(-1).design;

test('T01/T11 预览核对账号和权限，四件使用项目事实，离开不新增稿件、订单或修订', async t => {
  const {get,post} = await freshDesk(t,{owner:true,memberRole:'viewer',project:{activityDate:'2027-04-12'}});
  const doc = await ok(get());
  const args = input(doc);
  assert.equal((await post(0,'previewSet',{...args,expectedActorId:'other'})).statusCode,403);
  const preview = await ok(post(0,'previewSet',args));
  const {items,previewId} = preview.previewSet;
  assert.ok(previewId);
  assert.deepEqual(items.map(i=>[i.materialId,i.quantity,i.sizeIndex]),
    [['poster',2,0],['banner',1,7],['badge',120,0],['handbook',120,0]]);
  for (const item of items) {
    const d = design(item);
    assert.equal(d.sceneless,true);
    assert.equal(d.date,'2027-04-12');
    assert.equal(d.coast,undefined);
    assert.equal([d.activity,d.title].join(' ').split('湿地探索营').length,2);
  }
  assert.equal(design(items[0]).title,'湿地探索营');
  for (const read of [preview,await ok(get())]) {
    assert.equal(read.revision,0);
    assert.deepEqual(read.state,doc.state);
    assert.deepEqual(read.generation,doc.generation);
  }
});

test('T03 保存响应丢失与并发重试只保留一个原批回执，第二批冲突不会改动第一批', async t => {
  const {get,post,open,url,A,B} = await freshDesk(t,{owner:true,memberRole:'editor'});
  const doc = await ok(get());
  const args = input(doc);
  const {previewSet} = await ok(post(0,'previewSet',args));
  const save = {...args,requestId:randomUUID(),previewId:previewSet.previewId};
  const send = () => ok(post(0,'createSet',save));
  await Promise.all([send(),send()]);
  const loaded = await ok(open().inject({url,headers:A}));
  const {items,setReceipts} = loaded.state;
  assert.equal(loaded.revision,1);
  assert.deepEqual(items.map(design),previewSet.items.map(design));
  assert.deepEqual(setReceipts,[{requestId:save.requestId,actorId:doc.access.actorId,
    itemIds:items.map(i=>i.id),createdAt:loaded.updatedAt}]);
  assert.deepEqual((await ok(get(B))).state.setReceipts ?? [],[]);
  assert.equal((await post(1,'createSet',{...save,rows:[rows[0]]})).statusCode,409);
  const second = {...args,rows:[rows[0]]};
  const next = (await ok(post(1,'previewSet',second))).previewSet;
  const more = {...second,previewId:next.previewId,requestId:randomUUID()};
  assert.equal((await post(1,'createSet',{...more,rows:[rows[0],rows[1]]})).statusCode,409);
  assert.deepEqual((await ok(get())).state,loaded.state);
  await ok(post(1,'createSet',more));
  const replay = await send();
  assert.equal(replay.revision,2);
  assert.equal(replay.state.items.length,5);
  assert.deepEqual(replay.state.setReceipts[0],setReceipts[0]);
});

test('T02/T03 每行按来源核对提议、规格、修订，任一行失效不留半批',async t=>{
  const {get,post,projectStore,projectId} = await freshDesk(t);
  const spec = {v:1,rev:1,size:{index:3},values:{},sources:{},confirmed:true,addedBy:'user'};
  const row = {id:'pm_first',materialId:'poster',quantity:10,specs:{studio:spec},status:'pending',
    taskId:null,assetId:null,createdAt:1,updatedAt:1};
  await projectStore.addMaterials(projectId,[row,
    {...row,id:'pm_agent',specs:{studio:{...spec,addedBy:'agent',confirmed:false}}},
    {...row,id:'pm_custom',materialId:'banner',specs:{studio:{...spec,size:{custom:{w:1200,h:100,unit:'cm'}}}}}]);
  const doc = await ok(get());
  const args = {...input(doc),rows:[rows[1],{materialId:'poster',rowId:row.id}]};
  const {previewSet} = await ok(post(0,'previewSet',args));
  assert.equal(previewSet.items[1].sizeIndex,3);
  assert.equal(doc.sheetRows.find(r=>r.id==='pm_custom').customSize.w,1200);
  for (const invalid of [
    {materialId:'poster',rowId:'pm_agent'}, {materialId:'banner',rowId:'pm_custom',sizeIndex:7},
    {materialId:'poster',rowId:row.id,sizeIndex:0}, {materialId:'poster',rowId:row.id,quantity:11},
    {materialId:'award'}, {materialId:'banner',sizeIndex:8},
  ]) assert.ok((await post(0,'previewSet',{...args,rows:[rows[0],invalid]})).statusCode>=400);
  for (const selection of [[],[...rows,...rows]])
    assert.equal((await post(0,'previewSet',{...args,rows:selection})).statusCode,400);
  await projectStore.patchMaterial(projectId,row.id,{specs:{studio:{...spec,rev:2}}});
  const attempt = await post(0,'createSet',{...args,requestId:randomUUID(),previewId:previewSet.previewId});
  assert.equal(attempt.statusCode,409);
  assert.deepEqual((await ok(get())).state,doc.state);
});

test('T02 无人数可预览但不虚构份数，冲突日期留空，确认前拒绝保存与送审',async t=>{
  const {get,post}=await freshDesk(t,{owner:true,project:{headcount:null,activityDate:'2027-04-12'}});
  const doc=await ok(get());
  const args={...input(doc),rows:[{materialId:'badge',purpose:'学生',quantityPending:true}]};
  const preview = (await ok(post(0,'previewSet',args))).previewSet;
  assert.equal(preview.items[0].quantityPending,true);
  assert.equal(preview.items[0].quantity,0);
  const save=(rev,args,preview)=>post(rev,'createSet',{...args,requestId:randomUUID(),previewId:preview.previewId});
  assert.equal((await save(0,args,preview)).statusCode,409);
  const poster={...args,rows:[rows[0]]};
  const first = (await ok(post(0,'previewSet',poster))).previewSet;
  const saved=await ok(save(0,poster,first));
  await ok(post(1,'saveBrief',{version:doc.brief.version,edits:{activityDate:'2027-04-19'},confirm:false}));
  const conflict=(await ok(post(2,'previewSet',poster))).previewSet;
  assert.equal(design(conflict.items[0]).date,'');
  assert.equal((await save(2,poster,conflict)).statusCode,409);
  const target={itemId:saved.state.items[0].id,version:1};
  assert.equal((await post(2,'submitReview',target)).statusCode,409);
  assert.equal((await ok(get())).revision,2);
});

test('T04 同批与单件按已确认方向排版，重开保留授权标识，撤权后不得再保存或泄露素材',async t=>{
  const {get,post,assetStore,workspaceId,projectId}=await freshDesk(t,{owner:true,
    project:{school:'广东省广州市海珠区新港路实验小学附属第二校区',activityDate:'2027-04-12'}});
  const doc=await ok(get());
  const ownerId=doc.access.actorId,version='2026-04-01T00:00:00Z';
  const logo={id:'a_beef',ownerId,version};
  await assetStore.create({id:logo.id,kind:'upload',filename:'校徽.png',contentType:'image/png',size:3,width:1,height:1,
    ownerUserId:ownerId,projectId,workspaceId,trashedAt:null,createdAt:version,updatedAt:version,folderId:null,tags:[]});
  const confirmed=await ok(post(0,'confirmVisual',{template:'orbit',previousVersion:0,briefVersion:doc.brief.version,logo,reference:logo}));
  const visual=confirmed.state.visuals[0];
  const args={...input(confirmed),theme:'visual',visualVersion:1};
  const {previewSet}=await ok(post(1,'previewSet',args));
  for (const item of previewSet.items) {
    const d=design(item);
    assert.equal(item.visualVersion,1);
    assert.equal(d.template,'orbit');
    assert.equal(d.styles.title.font,visual.font);
    assert.deepEqual(d.palette,visual.palette);
    assert.equal(d.sceneless,undefined);
    assert.equal(d.illustration,'通用');
    assert.deepEqual(d.logo,logo);
    assert.equal(d.background,null);
    assert.ok(d.activity.includes(doc.project.school));
  }
  const single={...args,rows:[rows[0]]};
  const one=(await ok(post(1,'previewSet',single))).previewSet;
  assert.deepEqual(design(one.items[0]),design(previewSet.items[0]));
  await ok(post(1,'createSet',{...single,requestId:randomUUID(),previewId:one.previewId}));
  assert.deepEqual(design((await ok(get())).state.items[0]),design(one.items[0]));
  const next=(await ok(post(2,'previewSet',args))).previewSet;
  await assetStore.patch(logo.id,ownerId,{filename:'更新.png'},[workspaceId]);
  assert.equal((await post(2,'createSet',{...args,requestId:randomUUID(),previewId:next.previewId})).statusCode,409);
  const after=await ok(get());
  assert.equal(after.state.items.length,1);
  assert.equal(after.state.items[0].versions.at(-1).blocked,true);
});

test('T04/T05 起稿后更改活动资料，学校和标题分别复核，不重复排印活动名',async t=>{
  const {get,post}=await freshDesk(t,{owner:true});
  const doc=await ok(get());
  const args={...input(doc),rows:[rows[0]]};
  const {previewSet}=await ok(post(0,'previewSet',args));
  const saved=await ok(post(0,'createSet',{...args,requestId:randomUUID(),previewId:previewSet.previewId}));
  const itemId=saved.state.items[0].id;
  const changed=await ok(post(1,'saveBrief',{version:doc.brief.version,edits:{name:'森林探索营',school:'第二小学'},confirm:true}));
  assert.equal(changed.factChanges[itemId].some(c=>c.conflict),false);
  const after=await ok(post(2,'reviewFacts',{itemId,version:1,briefVersion:changed.brief.version,action:'sync'}));
  assert.equal(design(after.state.items[0]).activity,'第二小学');
  assert.equal(design(after.state.items[0]).title,'森林探索营');
});

test('T11 预览不能跨项目保存，撤销编辑权限后不写入，旧客户端仍可手动指定插画',async t=>{
  const {get,post,workspaceId,workspaceStore,memberId,B}=await freshDesk(t,{owner:true,memberRole:'editor'});
  const doc=await ok(get(B));
  const args={...input(doc),theme:1,rows:[rows[0]]};
  const {previewSet}=await ok(post(0,'previewSet',args,B));
  const save={...args,requestId:randomUUID(),previewId:previewSet.previewId};
  assert.equal((await post(0,'createSet',{...save,projectId:'other'},B)).statusCode,409);
  await workspaceStore.deleteMember(workspaceId,memberId);
  assert.equal((await post(0,'createSet',save,B)).statusCode,404);
  const owner=await ok(get());
  assert.equal(owner.revision,0);
  const saved=await ok(post(0,'createSet',{theme:1,rows:args.rows,
    briefVersion:owner.brief.version,expectedActorId:owner.access.actorId}));
  assert.equal(design(saved.state.items[0]).coast,1);
});

test('尚无主视觉时可直接按方向卡起稿，保存一次即确认方向，预览和越权都不写入',async t=>{
  const {get,post}=await freshDesk(t,{owner:true,project:{activityDate:'2027-04-12'}});
  const doc=await ok(get());
  const args={...input(doc),theme:'folio',directionsFingerprint:doc.directionsMeta.fingerprint,
    rows:[...rows,{materialId:'badge',purpose:'教师',quantity:8},{materialId:'certificate',quantity:120}]};
  const {previewSet}=await ok(post(0,'previewSet',args));
  assert.equal(previewSet.items.length,6);
  assert.equal((await ok(get())).state.visuals,undefined);
  for (const print of [undefined,'stale'])
    assert.equal((await post(0,'previewSet',{...args,directionsFingerprint:print})).statusCode,409);
  const saved=await ok(post(0,'createSet',{...args,requestId:randomUUID(),previewId:previewSet.previewId}));
  assert.equal(saved.revision,1);
  assert.equal(saved.state.visuals.length,1);
  assert.equal(saved.state.visuals[0].template,'folio');
  for (const item of saved.state.items) {
    assert.equal(item.visualVersion,1);
    assert.equal(design(item).template,'folio');
    assert.deepEqual(design(item).palette,doc.directions[2].palette);
  }
  assert.equal((await post(1,'previewSet',args)).statusCode,409);
});

test('编辑人员不能借起稿确认主视觉',async t=>{
  const {get,post}=await freshDesk(t,{owner:true,memberRole:'viewer'});
  const doc=await ok(get());
  const {previewSet}=await import('../src/studio/desk/starter.ts');
  const ctx={state:{},brief:doc.brief,assets:[],sheetRows:[],directions:doc.directions,now:1,project:doc.project,
    directionsFingerprint:doc.directionsMeta.fingerprint,access:{role:'editor',actorId:doc.access.actorId,canWrite:true}};
  assert.throws(()=>previewSet(ctx,{...input(doc),theme:'ridge',directionsFingerprint:doc.directionsMeta.fingerprint},0),
    {code:'visual_owner_only'});
});
