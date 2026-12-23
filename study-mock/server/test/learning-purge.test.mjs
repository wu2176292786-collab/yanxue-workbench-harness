/** 仅使用临时 JSONL 和 YX_TEST_DATABASE_URL 中的临时 schema。 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { JsonlContextStore, PostgresContextStore } from '../src/context/store.ts';
import { DIRECTORY } from '../src/learning/identity.ts';
import { rollbackEntry } from '../src/learning/ledger.ts';
import { readSettings, setEnabled } from '../src/learning/settings.ts';
import { confirmPurge, hasPendingPurge, listPurgeReceipts, previewPurge, purgeAccount, purgeStatus, relatedSharedScope, replayPurgeReceipt, resumePurge, sweepLearning } from '../src/learning/purge.ts';

const now = Date.UTC(2026, 11, 21);
const day = 86_400_000;
const secret = '仅在本次测试内出现的旧资料';
const other = 'tenant:aa';
const shared = 'learning:shared/tenant%3Aa';
const ctx = store => ({store, scope:'tenant:a', principal:'tenant:a', actor:'user', origin:'user', now:() => now});
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'learning-purge-'));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  const file = join(dir, 'context.jsonl');
  const c = ctx(new JsonlContextStore(file));
  return {c, file, restart: () => ctx(new JsonlContextStore(file))};
}
const seed = async (c, kind, id, data, scope = c.scope) => assert.equal(await c.store.put(scope, kind, id, data, 0), 1);
const read = async (c, kind, id, scope = c.scope) => (await c.store.get(scope, kind, id))?.record;
const queue = (c, jobId, scope = c.scope) => seed(c, 'learning_queue', scope+'|'+jobId, {scope,jobId}, DIRECTORY);
const confirm = (p, scope = 'personal') => ({scope,previewId:p.previewId,confirm:true,requestId:randomUUID()});
const remember = (c, text = secret) => seed(c, 'learning_memory', 'user', {target:'user',entries:[text, '第二条']});
const setConsent = c => seed(c, 'learning_consent', 'consent', {mode:'auto',version:2});

async function full(c) {
  await remember(c);
  await setConsent(c);
  await seed(c,'learning_receipt','consent:abc',{actor:secret});
  await seed(c,'learning_method','method-key',{name:'method-name',state:'archived',body:secret,files:[{content:secret}]});
  await seed(c,'learning_ledger','old',{summary:secret,before:{body:secret},after:null});
  await seed(c,'learning_candidate','op',{content:secret,expiresAt:now+day});
  await seed(c,'learning_event','call',{type:'call',job:'rv1'});
  await seed(c,'learning_review','rv1',{status:'running',digest:secret,reviewToken:'token',createdAt:now});
  await seed(c,'learning_review','rv2',{status:'done',lines:[secret],notified:false,createdAt:now});
  await queue(c,'rv1');
  await queue(c,'orphan');
}

test('个人清除按存储键覆盖正文、原文、撤销链、通知和孤儿指针，重启后只保留最小回执和冻结设置', async t => {
  const {c,file,restart} = fixture(t);
  await full(c);
  for (const scope of [other,shared]) {
    await remember({...c,scope}, '其他库');
    await queue(c,'rv1',scope);
  }
  const keep = [['learning_policy','policy'],['learning_member','member'],['learning_receipt','admin:consent'],
    ['reference','document'],['chunks','document'],['profile','profile'],['learning_member',c.principal,DIRECTORY]];
  for (const [kind,id,scope] of keep) await seed(c,kind,id,{keep:true},scope);
  const p = await previewPurge(c,'personal');
  assert.deepEqual(p.counts,{memory:2,methods:1,files:1,reviews:2,digests:1,notices:1,ledger:1,queue:2,candidates:1,events:1,consent:1,receipts:1});
  const body = confirm(p);
  const result = await confirmPurge(c,body);
  assert.deepEqual(result,{id:result.id,status:'completed',counts:p.counts});
  const after = restart();
  assert.deepEqual(await purgeStatus(after,result.id),result);
  assert.deepEqual((await after.store.list(c.scope,'learning_purge')).map(r=>r.record),[result]);
  assert.doesNotMatch(readFileSync(file,'utf8'),new RegExp(secret));
  assert.equal((await readSettings(after)).enabled,false);
  assert.ok((await readSettings(after)).epoch > 0);
  for (const k of ['memory','method','ledger','review','candidate','consent','event']) assert.deepEqual(await after.store.list(c.scope,'learning_'+k),[]);
  assert.equal(await read(after,'learning_receipt','consent:abc'),undefined);
  await assert.rejects(rollbackEntry(after,'old'),{code:'ledger_not_found'});
  for (const [kind,id,scope] of keep) assert.deepEqual(await read(after,kind,id,scope),{keep:true});
  for (const scope of [other,shared]) assert.equal((await read(after,'learning_memory','user',scope)).entries[0],'其他库');
  assert.deepEqual((await after.store.entries(DIRECTORY,'learning_queue')).map(r=>r.record.scope).sort(),[other,shared].sort());
  await assert.rejects(purgeStatus({...after,scope:other},result.id),{code:'purge_not_found'});
  await assert.rejects(purgeStatus(after,p.previewId),{code:'purge_not_found'});
});

test('预览要求主体、存储地址、范围、确认、请求编号和有效期全部匹配，不能借用他人预览',async t=>{
  const {c} = fixture(t);
  const org = {...c,scope:shared};
  await remember(org);
  const p = await previewPurge(org,'shared');
  const body = confirm(p,'shared');
  await assert.rejects(previewPurge({...org,principal:undefined},'shared'),{code:'forbidden'});
  await assert.rejects(confirmPurge({...org,principal:other},body),{code:'purge_not_found'});
  await assert.rejects(confirmPurge(c,body),{code:'purge_not_found'});
  await assert.rejects(confirmPurge(org,{...body,scope:'personal'}),{code:'purge_not_found'});
  for (const patch of [{scope:'both'},{confirm:1},{confirm:false},{requestId:''},{previewId:7}]) {
    await assert.rejects(confirmPurge(org,{...body,...patch}),{code:'invalid_args'});
  }
  const late = {...org,now:()=>p.expiresAt};
  await assert.rejects(confirmPurge(late,body),{code:'purge_expired'});
  await sweepLearning(late);
  assert.equal(await read(org,'learning_purge',p.previewId),undefined);
  assert.equal((await readSettings(org)).enabled,true);
  assert.equal((await read(org,'learning_memory','user')).entries[0],secret);
});

test('行数不变的改写、重建、设置版本或队列变化都需再预览，其他范围的修改不干扰',async t=>{
  const {c} = fixture(t);
  await remember(c);
  for (const change of [
    () => c.store.put(c.scope,'learning_memory','user',{entries:['新','值']},1),
    async () => {await c.store.delete(c.scope,'learning_memory','user');await remember(c,'重建');},
    () => setEnabled(c,false), () => queue(c,'orphan'),
  ]) {
    const body = confirm(await previewPurge(c,'personal'));
    await change();
    await assert.rejects(confirmPurge(c,body),{code:'purge_conflict'});
    assert.ok(await read(c,'learning_memory','user'));
  }
  const before = await readSettings(c);
  const body = confirm(await previewPurge(c,'personal'));
  await queue(c,'orphan',other);
  assert.equal((await confirmPurge(c,body)).status,'completed');
  assert.equal((await readSettings(c)).epoch,before.epoch+1);
});

test('外层事务中先冻结，进程重启后续清。重复确认、改绑请求和延迟重试不会清除新授权后的数据',async t=>{
  const {c,restart} = fixture(t);
  await full(c);
  const body = confirm(await previewPurge(c,'personal'));
  const pending = await c.store.transaction('org',()=>confirmPurge(c,body,{defer:true}),[c.scope,relatedSharedScope(c.scope)]);
  assert.equal(pending.status,'pending');
  const after = restart();
  assert.equal(await hasPendingPurge(after),true);
  assert.equal((await readSettings(after)).enabled,false);
  assert.equal(await read(after,'learning_consent','consent'),undefined);
  assert.ok(await read(after,'learning_review','rv1'));
  await assert.rejects(previewPurge(after,'personal'),{code:'purge_conflict'});
  await sweepLearning({...after,principal:undefined});
  const done = await purgeStatus(after,pending.id);
  assert.equal(done.status,'completed');
  assert.equal(await hasPendingPurge(after),false);
  assert.equal(await read(after,'learning_memory','user'),undefined);
  await setEnabled(after,true);
  await setConsent(after);
  await remember(after,'重新授权后的数据');
  const epoch = (await readSettings(after)).epoch;
  assert.deepEqual(await confirmPurge(after,body),done);
  assert.deepEqual(await resumePurge(after,done.id),done);
  await assert.rejects(confirmPurge(after,{...body,requestId:'another'}),{code:'purge_not_found'});
  await assert.rejects(confirmPurge(after,{...body,previewId:(await previewPurge(after,'personal')).previewId}),{code:'purge_conflict'});
  await sweepLearning(after);
  assert.equal((await readSettings(after)).epoch,epoch);
  assert.equal((await read(after,'learning_memory','user')).entries[0],'重新授权后的数据');
  assert.ok(await read(after,'learning_consent','consent'));
});

test('冻结失败整批回滚，擦除异常或漏删可从原回执重试，无异常正文落盘',async t=>{
  const {c,restart,file} = fixture(t);
  await full(c);
  const body = confirm(await previewPurge(c,'personal'));
  const remove = c.store.delete.bind(c.store);
  c.store.delete = (...args) => {
    if (args[1] === 'learning_consent') throw new Error('冻结中断');
    return remove(...args);
  };
  await assert.rejects(confirmPurge(c,body),/冻结中断/);
  assert.equal((await readSettings(c)).enabled,true);
  assert.ok(await read(c,'learning_consent','consent'));
  c.store.delete = (...args) => {
    if (args[1] === 'learning_ledger') throw new Error('敏感错误正文');
    return remove(...args);
  };
  const failed = await confirmPurge(c,body);
  assert.equal(failed.status,'failed');
  assert.doesNotMatch(readFileSync(file,'utf8'),/敏感错误正文/);
  assert.ok(await read(c,'learning_memory','user'));
  assert.equal((await readSettings(c)).enabled,false);
  const epoch = (await readSettings(c)).epoch;
  c.store.delete = (...args) => args[1] === 'learning_memory' ? undefined : remove(...args);
  assert.deepEqual(await confirmPurge(c,body),failed);
  const after = restart();
  assert.deepEqual(await purgeStatus(after,failed.id),failed);
  assert.deepEqual(await confirmPurge(after,body),{...failed,status:'completed'});
  assert.equal((await readSettings(after)).epoch,epoch);
  assert.doesNotMatch(readFileSync(file,'utf8'),new RegExp(secret));
});

test('账号退出压缩失败后只重试压缩，完成前回执不得报成功，长 epoch 的路径仍小于 100 字符',async t=>{
  const {c,file,restart} = fixture(t);
  await remember(c);
  await seed(c,'learning_settings','settings',{enabled:true,epoch:Number.MAX_SAFE_INTEGER-2});
  c.store.compact = () => {throw new Error('压缩中断');};
  const failed = await purgeAccount(c,'exit');
  assert.equal(failed.status,'failed');
  assert.equal(failed.id.length,88);
  assert.match(failed.id,/^[a-zA-Z0-9_-]+$/);
  assert.equal(await read(c,'learning_memory','user'),undefined);
  assert.match(readFileSync(file,'utf8'),new RegExp(secret));
  const after = restart();
  after.store.delete = () => assert.fail('擦除已提交，不应重删');
  const done = await purgeAccount(after,'exit');
  assert.deepEqual(done,{...failed,status:'completed'});
  assert.equal((await readSettings(after)).epoch,Number.MAX_SAFE_INTEGER);
  assert.doesNotMatch(readFileSync(file,'utf8'),new RegExp(secret));
  assert.deepEqual(await purgeAccount(after,'exit'),done);
});

test('恢复旧备份先重放外存回执，恢复到清除时的 epoch，重放不跨库且不误删后续重新授权的内容',async t=>{
  const {c,file} = fixture(t);
  await full(c);
  await remember({...c,scope:shared},'其他资料');
  await seed(c,'learning_policy','policy',{revision:4});
  const backup = file+'.bak';
  copyFileSync(file,backup);
  await setEnabled(c,false);
  await setEnabled(c,true);
  const body = confirm(await previewPurge(c,'personal'));
  const saved = await confirmPurge(c,body);
  await previewPurge(c,'personal');
  assert.deepEqual(await listPurgeReceipts(c),[saved]);
  const epoch = (await readSettings(c)).epoch;
  const restored = ctx(new JsonlContextStore(backup));
  assert.equal((await read(restored,'learning_review','rv1')).digest,secret);
  await assert.rejects(replayPurgeReceipt({...restored,scope:shared},saved),{code:'purge_not_found'});
  await assert.rejects(replayPurgeReceipt(restored,{...saved,counts:{...saved.counts,secret}}),{code:'purge_conflict'});
  await assert.rejects(replayPurgeReceipt(restored,{...saved,id:saved.id+'a'}),{code:'purge_conflict'});
  assert.deepEqual(await replayPurgeReceipt(restored,saved),saved);
  const reboot = ctx(new JsonlContextStore(backup));
  assert.doesNotMatch(readFileSync(backup,'utf8'),new RegExp(secret));
  assert.equal((await readSettings(reboot)).epoch,epoch);
  assert.equal((await readSettings(reboot)).enabled,false);
  assert.equal(await read(reboot,'learning_consent','consent'),undefined);
  assert.deepEqual(await reboot.store.list(DIRECTORY,'learning_queue'),[]);
  assert.equal((await read(reboot,'learning_policy','policy')).revision,4);
  assert.equal((await read(reboot,'learning_memory','user',shared)).entries[0],'其他资料');
  await assert.rejects(rollbackEntry(reboot,'old'),{code:'ledger_not_found'});
  assert.deepEqual(await confirmPurge(reboot,body),saved);
  await setConsent(reboot);
  await setEnabled(reboot,true);
  await remember(reboot,'新的偏好');
  assert.deepEqual(await replayPurgeReceipt(reboot,saved),saved);
  assert.equal((await read(reboot,'learning_memory','user')).entries[0],'新的偏好');
  assert.equal((await readSettings(reboot)).enabled,true);
});

test('独立清扫到期候选、旧版/过期任务、已完成摘要、孤儿指针，保留有效任务、通知和其他作用域',async t=>{
  const {c,file,restart} = fixture(t);
  await seed(c,'learning_candidate','expired',{content:secret,expiresAt:now});
  await seed(c,'learning_candidate','keep',{content:'保留',expiresAt:now+1});
  await seed(c,'learning_candidate','foreign',{expiresAt:now},other);
  const base = {reviewToken:'v1',status:'queued',createdAt:now};
  const cases = {
    legacy:{reviewToken:undefined}, oldRunning:{status:'running',reviewToken:undefined}, oldDone:{status:'done',reviewToken:''},
    expired:{expiresAt:now}, old:{createdAt:now-30*day,status:'failed'}, stale:{settingsEpoch:1},
    done:{status:'done',lines:['通知'],notified:false}, failed:{status:'failed'}, superseded:{status:'superseded'},
    waiting:{digest:'排队摘要'}, active:{status:'running',digest:'正在执行'},
  };
  for (const [id,patch] of Object.entries(cases)) {
    await seed(c,'learning_review',id,{...base,digest:secret,loadedMethods:['方法'],...patch});
    await queue(c,id);
  }
  await queue(c,'orphan');
  await queue(c,'legacy',other);
  await sweepLearning(c);
  const after = restart();
  assert.doesNotMatch(readFileSync(file,'utf8'),new RegExp(secret));
  assert.equal(await read(after,'learning_candidate','expired'),undefined);
  assert.ok(await read(after,'learning_candidate','keep'));
  assert.ok(await read(after,'learning_candidate','foreign',other));
  for (const id of ['legacy','oldRunning','oldDone','expired','old','stale']) assert.equal(await read(after,'learning_review',id),undefined);
  for (const id of ['done','failed','superseded']) {
    const job = await read(after,'learning_review',id);
    assert.equal(job.digest,'');
    assert.deepEqual(job.loadedMethods,[]);
  }
  assert.deepEqual((await read(after,'learning_review','done')).lines,['通知']);
  assert.equal((await read(after,'learning_review','active')).digest,'正在执行');
  assert.equal((await read(after,'learning_review','waiting')).digest,'排队摘要');
  const pointers = await after.store.entries(DIRECTORY,'learning_queue');
  assert.deepEqual(pointers.map(r=>r.id).sort(),[c.scope+'|active',c.scope+'|waiting',other+'|legacy'].sort());
  const contents = readFileSync(file,'utf8');
  await sweepLearning(after);
  assert.equal(readFileSync(file,'utf8'),contents);
});

test('定时清扫的删除回滚和压缩中断可重试，只有压缩失败时重启也能清掉原文',async t=>{
  const {c,file,restart} = fixture(t);
  await seed(c,'learning_candidate','old',{expiresAt:now,content:secret});
  await seed(c,'learning_review','old',{status:'queued',digest:secret});
  const remove = c.store.delete.bind(c.store);
  c.store.delete = (...args) => {
    if (args[1] === 'learning_review') throw new Error('中断');
    return remove(...args);
  };
  await assert.rejects(sweepLearning(c),/中断/);
  assert.ok(await read(c,'learning_candidate','old'));
  c.store.delete = remove;
  c.store.compact = () => {throw new Error('压缩失败');};
  await assert.rejects(sweepLearning(c),/压缩失败/);
  assert.equal(await read(c,'learning_candidate','old'),undefined);
  assert.equal(await hasPendingPurge(c),false);
  assert.match(readFileSync(file,'utf8'),new RegExp(secret));
  await sweepLearning(restart());
  assert.doesNotMatch(readFileSync(file,'utf8'),new RegExp(secret));
  assert.deepEqual(await restart().store.list(c.scope,'learning_purge'),[]);
});

test('PostgreSQL 跨连接并发确认，实际 SQL 失败后冻结和回执可见，另一个连接续清', {skip: !process.env.YX_TEST_DATABASE_URL}, async t=>{
  const {createPool} = await import('../src/db/pool.ts');
  const schema = 'purge_' + randomUUID().replaceAll('-','');
  const pool = createPool(process.env.YX_TEST_DATABASE_URL,{options:'-c search_path='+schema});
  t.after(async()=>{
    try { await pool.query('DROP SCHEMA IF EXISTS '+schema+' CASCADE'); }
    finally { await pool.end(); }
  });
  await pool.query('CREATE SCHEMA '+schema);
  await pool.query(readFileSync(new URL('../migrations/015_context_hub.sql',import.meta.url),'utf8'));
  const a = ctx(new PostgresContextStore(pool));
  const b = ctx(new PostgresContextStore(pool));
  await full(a);
  await proposal(a,shared,'mine',a.principal,'deferred');
  await proposal(a,shared,'theirs',other,'pending','其他成员');
  const preview = await previewPurge(a,'personal');
  assert.equal(preview.counts.candidates,2);
  const body = confirm(preview);
  await pool.query("ALTER TABLE context_entities ADD CONSTRAINT simulate_error CHECK (record->>'erased' IS DISTINCT FROM 'true')");
  const failures = await Promise.all([confirmPurge(a,body),confirmPurge(b,body)]);
  assert.equal(failures[0].status,'failed');
  assert.deepEqual(failures[1],failures[0]);
  assert.equal((await readSettings(b)).enabled,false);
  assert.equal((await readSettings(b)).epoch,2);
  assert.equal(await read(b,'learning_consent','consent'),undefined);
  assert.ok(await read(b,'learning_memory','user'));
  assert.ok(await candidate(b,shared,'mine'));
  await pool.query('ALTER TABLE context_entities DROP CONSTRAINT simulate_error');
  await Promise.all([sweepLearning(b),confirmPurge(a,body)]);
  assert.deepEqual(await purgeStatus(b,failures[0].id),{...failures[0],status:'completed'});
  assert.equal((await readSettings(b)).epoch,2);
  assert.deepEqual(await a.store.list(DIRECTORY,'learning_queue'),[]);
  assert.equal(await read(a,'learning_memory','user'),undefined);
  assert.equal(await candidate(b,shared,'mine'),undefined);
  assert.ok(await candidate(b,shared,'theirs'));
  assert.equal((await b.store.list(a.scope,'learning_purge')).length,1);
});

test('账号退出与本人清除并发，不阻塞撤权，两个请求各自幂等且只冻结一次',async t=>{
  const {c,restart} = fixture(t);
  await full(c);
  const daily = {day:'2026-12-21',count:13};
  await seed(c,'learning_settings','settings',{enabled:true,epoch:7,daily,contentRevision:'旧台账编号'});
  const body = confirm(await previewPurge(c,'personal'));
  const personal = await confirmPurge(c,body,{defer:true});
  const account = await purgeAccount(c,'exit-while-pending',{defer:true});
  assert.notEqual(account.id,personal.id);
  assert.deepEqual(account.counts,personal.counts);
  assert.equal((await readSettings(c)).epoch,9);
  assert.notEqual((await readSettings(c)).contentRevision,'旧台账编号');
  assert.deepEqual((await readSettings(c)).daily,daily);
  const next = restart();
  const result = await resumePurge(next,account.id);
  assert.equal(result.status,'completed');
  assert.equal(await hasPendingPurge(next),false);
  assert.deepEqual(await confirmPurge(next,body),{...personal,status:'completed'});
  assert.deepEqual(await purgeAccount(next,'exit-while-pending'),result);
  assert.equal((await readSettings(next)).epoch,9);
});

test('恢复期间有冻结断点或已有回执叠加旧数据也需要复验，无法证明顺序的混合备份拒绝重放',async t=>{
  const {c,file} = fixture(t);
  await full(c);
  const body = confirm(await previewPurge(c,'personal'));
  const pending = await confirmPurge(c,body,{defer:true});
  assert.deepEqual(await listPurgeReceipts(c),[pending]);
  const backup = file+'.frozen';
  copyFileSync(file,backup);
  const done = await resumePurge(c,pending.id);
  const restored = ctx(new JsonlContextStore(backup));
  assert.deepEqual(await replayPurgeReceipt(restored,done),done);
  assert.equal(await read(restored,'learning_memory','user'),undefined);
  await remember(restored);
  await setConsent(restored);
  assert.deepEqual(await replayPurgeReceipt(restored,done),done);
  assert.equal(await read(restored,'learning_consent','consent'),undefined);
  assert.doesNotMatch(readFileSync(backup,'utf8'),new RegExp(secret));
  await setEnabled(restored,true);
  await remember(restored,'保留新数据');
  await restored.store.delete(restored.scope,'learning_purge',done.id);
  await assert.rejects(replayPurgeReceipt(restored,done),{code:'purge_conflict'});
  assert.equal((await read(restored,'learning_memory','user')).entries[0],'保留新数据');
});

test('真实复盘流程使用桩模型，首轮在途时清除，迟到结果、补读和旧指针均不能写回',async t=>{
  const {c,restart} = fixture(t);
  const {enqueueReview,processPointer,runDueReviews} = await import('../src/learning/review.ts');
  const {resolvePolicy,TYPES} = await import('../src/learning/policy.ts');
  const {learningConfig} = await import('../src/learning/model.ts');
  await seed(c,'learning_policy','policy',{maxMode:'auto',revision:1,allowedTypes:TYPES,startsAt:now-1,expiresAt:null});
  const consent = {mode:'auto',version:1,allowedTypes:TYPES,membershipRevision:0};
  await seed(c,'learning_consent','consent',consent);
  await seed(c,'learning_consent','consent',consent,shared);
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  let calls = 0;
  const deps = {store:c.store,now:c.now,config:{...learningConfig(),autoReview:true},llm:async()=>{
    calls++;
    entered.resolve();
    await release.promise;
    return {model:'stub',durationMs:1,content:JSON.stringify({need_full:['old'],memory:[{target:'user',action:'add',content:secret}]})};
  }};
  const {view} = await resolvePolicy(c,deps);
  const old = {sessionId:'test',digest:secret,loadedMethods:[],reviewSkills:true,reviewMemory:true,reviewToken:view.reviewToken,settingsEpoch:view.epoch};
  assert.equal((await enqueueReview(c,deps,old)).queued,true);
  const [pointer] = await c.store.list(DIRECTORY,'learning_queue');
  const worker = runDueReviews(deps);
  await Promise.race([entered.promise,worker.then(()=>assert.fail('复盘应当进入第一次模型调用'))]);
  try {
    const result = await confirmPurge(c,confirm(await previewPurge(c,'personal')));
    assert.equal(result.status,'completed');
  } finally {release.resolve();}
  await worker;
  assert.equal(calls,1);
  const next = restart();
  await seed(next,'learning_consent','consent',consent);
  await setEnabled(next,true);
  const current = {...deps,store:next.store};
  assert.equal((await resolvePolicy(next,current)).view.canSubmitReview,true);
  assert.equal(await processPointer(current,pointer.record),false);
  assert.equal(calls,1);
  for (const k of ['memory','method','review','ledger','event','candidate']) assert.deepEqual(await next.store.list(c.scope,'learning_'+k),[]);
  assert.equal((await enqueueReview(next,current,old)).queued,false);
  assert.deepEqual(await next.store.list(DIRECTORY,'learning_queue'),[]);
});

test('Fastify 默认路由可查询最长回执，失败期间拒绝重新授权，同一确认可在事务提交后续清',async t=>{
  const {c,file} = fixture(t);
  const {default:Fastify} = await import('fastify');
  const {registerLearningRoutes} = await import('../src/learning/routes.ts');
  const {learningConfig} = await import('../src/learning/model.ts');
  const env = {NODE_ENV:process.env.NODE_ENV,YX_LOCAL_TRUST_BROWSER:process.env.YX_LOCAL_TRUST_BROWSER};
  process.env.NODE_ENV = 'test';
  process.env.YX_LOCAL_TRUST_BROWSER = '1';
  const app = Fastify();
  t.after(async()=>{
    for (const [name,value] of Object.entries(env)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await app.close();
  });
  registerLearningRoutes(app,{scopeOf:()=>c.scope,contextStore:c.store,startWorker:false,
    review:{now:c.now,config:learningConfig(),llm:null}});
  await seed(c,'learning_settings','settings',{enabled:true,epoch:Number.MAX_SAFE_INTEGER-2});
  await remember(c);
  const url = '/api/learning/purge';
  const preview = await app.inject({method:'POST',url:url+'/preview',payload:{scope:'personal'}});
  assert.equal(preview.statusCode,200);
  const payload = {...confirm(preview.json()),requestId:'a'.repeat(128)};
  const compact = c.store.compact.bind(c.store);
  c.store.compact = ()=>{throw new Error('压缩故障');};
  const failed = await app.inject({method:'POST',url,payload});
  assert.equal(failed.statusCode,200);
  assert.equal(failed.json().status,'failed');
  const id = failed.json().id;
  assert.equal(id.length,88);
  const status = () => app.inject({method:'GET',url:url+'/'+encodeURIComponent(id)});
  assert.deepEqual((await status()).json(),failed.json());
  const locked = await app.inject({method:'POST',url:'/api/learning/consent',payload:{scope:'personal',mode:'manual'}});
  assert.equal(locked.statusCode,409);
  assert.equal(locked.json().error,'purge_conflict');
  c.store.compact = compact;
  const retried = await app.inject({method:'POST',url,payload});
  assert.deepEqual(retried.json(),{...failed.json(),status:'completed'});
  const response = await status();
  assert.equal(response.statusCode,200);
  assert.deepEqual(response.json(),retried.json());
  assert.doesNotMatch(readFileSync(file,'utf8'),new RegExp(secret));
});

const proposed = (proposer, status = 'pending', content = secret) => ({
  proposer, status, scope:'shared', content, input:{text:content}, createdAt:now, expiresAt:now+day,
});
const proposal = (c, scope, id, ...args) => seed(c,'learning_candidate',id,proposed(...args),scope);
const candidate = (c, scope, id) => read(c,'learning_candidate',id,scope);

test('关联共享锁由原账号库或编码的历史个人库确定，不能从共享地址或坏地址继续推导',()=>{
  assert.equal(relatedSharedScope('tenant:a'),shared);
  assert.equal(relatedSharedScope('learning:personal/tenant%3Aorg%2Fx/tenant%3Am%25'), 'learning:shared/tenant%3Aorg%2Fx');
  for (const scope of [shared,DIRECTORY,'local','tenant:','learning:personal//p','learning:personal/org/',
    'learning:personal/bad%/p','learning:personal/org/bad%','learning:personal/org/a/b']) {
    assert.equal(relatedSharedScope(scope),undefined);
  }
});

test('个人清除只删除本企业本人未发布提议，含已拒绝的原文和旧格式，保留他人、其他企业与已发布资产',async t=>{
  const {c,file,restart} = fixture(t);
  const elsewhere = relatedSharedScope(other);
  await seed(c,'learning_candidate','pending',{content:secret});
  for (const status of ['pending','deferred','rejected']) await proposal(c,shared,status,c.principal,status);
  await seed(c,'learning_candidate','legacy',{proposer:c.principal,content:secret},shared);
  for (const status of ['accepted','edited']) await proposal(c,shared,status,c.principal,status,'正式资产');
  await proposal(c,shared,'other',other,'deferred','另一位成员');
  await proposal(c,elsewhere,'pending',c.principal,'pending','在其他企业的建议');
  await seed(c,'learning_candidate','unknown',{scope:'shared',status:'pending',content:'归属未知'},shared);
  for (const kind of ['learning_method','learning_memory','learning_ledger','learning_consent','learning_settings']) {
    await seed(c,kind,'settings',{keep:true},shared);
  }
  const p = await previewPurge(c,'personal');
  assert.equal(p.counts.candidates,5);
  await proposal(c,shared,'later',other,'pending','别人的新建议');
  const done = await confirmPurge(c,confirm(p));
  assert.equal(done.status,'completed');
  assert.deepEqual(done.counts,p.counts);
  const after = restart();
  assert.doesNotMatch(readFileSync(file,'utf8'),new RegExp(secret));
  assert.equal(await candidate(after,c.scope,'pending'),undefined);
  const ids = (await after.store.entries(shared,'learning_candidate')).map(r=>r.id).sort();
  assert.deepEqual(ids,['accepted','edited','later','other','unknown']);
  assert.equal((await candidate(after,elsewhere,'pending')).content,'在其他企业的建议');
  for (const kind of ['learning_method','learning_memory','learning_ledger','learning_consent','learning_settings']) {
    assert.deepEqual(await read(after,kind,'settings',shared),{keep:true});
  }
});

test('本人共享候选同数改写、采纳均使预览失效，清除重试按最新状态保留已经发布的候选',async t=>{
  const {c} = fixture(t);
  await proposal(c,shared,'a',c.principal);
  await proposal(c,shared,'b',c.principal);
  for (const [rev,status] of [[1,'deferred'],[2,'accepted']]) {
    const body = confirm(await previewPurge(c,'personal'));
    assert.equal(await c.store.put(shared,'learning_candidate','a',proposed(c.principal,status,'已变化'),rev),rev+1);
    await assert.rejects(confirmPurge(c,body),{code:'purge_conflict'});
    assert.equal((await readSettings(c)).enabled,true);
  }
  const p = await previewPurge(c,'personal');
  assert.equal(p.counts.candidates,1);
  const job = await confirmPurge(c,confirm(p),{defer:true});
  await c.store.put(shared,'learning_candidate','b',proposed(c.principal,'edited','已发布'),1);
  assert.equal((await resumePurge(c,job.id)).status,'completed');
  assert.equal((await candidate(c,shared,'a')).status,'accepted');
  assert.equal((await candidate(c,shared,'b')).status,'edited');
});

test('历史组织退出与共享锁同事务，遗漏共享删除会回滚，重启后无需当前成员关系即可续清',async t=>{
  const {c,restart,file} = fixture(t);
  const scope = 'learning:personal/tenant%3Aformer%2Forg/tenant%3Am%25';
  const org = relatedSharedScope(scope);
  const old = {...c,scope,principal:'tenant:m%'};
  await remember(old);
  await proposal(c,org,'mine',old.principal,'rejected');
  await proposal(c,org,'other',c.principal,'deferred','另一位成员');
  await proposal(c,shared,'mine',old.principal,'pending','新机构提议');
  const freeze = () => purgeAccount(old,'exit-history',{defer:true});
  await assert.rejects(c.store.transaction('org',freeze,[scope]),/nested context scope mismatch/);
  const job = await c.store.transaction('org',freeze,[scope,org]);
  assert.equal(job.counts.candidates,1);
  const remove = c.store.delete.bind(c.store);
  c.store.delete = (...args) => args[0] === org ? undefined : remove(...args);
  assert.equal((await resumePurge(old,job.id)).status,'failed');
  assert.ok(await read(old,'learning_memory','user'));
  const after = {...restart(),scope,principal:undefined};
  await sweepLearning(after);
  assert.equal((await purgeStatus(after,job.id)).status,'completed');
  assert.equal(await candidate(after,org,'mine'),undefined);
  assert.ok(await candidate(after,org,'other'));
  assert.ok(await candidate(after,shared,'mine'));
  assert.doesNotMatch(readFileSync(file,'utf8'),new RegExp(secret));
});

test('旧备份与同世代残留提议均可清除，普通暂停及重新授权后的新提议不受影响',async t=>{
  const {c,file} = fixture(t);
  await proposal(c,shared,'before',c.principal,'deferred');
  await proposal(c,shared,'kept',c.principal,'accepted','已发布');
  await setEnabled(c,false);
  await sweepLearning(c);
  assert.ok(await candidate(c,shared,'before'));
  const backup = file+'.before';
  copyFileSync(file,backup);
  const done = await purgeAccount(c,'exit');
  assert.equal(done.counts.candidates,1);
  const restored = {...ctx(new JsonlContextStore(backup)),principal:undefined};
  assert.deepEqual(await replayPurgeReceipt(restored,done),done);
  assert.equal(await candidate(restored,shared,'before'),undefined);
  await proposal(restored,shared,'overlay',c.principal,'rejected');
  await replayPurgeReceipt(restored,done);
  assert.equal(await candidate(restored,shared,'overlay'),undefined);
  await proposal(restored,shared,'residue',c.principal,'pending');
  await sweepLearning(restored);
  assert.equal(await candidate(restored,shared,'residue'),undefined);
  assert.ok(await candidate(restored,shared,'kept'));
  assert.doesNotMatch(readFileSync(backup,'utf8'),new RegExp(secret));
  await setEnabled(restored,true);
  await proposal(restored,shared,'new',c.principal,'pending','重新授权的提议');
  await setEnabled(restored,false);
  await sweepLearning(restored);
  await replayPurgeReceipt(restored,done);
  assert.equal((await candidate(restored,shared,'new')).content,'重新授权的提议');
});
