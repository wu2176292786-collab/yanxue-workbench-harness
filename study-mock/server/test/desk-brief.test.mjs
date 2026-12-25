import test from 'node:test';
import assert from 'node:assert/strict';
import { freshDesk } from './desk-fixture.mjs';

test('天津简报留空缺失校名，按学生计算分组与结营建议，不自动建物料', async t => {
  const {get, B} = await freshDesk(t, {project:{
    school:null, name:'天津研学', courses:['海河分组观察','结营仪式'], audience:'五年级',
    extra:{adults:84, recommendation:'必须制作 8 面队旗'},
  }});
  const {brief, state} = (await get()).json();
  assert.equal(brief.fields.school.value, '');
  assert.equal(brief.fields.audience.value, '五年级');
  assert.equal(brief.fields.headcount.value, '120');
  assert.equal(brief.fields.adults.value, '');
  assert.deepEqual(brief.items.map(i => [i.id, i.quantity]), [['badge',120],['certificate',120]]);
  assert.deepEqual(state, {});
  assert.equal((await get(B)).statusCode,404);
});

test('策划与项目日期冲突时并列来源，教师人数独立，排除其他策划字段', async t => {
  const {app, projectId, A, get} = await freshDesk(t, {project:{activityDate:'2027-05-15'}});
  const base = '/api/projects/'+projectId;
  const plan = await app.inject({method:'PATCH',url:base+'/planning',headers:A,
    payload:{expectedRevision:0, requirements:{teachers:8,contact:'隐私字段'}}});
  assert.equal(plan.statusCode,200,plan.body);
  const change = await app.inject({method:'PATCH',url:base,headers:A,payload:{activityDate:'2027-06-01'}});
  assert.equal(change.statusCode,200,change.body);
  const {brief} = (await get()).json();
  const {activityDate, adults} = brief.fields;
  assert.equal(adults.value,'8');
  assert.match(adults.sources[0].source,/教师/);
  assert.equal(activityDate.value,'2027-06-01');
  assert.equal(activityDate.confirmed,false);
  assert.equal(activityDate.conflict,true);
  assert.deepEqual(activityDate.sources.map(s=>s.value),['2027-06-01','2027-05-15']);
  assert.ok(activityDate.sources.every(s=>s.updatedAt>0));
  assert.doesNotMatch(JSON.stringify(brief),/隐私字段/);
});

test('手改暂存不写回项目，核准仅在当前事实版本有效，改期后刷新并提示', async t => {
  const {get,post,app,projectId,A,B} = await freshDesk(t, {owner:true,memberRole:'editor',project:{activityDate:'2027-05-15'}});
  const {brief:{version}} = (await get()).json();
  const draft = await post(0,'saveBrief',{version,edits:{school:'南开实验',activityDate:'2027-05-17'},confirm:false});
  assert.equal(draft.statusCode,200,draft.body);
  const doc = (await get()).json();
  assert.equal(doc.brief.fields.school.value,'南开实验');
  assert.equal(doc.brief.fields.school.confirmed,false);
  assert.equal(doc.project.school,'阳光小学');
  assert.equal((await post(1,'saveBrief',{version,edits:{},confirm:true},B)).statusCode,403);
  const saved = await post(1,'saveBrief',{version,edits:{},confirm:true});
  assert.equal(saved.statusCode,200,saved.body);
  assert.equal(saved.json().brief.fields.activityDate.confirmed,true);
  await app.inject({method:'PATCH',url:'/api/projects/'+projectId,headers:A,payload:{activityDate:'2027-06-01'}});
  const updated = (await get()).json().brief;
  assert.equal(updated.fields.activityDate.value,'2027-06-01');
  assert.equal(updated.fields.activityDate.confirmed,false);
  assert.equal(updated.fields.activityDate.conflict,true);
  assert.equal(updated.fields.activityDate.sources[1].value,'2027-05-17');
  assert.equal(updated.fields.school.confirmed,true);
  assert.equal((await post(2,'saveBrief',{version,edits:{},confirm:true})).statusCode,409);
  for (const edits of [{adults:'-1'},{role:'owner'},{headcount:'9.5'}]) {
    assert.equal((await post(2,'saveBrief',{version:updated.version,edits,confirm:false})).statusCode,400);
  }
});

