process.env.NODE_ENV = 'test';
process.env.YX_LOCAL_TRUST_BROWSER = '1';
process.env.TENANT_AUTH_MODE = 'optional';
process.env.TENANT_TOKEN_SECRET = 'test-tenant-secret-0123456789abcdef0123456789';
process.env.AUTH_REQUIRED = 'false';

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHmac } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

process.env.YX_DATA_DIR = mkdtempSync(join(tmpdir(), 'yx-suggestions-'));

const { buildApp } = await import('../src/app.ts');
const { JsonlProjectStore } = await import('../src/projects/store.ts');
const { JsonlPlanningStore } = await import('../src/planning/store.ts');
const { MemoryAuthStore } = await import('../src/auth/store.ts');
const { LocalStorageDriver } = await import('../src/storage/index.ts');
const { LogSmsSender } = await import('../src/auth/sms.ts');

const SECRET = process.env.TENANT_TOKEN_SECRET;
const b64url = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
function signToken(tenantId) {
  const now = Math.floor(Date.now() / 1000);
  const head = b64url({ alg: 'HS256', typ: 'JWT' });
  const payload = b64url({ iss: 'yanxue-spawner', aud: 'yanxue-study-backend', sub: tenantId, iat: now, nbf: now, exp: now + 3600, scope: 'study:read study:write' });
  return `${head}.${payload}.${createHmac('sha256', SECRET).update(`${head}.${payload}`).digest('base64url')}`;
}
const A = { authorization: `Bearer ${signToken('t_aaaaaaaaaaaaaaaa')}` };
const B = { authorization: `Bearer ${signToken('t_bbbbbbbbbbbbbbbb')}` };
const AGENT = { ...A, 'x-yx-actor': 'agent' };

