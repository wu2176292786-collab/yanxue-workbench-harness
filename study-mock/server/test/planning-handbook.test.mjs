process.env.NODE_ENV = 'test';
process.env.YX_LOCAL_TRUST_BROWSER = '1';
process.env.TENANT_AUTH_MODE = 'optional';
process.env.TENANT_TOKEN_SECRET = 'test-tenant-secret-0123456789abcdef0123456789';
process.env.AUTH_REQUIRED = 'false';

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHmac, generateKeyPairSync, createHash, sign } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

process.env.YX_DATA_DIR = mkdtempSync(join(tmpdir(), 'yx-handbook-'));

const { buildApp } = await import('../src/app.ts');
const { JsonlProjectStore } = await import('../src/projects/store.ts');
const { JsonlPlanningStore } = await import('../src/planning/store.ts');
const { MemoryAuthStore } = await import('../src/auth/store.ts');
const { LocalStorageDriver } = await import('../src/storage/index.ts');
const { LogSmsSender } = await import('../src/auth/sms.ts');

const SECRET = process.env.TENANT_TOKEN_SECRET;
const b64url = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
function signToken(tenantId,inst='fixture') {
  const now = Math.floor(Date.now() / 1000);
  const head = b64url({ alg: 'HS256', typ: 'JWT' });
  const payload = b64url({ iss: 'yanxue-spawner', aud: 'yanxue-study-backend', sub: tenantId, inst, iat: now, nbf: now, exp: now + 3600, scope: 'study:read study:write' });
  return `${head}.${payload}.${createHmac('sha256', SECRET).update(`${head}.${payload}`).digest('base64url')}`;
}
const A = { authorization: `Bearer ${signToken('t_aaaaaaaaaaaaaaaa')}` };
const B = { authorization: `Bearer ${signToken('t_bbbbbbbbbbbbbbbb')}` };
const AGENT = { ...A, 'x-yx-actor': 'agent' };

async function fresh(seedFile) {
  const dir = mkdtempSync(join(tmpdir(), 'yx-handbook-app-'));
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
  return { app, id, raw, ok, rev: () => rev, setRev: (n) => { rev = n; } };
}

