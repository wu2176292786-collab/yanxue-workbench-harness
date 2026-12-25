import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { freshDesk } from './desk-fixture.mjs';

async function setup(t,materialId='banner',asset,body) {
  const desk = await freshDesk(t,{owner:true,memberRole:'editor',project:{activityDate:'2027-05-15'}});
  let doc = (await desk.get()).json();
  const send = async (command,payload) => {
    const res = await desk.post(doc.revision,command,payload);
    assert.equal(res.statusCode,200,res.body);
    doc = res.json();
  };
  await send('createItem',{materialId});
  const itemId = doc.state.items[0].id;
  const target = {itemId,version:1};
  const design = {
    title:'循着候鸟的足迹 · 湿地自然研学',body,activity:'阳光小学 · 湿地探索营',date:'2027-05-15',background:null,
  };
  if (asset) {
    const version='2027-01-01T00:00:00Z';
    const ref={id:'a_aaa123',version,ownerId:doc.access.actorId};
    const bytes = await sharp({create:{width:asset.width,height:8,channels:3,background:'#0077aa'}}).png().toBuffer();
    await desk.storage.put('uploads-assets/'+ref.id+'.png',bytes,'image/png');
    await desk.assetStore.create({id:ref.id,kind:'upload',source:asset.source,filename:'素材.png',contentType:'image/png',
      size:bytes.length,width:30000,height:3000,folderId:null,tags:[],ownerUserId:ref.ownerId,projectId:desk.projectId,
      workspaceId:desk.workspaceId,trashedAt:null,createdAt:version,updatedAt:version});
    design[asset.layer] = ref;
    if (asset.fit) design.fit=asset.fit;
  }
  await send('saveDraft',{itemId,version:0,design});
  const lock = async () => {
    await send('submitReview',target);
    if (asset?.layer==='background') {
      // 换图时已按真实像素给出建议。保留低清稿继续验证正式制版仍拒绝。
      assert.ok(doc.proofs[itemId].issues.some(issue=>issue.code==='resolution'));
      const held=await desk.post(doc.revision,'confirmSchool',{...target,confirmer:'陈老师',confirmedAt:Date.now(),evidence:'合成回执'});
      assert.equal(held.statusCode,409);
      assert.equal(held.json().error,'proof_blocked');
      await send('acceptProof',{...target,reason:'仅留审稿，不送印'});
    }
    await send('confirmSchool',{...target,confirmer:'陈老师',confirmedAt:Date.now(),evidence:'合成回执'});
    await send('lockFinal',target);
  };
  const request = (route='submit',patch={},headers=desk.A) => desk.app.inject({
    url:desk.url+'/press/'+route,method:'POST',headers,
    payload:{actorId:doc.access.actorId,revision:doc.revision,...target,
      ...(route==='submit'?{bleedMm:3,confirmed:true}:{}),...patch},
  });
  return {...desk,send,lock,request,target};
}

test('条幅只接收所有者当前有效定稿，离线时不接单，仍可下载审稿 PNG',async t=>{
  const {request,lock,B,memberId,app,url,A,get,target,projectStore,projectId} = await setup(t);
  assert.equal((await request()).statusCode,409);
  await lock();
  assert.equal((await request('submit',{actorId:memberId},B)).statusCode,403);
  assert.equal((await request('submit',{version:0})).statusCode,409);
  assert.equal((await request('submit',{bleedMm:undefined})).statusCode,422);
  assert.equal((await request('submit',{confirmed:false})).statusCode,422);
  assert.equal((await request('submit',{source:'mockup'})).statusCode,422);
  assert.equal((await request('submit',{itemId:'mainVisual'})).statusCode,409);
  assert.equal((await request()).statusCode,503);
  const doc = (await get()).json();
  const png = await app.inject({url:url+'/sample',method:'POST',headers:A,
    payload:{...target,revision:doc.revision,actorId:doc.access.actorId}});
  assert.equal(png.headers['content-type'],'image/png');
  await projectStore.patchProject(projectId,{activityDate:'2027-06-01'});
  assert.equal((await request()).statusCode,409);
  assert.equal((await request('pdf',{jobId:'old'})).statusCode,409);
});

