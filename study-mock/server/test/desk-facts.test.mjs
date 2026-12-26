import {test} from 'node:test';
import assert from 'node:assert/strict';
import {freshDesk} from './desk-fixture.mjs';

const may = '2027-05-15', june = '2027-06-01';
async function setup(t) {
  const {post,get,app,A,B,projectId} = await freshDesk(t,{owner:true,memberRole:'editor',project:{activityDate:may}});
  let doc=(await get()).json();
  async function send(command,payload,status=200,headers=A) {
    const res=await post(doc.revision,command,payload,headers);
    assert.equal(res.statusCode,status,res.body.slice(0,300));
    if (status===200) doc=res.json();
    return doc;
  }
  async function patch(payload) {
    const res=await app.inject({method:'PATCH',url:'/api/projects/'+projectId,headers:A,payload});
    assert.equal(res.statusCode,200,res.body);
    return doc=(await get()).json();
  }
  async function add(materialId,override={},lock=false) {
    const item=(await send('createItem',{materialId})).state.items.at(-1);
    const design={...item.versions[0].design,title:'探索',...override};
    const target={itemId:item.id,version:1};
    await send('saveDraft',{...target,version:0,design});
    if (lock) {
      await send('submitReview',target);
      await send('confirmSchool',{...target,confirmer:'合成代表',confirmedAt:Date.now(),evidence:'合成校方回执'});
      await send('lockFinal',target);
    }
    return target;
  }
  const sample=(target,verifyOnly)=>app.inject({method:'POST',headers:A,url:'/api/projects/'+projectId+'/studio/desk/sample',
    payload:{revision:doc.revision,actorId:doc.access.actorId,...target,verifyOnly}});
  return {send,add,patch,sample,B,read:()=>doc};
}

test('项目改期后仅引用日期的终稿退出进度，原稿和凭据不变，新件读取最新项目事实',async t=>{
  const {send,add,patch,read,sample}=await setup(t);
  await send('saveBrief',{version:read().brief.version,edits:{},confirm:true});
  const poster=await add('poster',{},true);
  const banner=await add('banner',{date:''},true);
  const before=read();
  assert.deepEqual(before.effectiveFinalIds,[poster.itemId,banner.itemId]);
  assert.equal((await sample(poster,true)).statusCode,204);
  const after=await patch({activityDate:june});
  for (const verifyOnly of [true,false]) assert.equal((await sample(poster,verifyOnly)).statusCode,409);
  assert.equal((await sample(banner,true)).statusCode,204);
  assert.deepEqual(after.effectiveFinalIds,[banner.itemId]);
  assert.deepEqual(Object.keys(after.factChanges),[poster.itemId]);
  assert.equal(after.state.items[0].versions[1].design.date,may);
  assert.deepEqual(after.state,before.state);
  const next=await send('createItem',{materialId:'handbook'});
  assert.equal(next.state.items.at(-1).versions[0].design.date,june);
});

test('活动资料改期逐件复核，拒绝越权、旧事实和未确认手改，锁定件必须重开',async t=>{
  const {send,add,patch,read,B}=await setup(t);
  const poster=await add('poster',{},true);
  const cover=await add('handbook',{date:'5月15日上午'});
  const after=await send('saveBrief',{version:read().brief.version,edits:{activityDate:june},confirm:true});
  const payload={...cover,briefVersion:after.brief.version,action:'sync'};
  assert.equal(after.factChanges[cover.itemId][0].conflict,true);
  await send('reviewFacts',payload,403,B);
  await send('reviewFacts',payload,409);
  await send('reviewFacts',{...payload,...poster},409);
  await patch({activityDate:'2027-06-02'});
  await send('reviewFacts',{...payload,replaceManual:true},409);
  await send('saveBrief',{version:read().brief.version,edits:{activityDate:june},confirm:true});
  const synced=await send('reviewFacts',{...payload,briefVersion:read().brief.version,replaceManual:true,authorId:'伪造'});
  assert.equal(synced.state.items[1].versions[2].design.date,june);
  assert.equal(synced.state.factReviews[0].authorId,synced.access.actorId);
  assert.deepEqual(Object.keys(synced.factChanges),[poster.itemId]);
  await send('reopenFinal',{...poster,reason:'改期'});
  assert.ok(read().factChanges[poster.itemId]);
  const copy=read().state.items.at(-1);
  assert.notEqual(copy.id,poster.itemId);
  assert.ok(read().factChanges[copy.id]);
  await send('reviewFacts',{...payload,...poster,briefVersion:read().brief.version},409);
  const updated=await send('reviewFacts',{...payload,itemId:copy.id,version:1,briefVersion:read().brief.version});
  assert.equal(updated.state.items[0].status,'locked');
  assert.equal(updated.state.items[0].versions.at(-1).design.date,may);
  assert.equal(updated.state.items.at(-1).versions[2].design.date,june);
  assert.deepEqual(Object.keys(updated.factChanges),[poster.itemId]);
  assert.deepEqual(updated.effectiveFinalIds,[]);
});

