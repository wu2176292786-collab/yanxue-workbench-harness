import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { pilot } from './desk-pilot-fixture.mjs';

const secret = () => randomBytes(32).toString('hex');
const env = process.env;
const worker = secret(), review = secret(), billing = secret();
Object.assign(env, {
  YX_DESK_SPEND_LIMIT: '30', YX_DESK_BILLING_URL: 'http://127.0.0.1:1',
  YX_DESK_WORKER_TOKEN: worker, YX_DESK_REVIEW_TOKEN: review, YX_DESK_BILLING_TOKEN: billing,
});
delete env.YX_DESK_PAID;

function service(server, auth, path, key, body = {}) {
  const header = path === 'review' ? 'x-desk-review' : 'x-desk-worker';
  return server.inject({url:'/api/studio/desk-worker/' + path, method:'POST',
    headers:{...auth, [header]:key}, payload:body});
}

test('独立工人和复核凭据均绑定原租户与原实例，未开启时不派单', async t => {
  const {app,A,B,C,get,post} = await pilot(t);
  const paid = (await get()).json().paid;
  assert.equal(paid?.accepting, false);
  assert.equal((await post(0, 'paidQuote', {})).statusCode, 409);
  assert.deepEqual((await service(app,A,'claim',worker)).json(), {});
  for (const [path, right, wrong] of [['claim',worker,review],['result',worker,review],['review',review,worker]]) {
    for (const [auth,key] of [[B,right],[C,right],[A,billing],[A,wrong]]) {
      assert.equal((await service(app,auth,path,key)).statusCode,404);
    }
  }
});

async function fixture(t) {
  env.YX_DESK_PAID = 'on';
  t.after(() => { delete env.YX_DESK_PAID; });
  t.mock.method(globalThis,'fetch', async (url, options) => {
    assert.equal(url, 'http://127.0.0.1:1/internal/desk-paid');
    assert.equal(options.headers.authorization, 'Bearer ' + billing);
    const {id} = JSON.parse(options.body);
    return Response.json(id ? {receipt:'fixture-' + id, charge:0.0144, input:1000, output:50}
      : {available:50, rates:{'MiniMax-M3.1-Flash':[12,48],'gpt-image-2.6-flare':[10]}});
  });
  const f = await pilot(t);
  const source = env.YX_DESK_DB, target = join(f.dir,'tenant.sqlite');
  const migrate = () => spawnSync(process.execPath, [
    fileURLToPath(new URL('../src/studio/desk/migrate.mjs',import.meta.url)), source, target,
  ], {encoding:'utf8',env:{YX_DATA_DIR:f.dir,YX_DESK_PILOT_TENANT:env.YX_DESK_PILOT_TENANT}});
  const item = (await f.post(0,'createItem',{materialId:'poster'})).json().state.items[0].id;
  await f.post(1,'saveDraft',{itemId:item,version:0,design:{title:'海河',background:null}});
  async function queue(server = f.app) {
    const command = async (command, payload) => {
      const r = await f.signed(f.url, {revision:2,command,payload}, server);
      assert.equal(r.statusCode,200,r.body.slice(0,140));
      return r.json().paid.history[0];
    };
    const q = await command('paidQuote',{item,version:1,mode:'text',topic:'海河晨光'});
    assert.deepEqual((await service(server,f.A,'claim',worker)).json(), {});
    const approval = {item,version:1,consent:true,privacyChecked:true,id:q.id,model:q.model,cap:q.cap};
    assert.equal((await command('paidConfirm',approval)).status,'queued');
    return q.id;
  }
  return {...f,source,target,migrate,queue,item};
}

test('排队任务使迁移中止，停用新派单后启动和读取均不改变批准状态', async t => {
  const f = await fixture(t);
  await f.queue();
  await f.app.close();
  const bytes = readFileSync(f.source);
  assert.equal(f.migrate().status,1);
  assert.equal(existsSync(f.target),false);
  env.YX_DESK_PAID = 'off';
  const off = f.open();
  assert.deepEqual((await service(off,f.A,'claim',worker)).json(), {});
  assert.equal((await f.signed(f.url,undefined,off)).json().paid.history[0].status, 'queued');
  await off.close();
  assert.deepEqual(readFileSync(f.source),bytes);
});