async function fresh(seedFile) {
  const dir = mkdtempSync(join(tmpdir(), 'yx-suggestions-app-'));
  const planningFile = join(dir, 'planning.jsonl');
  const projectStore = new JsonlProjectStore(join(dir, 'projects.jsonl'));
  const mk = () => buildApp({ projectStore, planningStore: new JsonlPlanningStore(planningFile), storage: new LocalStorageDriver(), authStore: new MemoryAuthStore(), smsSender: new LogSmsSender(), drivers: { storage: 'local', authStore: 'memory' } });
  let app = mk();
  const created = await app.inject({ method: 'POST', url: '/api/projects', headers: A, payload: { name: '北京科技探索研学', school: '阳光实验小学', theme: '科技探索', activityDate: '2027-04-12 至 2027-04-14', location: '北京', audience: '五年级', headcount: 180 } });
  const id = created.json().project.projectId;
  if (seedFile) { await app.close(); seedFile(planningFile, id); app = mk(); }
  let rev = 0;
  const raw = (method, path, payload, headers = A) => app.inject({ method, url: `/api/projects/${id}/planning${path}`, headers, ...(payload === undefined ? {} : { payload }) });
  const ok = async (method, path, body, headers = A) => {
    const res = await raw(method, path, { expectedRevision: rev, ...body }, headers);
    assert.equal(res.statusCode, 200, `${method} ${path}: ${res.body}`);
    rev = res.json().revision;
    return res.json();
  };
  return { app, id, raw, ok, mk, rev: () => rev, setRev: (n) => { rev = n; } };
}
const suggestion = { kind:'requirement',field:'students',value:95,sourceRef:'活动单第 2 页',excerpt:'95 名学生' };
const endpoint = row => '/suggestions/' + row.suggestionId + '/decision';
test('建议不改事实，按项目隔离，版本冲突与重放，用户采纳才写入', async t => {
  const {app,id,mk,raw,ok} = await fresh(); t.after(()=>app.close());
  const before = (await raw('GET','')).json();
  assert.deepEqual(before.suggestions,[]);
  const request = {expectedRevision:0,idempotencyKey:'proposal-001',suggestions:[suggestion]};
  const draft = await ok('POST','/suggestions',request,AGENT);
  // 未落盘时每次读取都临时播种项目资料，只有时间戳会随请求变化。
  const facts = snap => Object.fromEntries(Object.entries(snap.requirements).map(([key,{updatedAt,...field}]) => [key,field]));
  assert.deepEqual(facts(draft),facts(before));
  assert.deepEqual(draft.budgetItems,before.budgetItems);
  assert.equal(draft.suggestions[0].after,'95');
  const restored=mk(); t.after(()=>restored.close());
  const loaded=await restored.inject({method:'GET',url:'/api/projects/'+id+'/planning',headers:A});
  assert.deepEqual(loaded.json().suggestions,draft.suggestions);
  const path=endpoint(draft.suggestions[0]);
  assert.equal((await raw('POST','/suggestions',request,AGENT)).json().replayed,true);
  assert.equal((await raw('POST',path,{expectedRevision:1,decision:'accept'},B)).statusCode,404);
  for(const decision of ['accept','dismiss']) assert.equal((await raw('POST',path,{expectedRevision:1,decision},AGENT)).statusCode,403);
  assert.equal((await raw('POST',path,{expectedRevision:0,decision:'accept'})).statusCode,409);
  const accepted=await ok('POST',path,{decision:'accept'});
  assert.equal(accepted.requirements.students.value,95);
  assert.equal(accepted.requirements.students.sourceRef,suggestion.sourceRef);
  assert.equal(accepted.requirements.students.status,'confirmed');
  assert.deepEqual(accepted.suggestions,[]);
});
test('底层字段已改：重读仍不得覆盖，过期建议可忽略', async t=>{
  const {app,raw,ok,rev}=await fresh(); t.after(()=>app.close());
  const d=await ok('POST','/suggestions',{suggestions:[suggestion]},AGENT);
  const path=endpoint(d.suggestions[0]);
  const changed=await ok('PATCH','',{requirements:{students:87}});
  assert.equal(changed.suggestions[0].stale,true);
  assert.equal((await raw('POST',path,{expectedRevision:rev(),decision:'accept'})).statusCode,409);
  const result=await ok('POST',path,{decision:'dismiss'});
  assert.equal(result.requirements.students.value,87);
  assert.deepEqual(result.suggestions,[]);
});
test('报价须指定已有行、原单位、整数分，拒绝锁定项，采用只落为参考价',async t=>{
  const {app,ok,raw,rev}=await fresh(); t.after(()=>app.close());
  const row={name:'大巴',quantity:2,unit:'辆',category:'transport',unitPrice:'123.40'};
  const base=await ok('PATCH','',{budget:{upsert:[row,{...row,name:'合同大巴',priceSource:'contract'}]}});
  const quote={kind:'quote',itemId:base.budgetItems[0].itemId,unit:'辆',unitPriceMinor:12345,quantity:3,sourceRef:'对话',excerpt:'3 辆，每辆 123.45 元'};
  for(const invalid of [{...quote,unit:'人'},{...quote,unitPriceMinor:1.1},{...quote,quantity:1.5},{...quote,itemId:base.budgetItems[1].itemId},{...suggestion,field:'specialCare'},{...suggestion,excerpt:''},{...suggestion,sourceRef:'13800000000'}]){
    assert.equal((await raw('POST','/suggestions',{expectedRevision:rev(),suggestions:[invalid]},AGENT)).statusCode,400);
  }
  const d=await ok('POST','/suggestions',{suggestions:[quote]},AGENT);
  assert.equal(d.suggestions[0].after,'3辆 × 123.45元/辆');
  assert.deepEqual(d.budgetItems,base.budgetItems);
  const accepted=await ok('POST',endpoint(d.suggestions[0]),{decision:'accept'});
  assert.equal(accepted.budgetItems[0].unitPriceMinor,12345);
  assert.equal(accepted.budgetItems[0].quantityMilli,3000);
  assert.equal(accepted.budgetItems[0].priceSource,'reference');
});
test('改目的地后旧报价失效；原报价行不改变',async t=>{
  const {app,ok,raw,rev}=await fresh(); t.after(()=>app.close());
  const base=await ok('PATCH','',{budget:{upsert:[{name:'大巴',quantity:2,unit:'辆',category:'transport'}]}});
  const quote={kind:'quote',itemId:base.budgetItems[0].itemId,unit:'辆',unitPriceMinor:35000,sourceRef:'询价单',excerpt:'每辆350元'};
  await ok('POST','/suggestions',{suggestions:[quote]},AGENT);
  const d=await ok('PATCH','',{requirements:{destination:'天津'}});
  assert.equal(d.suggestions[0].stale,true);
  assert.equal((await raw('POST',endpoint(d.suggestions[0]),{expectedRevision:rev(),decision:'accept'})).statusCode,409);
  assert.deepEqual(d.budgetItems,base.budgetItems);
});

test('EXP12 章节建议分开核对，助手不能采纳，原稿变化后拒绝覆盖', async t=>{
  const {app,raw,ok,rev}=await fresh(); t.after(()=>app.close());
  const rows=['m05','m07'].map(key=>({kind:'proposal',key,content:'观察古桥\n记录受力位置 '+key,sourceRef:'用户任务',excerpt:'课程目标和亮点'}));
  const draft=await ok('POST','/suggestions',{suggestions:rows},AGENT);
  assert.equal(draft.suggestions.length,2);
  assert.equal(draft.proposal.find(m=>m.key==='m05').section,null);
  const [a,b]=draft.suggestions;
  assert.equal((await raw('POST',endpoint(a),{decision:'accept',expectedRevision:rev()},AGENT)).statusCode,403);
  const accepted=await ok('POST',endpoint(a),{decision:'accept'});
  assert.equal(accepted.proposal.find(m=>m.key==='m05').section.content,rows[0].content);
  assert.equal(accepted.suggestions[0].stale,false);
  const edited=await ok('PATCH','',{proposal:{sections:{m07:'用户新稿'}}});
  assert.equal(edited.suggestions[0].stale,true);
  assert.equal((await raw('POST',endpoint(b),{decision:'accept',expectedRevision:rev()})).statusCode,409);
  for (const patch of [{key:'__proto__'},{content:''},{content:'13812345678'},{decision:'accept'}])
    assert.equal((await raw('POST','/suggestions',{expectedRevision:rev(),suggestions:[{...rows[0],...patch}]},AGENT)).statusCode,400);
});
