import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { pilot } from './desk-pilot-fixture.mjs';
import { openDesk } from '../src/studio/desk/store.ts';

test('旧稿只读迁入新库，原库及已有目标不可覆盖，租户身份与版本不变',async t=>{
  const { post, app, projectId, dir, buildApp, deps, signed, url, store }=await pilot(t);
  const source=process.env.YX_DESK_DB;
  const dest=join(dir,'new.sqlite');
  const tenant=process.env.YX_DESK_PILOT_TENANT;
  const run=(id=tenant)=>spawnSync(process.execPath,[
    fileURLToPath(new URL('../src/studio/desk/migrate.mjs',import.meta.url)),source,dest,
  ],{encoding:'utf8',env:{ YX_DATA_DIR:dir, YX_DESK_PILOT_TENANT:id }});
  assert.equal((await post(0,'createItem',{materialId:'badge'})).statusCode,200);
  const saved=(await post(1,'setLayout',{layout:'list'})).json();
  await app.close();
  const original=readFileSync(source);
  assert.equal(run('t_bbbbbbbbbbbbbbbb').status,1);
  assert.ok(!existsSync(dest));
  assert.throws(()=>openDesk(source,true),/归属格式/);
  const ok=run();
  assert.equal(ok.status,0,ok.stderr);
  const report=JSON.parse(ok.stdout);
  assert.equal(report.count,1);
  assert.match(report.sha256,/^[a-f0-9]{64}$/);
  assert.ok(!ok.stdout.includes(projectId));
  const bytes=readFileSync(dest);
  assert.equal(run().status,1);
  assert.deepEqual(readFileSync(dest),bytes);
  assert.deepEqual(readFileSync(source),original);
  assert.throws(()=>openDesk(dest),/归属格式/);
  process.env.YX_DESK_DB=dest;
  process.env.YX_DESK_TENANT_MODE='on';
  delete process.env.YX_DESK_PILOT_TENANT;
  delete process.env.YX_DESK_PILOT_INSTANCE;
  const next=buildApp(deps);
  t.after(()=>next.close());
  const restored=(await signed(url,undefined,next)).json();
  assert.deepEqual(restored.state,saved.state);
  assert.equal(restored.revision,2);
  assert.equal(restored.updatedAt,saved.updatedAt);
  await store.patchProject(projectId,{ workspaceId:'team' });
  assert.equal((await signed(url,undefined,next)).statusCode,404);
});

test('迁移拒绝转出团队、项目删除或归属记录截断，不生成半成品',async t=>{
  const {post,app,projectId,dir,store}=await pilot(t);
  const source=process.env.YX_DESK_DB;
  const dest=join(dir,'new.sqlite');
  assert.equal((await post(0,'createItem',{materialId:'badge'})).statusCode,200);
  await app.close();
  const reject=()=>{
    const result=spawnSync(process.execPath,[
      fileURLToPath(new URL('../src/studio/desk/migrate.mjs',import.meta.url)),source,dest,
    ],{encoding:'utf8',env:{ YX_DATA_DIR:dir, YX_DESK_PILOT_TENANT:process.env.YX_DESK_PILOT_TENANT }});
    assert.equal(result.status,1);
    assert.ok(!existsSync(dest));
    assert.ok(!result.stderr.includes(projectId));
  };
  await store.patchProject(projectId,{workspaceId:'team'});
  reject();
  await store.deleteProject(projectId);
  reject();
  appendFileSync(join(dir,'projects.jsonl'),'{"kind":"patch"');
  reject();
});