test('已复核结果迁入租户库，重启后原人可下载，继续派单仍需独立批准', async t => {
  const f = await fixture(t);
  const id = await f.queue();
  const claim = server => service(server,f.A,'claim',worker);
  assert.equal((await claim(f.app)).json().id,id);
  assert.deepEqual((await claim(f.app)).json(),{});
  const send = data => service(f.app,f.A,'result',worker,{id,data});
  assert.equal((await send()).json().accepted,true);
  const inspect = (action='inspect',args={}) => service(f.app,f.A,'review',review,
    {id,action,actor:'operator-test',...args});
  const close = (await inspect()).json();
  assert.equal(close.canClose,true);
  assert.equal((await inspect('close',{stamp:close.stamp,ticket:'CASE-01',reason:'已核对账单但无结果'})).json().status,'closed');
  assert.equal((await send('迟到的文案')).json().accepted,true);
  const recheck = (await inspect()).json();
  assert.equal(recheck.canRecheck,true);
  assert.equal((await inspect('recheck',{stamp:recheck.stamp,ticket:'CASE-02',reason:'已核实迟到的文案与账单'})).json().status,'ready');
  const saved = (await f.get()).json();
  const result = f.url + '/results/' + saved.paid.history[0].result;
  await f.app.close();
  const bytes = readFileSync(f.source);
  const migrated = f.migrate();
  assert.equal(migrated.status,0,migrated.stderr);
  assert.deepEqual(readFileSync(f.source),bytes);
  const report = JSON.parse(migrated.stdout);
  assert.equal(report.paid,1);
  assert.equal(report.reviews,2);
  assert.match(report.paidSha256,/^[a-f0-9]{64}$/);
  env.YX_DESK_DB = f.target;
  env.YX_DESK_TENANT_MODE = 'pilot';
  for (let i=0;i<2;i++) {
    const next = f.buildApp(f.deps);
    t.after(() => next.close());
    const data = (await f.signed(f.url,undefined,next)).json();
    assert.deepEqual(data.paid.history,saved.paid.history);
    assert.deepEqual(data.state,saved.state);
    assert.equal((await f.signed(result,undefined,next)).body,'迟到的文案');
    for (const headers of [f.A,f.B,f.C]) {
      assert.equal((await next.inject({url:result,headers})).statusCode,404);
    }
    if (i) {
      const second = await f.queue(next);
      assert.equal((await claim(next)).json().id,second);
      assert.deepEqual((await claim(next)).json(),{});
    }
    await next.close();
  }
});

test('没有完整付费账本或凭据复用，试点必须拒绝启动', async t => {
  const f = await fixture(t);
  await f.app.close();
  assert.equal(f.migrate().status,0);
  env.YX_DESK_DB=f.target;
  env.YX_DESK_TENANT_MODE='pilot';
  for (const replacement of ['',worker,billing,env.YX_BROWSER_PROOF_KEY,env.TENANT_TOKEN_SECRET]) {
    try {
      env.YX_DESK_REVIEW_TOKEN=replacement;
      assert.throws(() => f.buildApp(f.deps),/独立/);
    } finally { env.YX_DESK_REVIEW_TOKEN=review; }
  }
  env.YX_STUDENT_A5_BROWSER_PROOF_KEY=worker;
  try { assert.throws(() => f.buildApp(f.deps),/独立/); }
  finally { delete env.YX_STUDENT_A5_BROWSER_PROOF_KEY; }
  const db=new DatabaseSync(f.target);
  db.exec('DROP TRIGGER desk_reviews_retain');
  db.close();
  assert.throws(() => f.buildApp(f.deps),/YX_DESK_TENANT_MODE/);
});

test('无效归属、在途账单和额外表不能作为已停写快照发布', async t => {
  const f = await fixture(t);
  const id = await f.queue();
  assert.equal((await service(f.app,f.A,'claim',worker)).json().id,id);
  await f.app.close();
  const reject = () => {
    assert.equal(f.migrate().status,1);
    assert.equal(existsSync(f.target),false);
  };
  reject();
  const db=new DatabaseSync(f.source);
  t.after(() => db.close());
  db.exec("UPDATE desk_paid SET task=json_set(task,'$.status','rejected','$.approvedBy','other')");
  reject();
  db.prepare("UPDATE desk_paid SET task=json_set(task,'$.approvedBy',?)").run(env.YX_DESK_PILOT_TENANT);
  db.exec('CREATE TABLE another(id INTEGER)');
  reject();
});