function isolate(t) {
  const root = mkdtempSync(join(tmpdir(),'desk-press-'));
  Object.assign(process.env,{YX_PRESS_DIR:root,YX_DESK_PRESS:'on',YX_STUDIO_ARTWORK:'on'});
  t.after(()=>{
    for (const k of ['YX_PRESS_DIR','YX_DESK_PRESS','YX_STUDIO_ARTWORK']) delete process.env[k];
    rmSync(root,{recursive:true,force:true});
  });
  return ()=>execFileSync(process.env.PRESS_PYTHON,['artwork/press/worker.py','--once']);
}

test('原离线工人按当前锁定条幅出单页 RGB，重试复用，改期后旧下载失效',
  {skip:!process.env.PRESS_PYTHON && '需本机制版工人及 Poppler'},async t=>{
  const work = isolate(t);
  const {request,lock,projectStore,projectId,memberId,B} = await setup(t);
  await lock();
  assert.equal((await request()).statusCode,503);
  work();
  const first = await request();
  assert.equal(first.statusCode,200,first.body);
  const {id:jobId,state} = first.json();
  assert.ok(jobId);
  assert.equal(state,'queued');
  assert.equal((await request()).json().id,jobId);
  assert.equal((await request('pdf',{jobId})).statusCode,409);
  work();
  const ready = (await request('status')).json();
  assert.equal(ready.state,'ready',JSON.stringify(ready));
  assert.equal((await request()).json().id,jobId);
  assert.equal((await request('pdf',{jobId:'another'})).statusCode,409);
  assert.equal((await request('pdf',{jobId,actorId:memberId},B)).statusCode,403);
  const result = await request('pdf',{jobId});
  assert.equal(result.statusCode,200,result.statusCode===200?'':result.body);
  assert.equal(result.headers['content-type'],'application/pdf');
  assert.match(result.headers['cache-control'],/no-store/);
  const pdf = join(process.env.YX_PRESS_DIR,'download.pdf');
  writeFileSync(pdf,result.rawPayload);
  const boxes = execFileSync('pdfinfo',['-box',pdf],{encoding:'utf8'});
  assert.match(boxes,/^Pages:\s+1$/m);
  assert.match(boxes,/^TrimBox:\s+0.85\s+0.85\s+2268.57\s+199.28$/m);
  const images = execFileSync('pdfimages',['-list',pdf],{encoding:'utf8'});
  assert.match(images,/image\s+23640\s+2085\s+rgb.*\s750\s+750\s/);
  console.log(ready,boxes,images);
  writeFileSync(join(process.env.YX_PRESS_DIR,jobId,'proof.pdf'),'invalid');
  assert.equal((await request('pdf',{jobId})).statusCode,503);
  assert.equal((await request('status')).statusCode,503);
  await projectStore.patchProject(projectId,{activityDate:'2027-06-01'});
  assert.equal((await request('pdf',{jobId})).statusCode,409);
});

test('原文件实测拒绝低像素底图、标识和效果模拟图，元数据不能代替实际像素',
  {skip:!process.env.PRESS_PYTHON && '需本机制版工人'},async t=>{
  const work = isolate(t);
  for (const [layer,source,width,reason,fit] of [
    ['background','upload',12,/底图/,'cover'],['background','upload',12,/插画/,'inset'],
    ['logo','upload',12,/标识/],['background','upload',12,/底图/],['logo','mockup',980,/模拟/],
  ]) {
    const {request,lock} = await setup(t,'banner',{layer,source,width,fit});
    await lock();
    work();
    const rejected = await request();
    assert.equal(rejected.statusCode,422,rejected.body);
    assert.match(rejected.json().message,reason);
  }
});

test('非条幅平面稿不提供正式件',async t=>{
  const {request} = await setup(t,'poster');
  assert.equal((await request()).statusCode,422);
});