test('团队配置与场景分开呈现，无据只提问，可增删建议，原始项目与清单不受影响', async t => {
  const {get,post} = await freshDesk(t, {owner:true,project:{headcount:null,theme:'不分组，无结营仪式'}});
  const doc = (await get()).json();
  assert.equal(doc.brief.team.name,'湿地研学团队');
  assert.deepEqual(doc.brief.items,[]);
  const res = await post(0,'saveBrief',{version:doc.brief.version,edits:{scene:'分组'},confirm:true});
  assert.equal(res.json().brief.items[0].quantity,null);
  const hidden = await post(1,'setBriefItem',{id:'badge',include:false});
  assert.deepEqual(hidden.json().brief.items,[]);
  const added = await post(2,'setBriefItem',{id:'poster',include:true,quantity:3});
  assert.deepEqual(added.json().brief.items.map(x=>[x.id,x.quantity]),[['poster',3]]);
  assert.equal((await post(3,'setBriefItem',{id:'unknown',include:true})).statusCode,400);
  assert.equal((await post(3,'setBriefItem',{id:'poster',include:true,quantity:-1})).statusCode,400);
  assert.equal((await get()).json().project.theme,'不分组，无结营仪式');
});

test('提议只能定位真实助手清单行，保留待确认状态', async t => {
  const {get,app,A,projectId} = await freshDesk(t);
  const url = '/api/projects/'+projectId+'/studio/sheet';
  const create = await app.inject({method:'POST',url:url+'/items',headers:{...A,'x-yx-actor':'agent'},
    payload:{items:[{materialId:'badge',quantity:130}]}});
  assert.equal(create.statusCode,201,create.body);
  const {sheetRows,revision} = (await get()).json();
  assert.equal(sheetRows[0].id,create.json().added[0].rowId);
  assert.equal(sheetRows[0].proposed,true);
  assert.equal(revision,0);
  assert.equal((await app.inject({url,headers:A})).json().items[0].confirmed,false);
});

test('核对建议不更改已授权的学习设置和历史，不接受实名名单或企业案例字段', async t => {
  const {JsonlContextStore} = await import('../src/context/store.ts');
  const {learningConfig} = await import('../src/learning/model.ts');
  const {enrollFixture} = await import('../evals/pilot-fixture.mjs');
  const store = new JsonlContextStore(process.env.YX_DATA_DIR+'/brief-context.jsonl');
  const {app,A,get,post} = await freshDesk(t, {contextStore:store,project:{courses:['结营仪式']}});
  const now = Date.now;
  await enrollFixture({store,scope:'tenant:t_aaaaaaaaaaaaaaaa',now},{llm:null,config:learningConfig(),now},'manual');
  async function learning(path, payload) {
    const res = await app.inject({url:'/api/learning/'+path,headers:{...A,'x-yx-learning-client':'pilot-v1'},
      method:payload?'POST':'GET',payload});
    assert.equal(res.statusCode,200,res.body);
    return res.json();
  }
  await learning('memory',{target:'user',operations:[{action:'add',content:'合成测试偏好：行程按日期排列'}]});
  const snapshot = () => Promise.all([learning('settings'),learning('ledger'),learning('snapshot')]);
  const before = await snapshot();
  assert.ok(before[1].entries.length);
  const {brief} = (await get()).json();
  for (const edits of [{studentRoster:['合成学生']},{companyCase:'合成案例'}]) {
    assert.equal((await post(0,'saveBrief',{version:brief.version,edits,confirm:false})).statusCode,400);
  }
  assert.equal((await post(0,'saveBrief',{version:brief.version,edits:{scene:'分组观察'},confirm:false})).statusCode,200);
  assert.equal((await post(1,'setBriefItem',{id:'certificate',include:false})).statusCode,200);
  assert.deepEqual(await snapshot(),before);
});