test('来源含未核实的 SQLite 日志时不生成目标库', async t => {
  const f=await fixture(t);
  await f.app.close();
  writeFileSync(f.source+'-shm','preserve');
  assert.equal(f.migrate().status,1);
  assert.equal(existsSync(f.target),false);
  assert.equal(readFileSync(f.source+'-shm','utf8'),'preserve');
});

test('迁移严格核实已派单的审批、原始金额类型与结果，保留未审批的取消报价', async t => {
  const f=await fixture(t);
  const id=await f.queue();
  assert.equal((await service(f.app,f.A,'claim',worker)).json().id,id);
  await f.app.close();
  const db=new DatabaseSync(f.source);
  t.after(()=>db.close());
  const sent=JSON.parse(db.prepare('SELECT task FROM desk_paid').get().task);
  const ready={...sent,status:'ready',receipt:'r1',actual:0.0144,
    evidence:{receipt:'r1',charge:0.0144},result:'text-result'};
  const change=db.prepare('UPDATE desk_paid SET task=?,receipt=?,output=?');
  for (const patch of [
    {approvedBy:undefined}, {sent:true}, {sent:'123'}, {result:true},
    {actual:'10',evidence:{receipt:'r1',charge:'10'}},
    {actual:true,evidence:{receipt:'r1',charge:true}},
    {evidence:{charge:0.0144,receipt:'other'}}, {status:'cancelled'},
  ]) {
    change.run(JSON.stringify({...ready,...patch}),ready.receipt,Buffer.from('结果'));
    assert.equal(f.migrate().status,1,JSON.stringify(patch));
    assert.equal(existsSync(f.target),false);
  }
  change.run(JSON.stringify({...sent,status:'cancelled',approvedBy:undefined,sent:undefined}),null,null);
  const migrated=f.migrate();
  assert.equal(migrated.status,0,migrated.stderr);
  assert.equal(JSON.parse(migrated.stdout).paid,1);
});

test('复核回执必须与任务一致，不接受另一个任务的收费记录', async t => {
  const f=await fixture(t);
  const id=await f.queue();
  assert.equal((await service(f.app,f.A,'claim',worker)).json().id,id);
  await f.app.close();
  const db=new DatabaseSync(f.source);
  t.after(()=>db.close());
  const sent=JSON.parse(db.prepare('SELECT task FROM desk_paid').get().task);
  const task={...sent,status:'closed',receipt:'original',actual:0.0144,
    evidence:{receipt:'original',charge:0.0144}};
  db.prepare('UPDATE desk_paid SET task=?,receipt=?').run(JSON.stringify(task),task.receipt);
  db.prepare("INSERT INTO desk_reviews VALUES(1,?,'admin',?,'close','FIN-1','已核实账单无结果',?)")
    .run(id,Date.now(),JSON.stringify({status:'closed',cost:{receipt:'foreign',charge:0.0144}}));
  assert.equal(f.migrate().status,1);
  assert.equal(existsSync(f.target),false);
});

test('采购单价、供应商结算价和毛利不能进入付费设计要求',async t=>{
  const f=await fixture(t);
  for (const topic of ['采购单价：200元/人','供应商结算价：120元/人','本团毛利：3000元',
      '供应商结算：120元/人','采购金额：200元','毛利合计：3000元','地接结算每人128','采购共计350',
      '供应商应付共计￥８８．５０','结算总额：1,500元','净利润为2.5万元','采购（含税）每生九十元',
      '采购流程体验课','供应商结算规则讲解','毛利分析课']) {
    const r=await f.post(2,'paidQuote',{item:f.item,version:1,mode:'text',topic});
    assert.equal(r.statusCode,400);
    assert(!r.body.includes(topic));
  }
  assert.deepEqual((await f.get()).json().paid.history,[]);
  const school=await f.post(2,'paidQuote',{item:f.item,version:1,mode:'text',topic:'校方活动费：200元/人，含午餐，师生共120人'});
  assert.equal(school.statusCode,200);
  assert.equal(school.json().paid.history[0].status,'quoted');
});