test('同一原队列内较早的清单任务继续出件，关闭新增入口后原下载仍可用',
  {skip:!process.env.PRESS_PYTHON && '需本机制版工人'},async t=>{
  const work = isolate(t);
  const {request,lock,projectId,get} = await setup(t);
  await lock();
  const {default:Fastify} = await import('fastify');
  const {registerPress} = await import('../src/studio/press.ts');
  const {newRows} = await import('../src/studio/sheet.ts');
  const {renderPrint} = await import('../src/studio/print-proof.ts');
  const {closeOcr} = await import('../src/studio/compositor/ocr.ts');
  const [row] = newRows([{materialId:'badge',values:{title:'湿地探索营',role:'学生'}}],'user',{},0,Date.now());
  const app = Fastify();
  t.after(()=>app.close());
  const user = {id:(await get()).json().access.actorId};
  app.addHook('onRequest',async req=>{req.user=user;});
  const archived = [];
  const legacy = registerPress(app,{
    loadProject:async()=>({project:{projectId},projectStore:{listMaterials:async()=>[row]}}),
    savePressPdf:async (req,{jobId})=>{archived.push(jobId);return {id:'a_123',url:'/test.pdf'};},
  });
  const png = await sharp({create:{width:910,height:1280,channels:3,background:'#00aebb'}}).png().toBuffer();
  const {recipe} = await renderPrint(projectId,row,null,'standard',png,null).finally(closeOcr);
  work();
  const old = legacy.enqueue({user},row,null,recipe,png,3);
  const jobs = await Promise.all([request(),request()]);
  assert.equal(jobs[0].statusCode,200,jobs[0].body);
  assert.equal(jobs[1].json().id,jobs[0].json().id);
  assert.notEqual(jobs[0].json().id,old.id);
  work();
  assert.equal((await request('status')).json().state,'queued');
  const lookup = async ()=>(await legacy.list({user},projectId,[row],null)).get(row.id);
  const ready = await lookup();
  assert.equal(ready.state,'ready',JSON.stringify(ready));
  process.env.YX_DESK_PRESS='off';
  work();
  assert.equal((await request('status')).statusCode,503);
  assert.equal((await lookup()).id,old.id);
  assert.deepEqual(archived,[old.id]);
  const resp = await app.inject({url:'/api/projects/'+projectId+'/studio/sheet/items/'+row.id+'/press/'+old.id+'/proof.pdf'});
  assert.equal(resp.statusCode,200);
  assert.equal(resp.headers['content-type'],'application/pdf');
  process.env.YX_DESK_PRESS='on';
  const completed = (await request('status')).json();
  assert.equal(completed.id,jobs[0].json().id);
  assert.equal(completed.state,'ready');
  console.log({legacyJob:old.id,deskJob:completed.id,archived,legacyBytes:resp.rawPayload.length});
});

test('旧版内部免确认锁定稿保留记录，不得交付定稿清单或制版',async t=>{
  const {request,lock,get,app,url,A,projectId,target}=await setup(t);
  await lock();
  // 只在隔离夹具中准备升级前的持久记录，保持旧修订号，所有断言走公开 API。
  const {DatabaseSync}=await import('node:sqlite');
  const db=new DatabaseSync(process.env.YX_DESK_DB);
  try {
    const doc=(await get()).json();
    const {confirmer,confirmedAt,evidence,...stamp}=doc.state.schoolConfirmations[0];
    db.prepare("UPDATE desks SET state=json_set(state,'$.schoolConfirmations',json(?)) WHERE project=?")
      .run(JSON.stringify([{...stamp,reason:'仅内部'}]),projectId);
  } finally {db.close();}
  const legacy=(await get()).json();
  assert.deepEqual(legacy.effectiveFinalIds,[]);
  assert.equal(legacy.state.schoolConfirmations[0].reason,'仅内部');
  const bundle=await app.inject({url:url+'/bundle',method:'POST',headers:A,
    payload:{actorId:legacy.access.actorId,revision:legacy.revision,mode:'final',lines:[{...target,status:'locked'}]}});
  assert.equal(bundle.statusCode,409);
  assert.equal((await request()).statusCode,409);
});

test('条幅疑似内部字样制版和下载前须核对本版文字',async t=>{
  const {lock,request,target}=await setup(t,'banner',undefined,'成本分析课程');
  await lock();
  for (const action of ['submit','pdf']) {
    assert.equal((await request(action)).json().error,'text_review_required');
    assert.equal((await request(action,{reviewedText:{...target,version:2}})).statusCode,409);
    assert.equal((await request(action,{reviewedText:target})).json().error,'press_offline');
  }
});