test('校名和项目名变动可保留手改，独立胸牌按学生人数同步，副本不丢失复核标记',async t=>{
  const {send,add,read}=await setup(t);
  const badge=await add('badge',{activity:'湿地小队'});
  await add('poster',{activity:''});
  const after=await send('saveBrief',{version:read().brief.version,edits:{name:'新营地',school:'第二小学',headcount:'139'},confirm:true});
  assert.deepEqual(Object.keys(after.factChanges),[badge.itemId]);
  assert.deepEqual(after.factChanges[badge.itemId].map(c=>c.key),['school','name','headcount']);
  const copy=await send('restoreCopy',badge);
  assert.ok(copy.factChanges[copy.state.items[2].id]);
  const synced=await send('reviewFacts',{...badge,briefVersion:after.brief.version,action:'keep'});
  const item=synced.state.items[0];
  assert.equal(item.quantity,139);
  assert.equal(item.versions.at(-1).design.activity,'湿地小队');
  assert.equal(synced.factChanges[item.id],undefined);
  assert.equal(synced.state.factReviews[0].action,'keep');
});

test('人工改成新活动资料值后再改回原校名，仍按本版实际确认的校名复核',async t=>{
  const {send,add,patch,read}=await setup(t);
  const target=await add('poster');
  await patch({school:'东湖小学'});
  const design={...read().state.items[0].versions[1].design,activity:'东湖小学 · 湿地探索营'};
  await send('saveDraft',{...target,design});
  const next={...target,version:2};
  await send('submitReview',next);
  await send('confirmSchool',{...next,confirmer:'合成代表',confirmedAt:Date.now(),evidence:'合成校方回执'});
  await send('lockFinal',next);
  const after=await patch({school:'阳光小学'});
  assert.deepEqual(after.effectiveFinalIds,[]);
  assert.equal(after.factChanges[target.itemId][0].from,'东湖小学');
});

test('按历史版本恢复胸牌和保留冲突副本，使用原版印量并重新提示复核',async t=>{
  const {send,add,read}=await setup(t);
  const badge=await add('badge');
  const original=read().state.items[0].versions[1];
  const after=await send('saveBrief',{version:read().brief.version,edits:{headcount:'130'},confirm:true});
  const synced=await send('reviewFacts',{...badge,briefVersion:after.brief.version,action:'sync'});
  assert.equal(synced.state.items[0].quantity,130);
  for (const command of ['restoreCopy','copyDraft']) {
    const copy=await send(command,{...badge,design:original.design,expectedActorId:synced.access.actorId});
    const item=copy.state.items.at(-1);
    assert.equal(item.quantity,120);
    assert.equal(item.versions[1].quantity,120);
    assert.equal(copy.factChanges[item.id][0].key,'headcount');
    assert.equal(copy.factChanges[item.id][0].after,'130');
  }
  assert.deepEqual(synced.state.items[0].versions.map(v=>v.quantity),[120,120,130]);
});