const student = '/handbooks/student';
const teacher = '/handbooks/teacher';
const writeAll = (keys) => Object.fromEntries(keys.map(k => [k, '现场学习 ' + k]));
test('正文隔离、学生字段白名单、敏感信息拒绝和幂等重放', async t => {
  const { app, raw, ok, rev } = await fresh();
  t.after(() => app.close());
  await ok('PATCH','',{requirements:{contact:'张老师',notes:'内部备注',specialCare:'照护信息',budgetPerHead:5000}});
  await ok('PATCH',teacher,{chapters:{staffing:'张老师 13812345678'}});
  const update = { chapters:{intro:'认真观察'}, idempotencyKey:'student-001' };
  const first = await ok('PATCH', student, update);
  const replay = await ok('PATCH', student, {...update,expectedRevision:0});
  assert.equal(first.version, 1);
  assert.equal(replay.replayed, true);
  for (const result of [first,replay,(await raw('GET',student)).json()]) {
    assert.doesNotMatch(JSON.stringify(result), /内部备注|张老师|照护信息|13812345678|budgetPerHead|staffing/);
  }
  assert.equal((await raw('GET',student,undefined,B)).statusCode,404);
  assert.equal((await raw('GET',student+'/render')).statusCode,409);
  for (const content of ['张老师','138-1234-5678','20元/人','供应商：甲','联系人：李','照护信息']) {
    assert.equal((await raw('PATCH',student,{expectedRevision:rev(),chapters:{intro:content}})).statusCode,400);
  }
  assert.equal((await raw('PATCH',student,{expectedRevision:rev(),chapters:{staffing:'x'}})).statusCode,400);
  assert.equal((await raw('PATCH',student,{expectedRevision:rev(),chapters:{intro:'覆盖'}},AGENT)).statusCode,409);
  assert.equal((await raw('PATCH',student,{expectedRevision:0,chapters:{intro:'过期'}})).statusCode,409);
  const snap = (await raw('GET','')).json();
  assert.equal(snap.handbooks.student.count,1);
  assert.doesNotMatch(JSON.stringify(snap.handbooks),/认真观察|13812345678/);
});
test('按受众出件、登记、重试、人工审核；只改一章不影响另一版且旧件不能复审', async t => {
  const { app, raw, ok, rev, id } = await fresh();
  t.after(() => app.close());
  for (const path of [student,teacher]) {
    const keys = (await raw('GET',path)).json().keys;
    await ok('POST', '/ahead', { through: 'handbook' }); // 用户允许助手连续做，这组测试看的不是阶段闸门
    const draft = await ok('PATCH',path,{chapters:writeAll(keys)},AGENT);
    assert.equal(draft.ready,true);
    const view = (await raw('GET', path+'/render')).json();
    assert.equal(view.projectId,id);
    assert.equal(view.version,1);
  }
  const {privateKey,publicKey} = generateKeyPairSync('ed25519');
  process.env.YX_HANDBOOK_STORE_DIR = join(process.env.YX_DATA_DIR,'books');
  process.env.YX_HANDBOOK_PUBLIC_KEYS_FILE = join(process.env.YX_DATA_DIR,'public.json');
  writeFileSync(process.env.YX_HANDBOOK_PUBLIC_KEYS_FILE,JSON.stringify({t_aaaaaaaaaaaaaaaa:{fixture:publicKey.export({format:'pem',type:'spki'})}}));
  const hash = b => createHash('sha256').update(b).digest('hex');
  async function upload(audience,version) {
    const bytes = Buffer.from('PK\x03\x04test-'+audience);
    const name = id+'-'+audience+'-v'+version+'-r'+rev()+'-'+'a'.repeat(32)+'-'+hash(bytes)+'.pptx';
    const path = '/handbooks/'+audience+'/files/v'+version+'-r'+rev()+'-'+'a'.repeat(32)+'/'+hash(bytes)+'.pptx';
    const payload = {content:bytes.toString('base64')};
    const headers = {...A,'x-yx-handbook-signature':sign(null,Buffer.from('yx-book-v1:'+hash(A.authorization)+':'+name),privateKey).toString('base64url')};
    assert.equal((await raw('POST',path,payload)).statusCode,403);
    const other = 'Bearer '+signToken('t_aaaaaaaaaaaaaaaa','other-instance');
    const wrong = sign(null,Buffer.from('yx-book-v1:'+hash(other)+':'+name),privateKey).toString('base64url');
    assert.equal((await raw('POST',path,payload,{authorization:other,'x-yx-handbook-signature':wrong})).statusCode,403);
    assert.equal((await raw('POST',path,{content:'abc'},headers)).statusCode,400);
    assert.equal((await raw('POST',path,payload,headers)).statusCode,200);
    assert.equal((await raw('GET',path,undefined,B)).statusCode,404);
    assert.equal((await raw('GET',path.replace('/'+audience+'/',audience==='student'?'/teacher/':'/student/'))).statusCode,404);
    assert.deepEqual((await raw('GET',path)).rawPayload,bytes);
    return '/study/api/projects/'+id+'/planning'+path;
  }
  const record = {type:'student_handbook',title:'学生手册',inputRevision:rev(),handbookVersion:1};
  for (const url of [undefined,'/study-manual/files/abc/teacher.pdf','https://example.com/abc.pdf','/study-deck/files/other.pptx','/study-manual/files/../test.pdf']) {
    assert.equal((await raw('POST','/artifacts',{expectedRevision:rev(),...record,url})).statusCode >= 400,true);
  }
  const file = {...record,url:await upload('student',1),idempotencyKey:'unique-file-1'};
  assert.equal((await raw('POST','/artifacts',{...record,expectedRevision:rev(),url:file.url.replace('a'.repeat(32),'b'.repeat(32))})).statusCode,404);
  const first = await ok('POST','/artifacts',file);
  const retry = await ok('POST','/artifacts',file);
  assert.equal(retry.artifacts.length,1);
  assert.equal(first.artifact.reviewStatus,'draft');
  const path = '/artifacts/'+first.artifact.artifactId;
  assert.equal((await raw('PATCH',path,{expectedRevision:rev(),reviewStatus:'approved'},AGENT)).statusCode,403);
  const disk = join(process.env.YX_HANDBOOK_STORE_DIR,id+'-student-'+file.url.split('/').slice(-2).join('-'));
  writeFileSync(disk, 'broken fixture');
  assert.equal((await raw('PATCH',path,{expectedRevision:rev(),reviewStatus:'approved'})).statusCode,404);
  assert.equal((await raw('GET',file.url.split('/planning')[1])).statusCode,404);
  writeFileSync(disk,Buffer.from('PK\x03\x04test-student'));
  await ok('PATCH',path,{reviewStatus:'approved'});
  const teacherFile = await ok('POST','/artifacts',{type:'teacher_handbook',title:'教师手册',handbookVersion:1,url:await upload('teacher',1)});
  await ok('PATCH','/artifacts/'+teacherFile.artifact.artifactId,{reviewStatus:'approved'});
  await ok('POST','/stages/handbook/confirm',{});
  const changed = await ok('PATCH',student,{chapters:{intro:'我们一起观察'}});
  assert.equal(changed.version,2);
  const snap = (await raw('GET','')).json();
  assert.equal(snap.artifacts[0].stale,true);
  assert.equal(snap.artifacts[0].reviewStatus,'draft');
  assert.equal(snap.artifacts[1].reviewStatus,'approved');
  assert.equal((await raw('PATCH',path,{expectedRevision:rev(),reviewStatus:'approved'})).statusCode,409);
  assert.equal((await raw('POST','/artifacts',{...record,url:file.url,expectedRevision:rev()})).statusCode,409);
  const v2 = await ok('POST','/artifacts',{...record,inputRevision:rev(),handbookVersion:2,url:await upload('student',2)});
  await ok('PATCH','/artifacts/'+v2.artifact.artifactId,{reviewStatus:'approved'});
  await ok('POST','/stages/handbook/confirm',{});
});
test('上游变更后不能靠改字消除过期标记；必须本人明确核对', async t => {
  const { app, raw, ok, rev } = await fresh();
  t.after(() => app.close());
  const keys = (await raw('GET',student)).json().keys;
  await ok('POST', '/ahead', { through: 'handbook' }); // 用户允许助手连续做，这组测试看的不是阶段闸门
  await ok('PATCH',student,{chapters:writeAll(keys)},AGENT);
  await ok('PATCH','',{requirements:{theme:'自然探索'}});
  const modified = await ok('PATCH',student,{chapters:{intro:'新主题'}});
  assert.equal(modified.chapters.intro.stale,true);
  assert.equal(modified.chapters.tasks.stale,true);
  assert.equal((await raw('GET',student+'/render')).statusCode,409);
  assert.equal((await raw('PATCH',student,{expectedRevision:rev(),keep:keys},AGENT)).statusCode,403);
  const kept = await ok('PATCH',student,{keep:keys});
  assert.equal(kept.ready,true);
  assert.equal((await raw('GET',student+'/render')).statusCode,200);
});