test('重复的派单、嵌套金额或复核回执字段均使迁移中止，转义拼写也不能绕过',async t=>{
  const f=await fixture(t);
  const id=await f.queue();
  assert.equal((await service(f.app,f.A,'claim',worker)).json().id,id);
  await f.app.close();
  const db=new DatabaseSync(f.source);
  t.after(()=>db.close());
  const sent=JSON.parse(db.prepare('SELECT task FROM desk_paid').get().task);
  const task=JSON.stringify({...sent,status:'closed',receipt:'r1',actual:0.0144,
    evidence:{receipt:'r1',charge:0.0144}});
  const update=db.prepare('UPDATE desk_paid SET task=?,receipt=?');
  for (const raw of [
    task.replace('{','{"status":"sent",'),
    task.replace('"charge":',String.raw`"ch\u0061rge":42,"charge":`),
  ]) {
    update.run(raw,'r1');
    assert.equal(f.migrate().status,1);
    assert.equal(existsSync(f.target),false);
  }
  update.run(task,'r1');
  db.prepare("INSERT INTO desk_reviews VALUES(1,?,'admin',?,'close','FIN-1','已核对',?)")
    .run(id,Date.now(),'{"status":"closed","cost":{"receipt":"other","receipt":"r1","charge":0.0144}}');
  assert.equal(f.migrate().status,1);
  assert.equal(existsSync(f.target),false);
});


test('0.4.18 含字报价绑定逐项原文，拒绝隐私、隐藏字段和改字，确认重试最多领取一次', async t => {
  const f = await fixture(t);
  const quote = pictureText => f.post(2,'paidQuote',{item:f.item,version:1,mode:'base',topic:'海河晨光',pictureText});
  for (const words of [{title:'学生',subtitle:'姓名：小春'}, {title:'13',body:'9123',activity:'45678'},
    {title:'海河',body:'内部成本 23'}, {title:'海河',extra:'未展示'}, {title:'海河',date:'139-1234-5678'},
    {title:'海河',body:'长'.repeat(149)}, {title:[]}, {subtitle:'无标题'}]) {
    assert.equal((await quote({kind:'all',words})).statusCode,400);
  }
  assert.equal((await quote({kind:'heading',words:{title:'海河',body:'隐藏'}})).statusCode,400);
  assert.equal((await f.get()).json().paid.history.length,0);
  const pictureText = {kind:'all',words:{title:'沿着海河读天津',date:'2027-04-16'}};
  const doc = (await quote(pictureText)).json();
  assert.equal(doc.paid.lettering,true);
  const q = doc.paid.history[0];
  assert.deepEqual(q.pictureText,pictureText);
  for (const word of Object.values(pictureText.words)) assert.equal(q.prompt.split(word).length,2);
  const approve = words => f.post(2,'paidConfirm',{item:f.item,version:1,id:q.id,model:q.model,cap:q.cap,
    privacyChecked:true,consent:true,pictureText:words});
  const claim = async () => (await service(f.app,f.A,'claim',worker)).json();
  assert.deepEqual(await claim(),{});
  assert.equal((await approve()).statusCode,409);
  assert.equal((await approve({kind:'all',words:{title:'改字'}})).statusCode,409);
  assert.deepEqual(await claim(),{});
  assert.equal((await approve({...pictureText,extra:true})).statusCode,409);
  const reversed = {words:{date:pictureText.words.date,title:pictureText.words.title},kind:'all'};
  assert.equal((await approve(reversed)).statusCode,200);
  assert.equal((await approve(pictureText)).statusCode,200);
  assert.equal((await claim()).id,q.id);
  assert.deepEqual(await claim(),{});
});

