import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshDesk } from './desk-fixture.mjs';

async function ok(req) {
  const res = await req;
  assert.equal(res.statusCode, 200, res.body);
  return res.json();
}

const project = {activityDate:'2027-04-05'};
const design = {title:'探索', background:null, date:'2027年4月5日'};
const style = {x:8, y:99, size:120, color:'#0b4561', font:'sans', align:'left'};

test('空标题、日期不符及越界可存稿，校稿定位到层。改正后复查清除', async t => {
  const {post,get} = await freshDesk(t,{project});
  const itemId = (await ok(post(0,'createItem',{}))).state.items[0].id;
  const first = await ok(post(1,'saveDraft',{itemId, version:0,
    design:{...design,title:'　',date:'2027-04-07',styles:{date:style}}}));
  const errors = first.proofs[itemId].issues.filter(i=>i.level==='error');
  assert.deepEqual(errors.map(i=>[i.code,i.layer]),[['title','title'],['date','date'],['bounds','date']]);
  assert.equal(first.proofs[itemId].blocked,true);
  await ok(post(2,'saveDraft',{itemId,version:1,design}));
  const checked = (await ok(get())).proofs[itemId];
  assert.equal(checked.blocked,false);
  assert.deepEqual(checked.issues.map(i=>i.code),['font']);
});

test('简报缺日期不可定稿，但能提交审稿', async t => {
  const {post} = await freshDesk(t);
  const itemId = (await ok(post(0,'createItem',{}))).state.items[0].id;
  await ok(post(1,'saveDraft',{itemId,version:0,design}));
  const doc = await ok(post(2,'submitReview',{itemId,version:1}));
  assert.equal(doc.proofs[itemId].blocked,true);
  assert.ok(doc.proofs[itemId].issues.some(i=>i.code==='fact-activityDate'));
});

test('疑似低对比建议可注明理由，按件、版本与用户记录，不沿用到下一版',async t=>{
  const {post} = await freshDesk(t,{project});
  const itemId = (await ok(post(0,'createItem',{}))).state.items[0].id;
  const pale = {...design,styles:{title:{...style,y:15,color:'#ffffff'}}};
  const first = await ok(post(1,'saveDraft',{itemId,version:0,design:pale}));
  assert.ok(first.proofs[itemId].issues.some(i=>i.code==='contrast' && i.level==='advice'));
  assert.equal(first.proofs[itemId].blocked,true);
  const target={itemId,version:1};
  assert.equal((await post(2,'acceptProof',{...target,reason:'  '})).statusCode,400);
  const next=await ok(post(2,'acceptProof',{...target,reason:'已核对打样',authorId:'伪造'}));
  assert.equal(next.proofs[itemId].blocked,false);
  assert.equal(next.proofs[itemId].decision.authorId,next.access.actorId);
  const updated=await ok(post(3,'saveDraft',{...target,design:pale}));
  assert.equal(updated.proofs[itemId].blocked,true);
});

test('制版参数试算按净尺寸和含出血像素检查，低像素或漏出血给出修正值',async t=>{
  const {post} = await freshDesk(t,{project});
  const itemId = (await ok(post(0,'createItem',{materialId:'banner',sizeIndex:7}))).state.items[0].id;
  await ok(post(1,'saveDraft',{itemId,version:0,design}));
  const check=async print=>(await ok(post(2,'checkPrint',{itemId,version:1,print}))).issues.map(i=>i.code);
  assert.deepEqual(await check({widthMm:7900,heightMm:700,widthPx:500,heightPx:40}),['spec','bleed','pixels']);
  assert.deepEqual(await check({widthMm:8000,heightMm:700,widthPx:23640,heightPx:2085,bleedMm:3}),[]);
});

test('底图按物料实际尺寸计算像素密度，图中文字只列待人工核实',async t=>{
  const {get,post,assetStore,projectId,workspaceId}=await freshDesk(t,{owner:true,project});
  const ownerId=(await ok(get())).access.actorId;
  const version='2027-01-01T00:00:00Z';
  const background={id:'a_aaa123',version,ownerId};
  await assetStore.create({id:background.id,kind:'upload',filename:'背景.png',contentType:'image/png',
    size:10,width:600,height:900,folderId:null,tags:[],ownerUserId:ownerId,projectId,workspaceId,
    trashedAt:null,createdAt:version,updatedAt:version});
  const itemId=(await ok(post(0,'createItem',{sizeIndex:0}))).state.items[0].id;
  const first=await ok(post(1,'saveDraft',{itemId,version:0,design:{...design,background}}));
  const {issues}=first.proofs[itemId];
  assert.ok(issues.some(i=>i.code==='image-text' && i.level==='unknown'));
  assert.match(issues.find(i=>i.code==='resolution').message,/25 PPI/);
});