test('三稿五账单整库迁移后，逐稿认证回读、原文下载和跨租户拒绝', async t => {
  const f = await fixture(t);
  const tenant = env.YX_DESK_PILOT_TENANT;
  const projects = [{id:f.projectId,url:f.url,item:f.item}];
  for (const name of ['第二份海报','第三份海报']) {
    const created = await f.app.inject({method:'POST',url:'/api/projects',headers:f.A,payload:{name}});
    assert.equal(created.statusCode,201);
    const id = created.json().project.projectId;
    const url = '/api/projects/'+id+'/studio/desk';
    const result = await f.signed(url,{command:'createItem',revision:0,payload:{materialId:'poster'}});
    const item = result.json().state.items[0].id;
    const saved = await f.signed(url,{command:'saveDraft',revision:1,
      payload:{itemId:item,version:0,design:{title:name,background:null}}});
    assert.equal(saved.statusCode,200);
    projects.push({id,url,item});
  }
  await f.app.close();
  // Insert completed synthetic history only into the closed fixture. No dispatch.
  const db = new DatabaseSync(f.source);
  try {
    const insert = db.prepare('INSERT INTO desk_paid(id,project,task,topic,receipt,output) VALUES(?,?,?,?,?,?)');
    // Match the approved distribution. Two projects have no paid history.
    const {id,item} = projects[0];
    for (let i=1;i<=5;i++) {
      const receipt = 'receipt-'+i;
      const task = {id:'job-'+i,project:id,item,version:1,status:'ready',mode:'text',approvedBy:tenant,
        created:100,sent:120,actual:0.0144,receipt,evidence:{receipt,charge:0.0144},result:'result-'+i};
      insert.run(task.id,id,JSON.stringify(task),'合成记录',receipt,Buffer.from('结果-'+i));
    }
  } finally { db.close(); }
  async function readAll(server, firstRevision = 2) {
    const docs = [];
    for (const {id,url} of projects) {
      const response = await f.signed(url,undefined,server);
      assert.equal(response.statusCode,200);
      const desk = response.json();
      const {projectId,access,revision,updatedAt,paid} = desk;
      const owner = await server.inject({url:'/api/projects/'+id,headers:f.A});
      assert.equal(owner.statusCode,200);
      const {project} = owner.json();
      assert.equal(projectId,id);
      assert.equal(access.role,'owner');
      assert.equal(access.actorId,tenant);
      assert.equal(revision,id===f.projectId ? firstRevision : 2);
      assert.ok(updatedAt>0);
      assert.equal(paid.history.length,id===f.projectId ? 5 : 0);
      const downloads = {};
      for(const task of paid.history) {
        const i = Number(task.id.slice(4));
        assert.equal(task.result,'result-'+i);
        const download = await f.signed(url+'/results/'+task.result,undefined,server);
        assert.equal(download.statusCode,200);
        assert.equal(download.body,'结果-'+i);
        downloads[task.result]=createHash('sha256').update(download.rawPayload).digest('hex');
      }
      for (const path of [url,...Object.keys(downloads).map(result=>url+'/results/'+result)]) {
        const denied = await server.inject(f.request(path,undefined,'t_bbbbbbbbbbbbbbbb'));
        assert.equal(denied.statusCode,404);
      }
      docs.push({project,desk,downloads});
    }
    return docs;
  }
  const old = f.open();
  const previous = await readAll(old);
  await old.close();
  const original = readFileSync(f.source);
  const cwd = fileURLToPath(new URL('../../../deploy/cloud/',import.meta.url));
  const pinned = spawnSync('python3',['-B','-c',`
import sqlite3, sys
from contextlib import closing
from exp12_recovery import t04_baseline
with closing(sqlite3.connect(sys.argv[1])) as db:
    print(t04_baseline(db, sys.argv[2]))
`,f.source,tenant],{cwd,encoding:'utf8'});
  assert.equal(pinned.status,0,pinned.stderr);
  const baseline = pinned.stdout.trim();
  assert.match(baseline,/^[a-f0-9]{64}$/);
  const migrated = f.migrate();
  assert.equal(migrated.status,0,migrated.stderr);
  const {count,paid,reviews} = JSON.parse(migrated.stdout);
  assert.deepEqual([count,paid,reviews],[3,5,0]);
  env.YX_DESK_DB = f.target;
  env.YX_DESK_TENANT_MODE = 'pilot';
  const next = f.buildApp(f.deps);
  let current;
  try { current = await readAll(next); }
  finally { await next.close(); }
  const restored = join(f.dir,'restored.sqlite');
  const verify = (reads, rollback=false, before=previous, paths=[f.source,f.target]) => spawnSync('python3',['-B','-c',`
import json, sys
from pathlib import Path
from exp12_recovery import recover_t04, verify_stopped_migration
try:
    args = list(map(Path, sys.argv[1:]))
    check = recover_t04 if len(args) == 3 else verify_stopped_migration
    check(*args, **json.load(sys.stdin))
except ValueError:
    sys.exit(1)
`, ...paths, ...(rollback ? [restored] : [])], {
    cwd,
    input:JSON.stringify({tenant,baseline,previous:before,current:reads}), encoding:'utf8',
  });
  const checked = verify(current);
  assert.equal(checked.status,0,checked.stderr);
  function reject(result, message) {
    assert.equal(result.status,1,message);
    assert.equal(result.stderr,'');
    assert.equal(existsSync(restored),false);
  }
  const job = rows => rows[0].desk.paid.history[0];
  for (const mutate of [
    rows => rows[0].project.name='changed',
    rows => job(rows).item='other',
    rows => job(rows).version++,
    rows => job(rows).version=true,
    rows => job(rows).mode='base',
    rows => job(rows).id='wrong',
    rows => delete rows[1].desk.paid.history,
    rows => delete rows[0].downloads,
    rows => rows[2].desk.paid.history.push({...job(rows)}),
    ...['item','version','mode','sent','created','actual','result'].map(field => rows => delete job(rows)[field]),
    rows => rows.pop(),
    rows => rows[0].project.tenantId='t_bbbbbbbbbbbbbbbb',
    rows => rows[0].desk.access.role='viewer',
    rows => rows[2].desk.revision++,
    rows => rows[1].desk.state={},
    rows => rows[0].desk.paid.history[4].actual++,
    rows => rows[0].downloads=rows[2].downloads,
    rows => rows[0].downloads[rows[0].desk.paid.history[4].result]='0'.repeat(64),
  ]) {
    const bad = structuredClone(current);
    mutate(bad);
    reject(verify(bad),String(mutate));
    reject(verify(bad,true),String(mutate));
  }

  // 两侧同时少一笔，即使两次读取也都少同一笔，仍不得发布文件。
  const missing = [f.source,f.target].map((input,i) => {
    const path = join(f.dir,'incomplete-'+i+'.sqlite');
    writeFileSync(path,readFileSync(input),{flag:'wx'});
    const db = new DatabaseSync(path);
    try { db.prepare('DELETE FROM desk_paid WHERE id=?').run(job(current).id); }
    finally { db.close(); }
    return path;
  });
  const omit = records => {
    const clone = structuredClone(records);
    const removed = clone[0].desk.paid.history.shift();
    delete clone[0].downloads[removed.result];
    return clone;
  };
  // Even replacing both copies and both reads consistently cannot change the pin.
  const replaced = [f.source,f.target].map((input,i) => {
    const path = join(f.dir,'replaced-'+i+'.sqlite');
    writeFileSync(path,readFileSync(input),{flag:'wx'});
    const db = new DatabaseSync(path);
    try { db.prepare("UPDATE desk_paid SET output=? WHERE id=?").run(Buffer.from('替换'),job(current).id); }
    finally { db.close(); }
    return path;
  });
  const replace = records => {
    const clone = structuredClone(records);
    clone[0].downloads[job(clone).result]=createHash('sha256').update('替换').digest('hex');
    return clone;
  };
  for(const rollback of [false,true]) {
    reject(verify(omit(current),rollback,omit(previous),missing),'four settlements');
    reject(verify(replace(current),rollback,replace(previous),replaced),'same count, different settlement bytes');
  }
  const editing = f.buildApp(f.deps);
  let latest;
  try {
    const saved = await f.signed(f.url,{revision:2,command:'saveDraft',payload:{
      itemId:f.item,version:1,design:{title:'切换后保存',background:null},
    }},editing);
    assert.equal(saved.statusCode,200);
    latest = await readAll(editing,3);
  } finally { await editing.close(); }
  const afterEdit = readFileSync(f.target);
  reject(verify(current,true),'stale latest evidence');
  reject(verify(latest),'edited version during migration');
  const rollback = verify(latest,true);
  assert.equal(rollback.status,0,rollback.stderr);
  delete env.YX_DESK_TENANT_MODE;
  env.YX_DESK_DB = restored;
  const recovered = f.buildApp(f.deps);
  try { assert.deepEqual(await readAll(recovered,3),latest); }
  finally { await recovered.close(); }
  assert.deepEqual(readFileSync(f.source),original);
  assert.deepEqual(readFileSync(f.target),afterEdit);
});
