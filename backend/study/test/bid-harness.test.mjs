/**
 * Harness 移植集成测试：租户 JWT → /api/bid/* → 持久化/解析/Mock 18 项分析/人工保护。
 * config.ts 在 import 时读环境，所以先设 env 再动态 import（见同目录 tenant-auth.test.mjs）。
 */
process.env.TENANT_AUTH_MODE = 'required';
process.env.TENANT_TOKEN_SECRET = 'bid-harness-test-secret-0123456789abcdef';
process.env.TENANT_TOKEN_ISSUER = 'yanxue-spawner';
process.env.TENANT_TOKEN_AUDIENCE = 'yanxue-study-backend';
process.env.AUTH_REQUIRED = 'false';
delete process.env.BID_LLM_MODE;

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const DATA_DIR = mkdtempSync(join(tmpdir(), 'yx-bid-harness-'));
process.env.YX_DATA_DIR = DATA_DIR;

const { buildApp } = await import('../src/app.ts');
const { JsonlBidStore } = await import('../src/bid/store.ts');
const { JsonlTaskStore } = await import('../src/bid/tasks/task-store.ts');
const { createBidTaskStrategy } = await import('../src/bid/tasks/strategy.ts');
const { InProcessBidExecutor } = await import('../src/bid/tasks/executor.ts');
const { LocalStorageDriver } = await import('../src/storage/index.ts');
const { MemoryAuthStore } = await import('../src/auth/store.ts');
const { LogSmsSender } = await import('../src/auth/sms.ts');

const SECRET = process.env.TENANT_TOKEN_SECRET;
const TENANT_A = 't_aaaaaaaaaaaaaaaa';
const TENANT_B = 't_bbbbbbbbbbbbbbbb';

function signToken(tenantId, scope = 'study:read study:write') {
  const now = Math.floor(Date.now() / 1000);
  const b64url = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const head = b64url({ alg: 'HS256', typ: 'JWT' });
  const payload = b64url({
    iss: 'yanxue-spawner', aud: 'yanxue-study-backend', sub: tenantId,
    iat: now, nbf: now, exp: now + 3600, jti: `tk_${tenantId}`, inst: 'inst_bid_test', scope,
  });
  const sig = createHmac('sha256', SECRET).update(`${head}.${payload}`).digest('base64url');
  return `${head}.${payload}.${sig}`;
}
const bearer = (tenantId, scope) => ({ authorization: `Bearer ${signToken(tenantId, scope)}` });

function multipart({ fields = {}, filename, contentType = 'text/plain', data }) {
  const boundary = `----bidHarness${randomBytes(6).toString('hex')}`;
  const parts = [];
  for (const [k, v] of Object.entries(fields)) {
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`, 'utf8'));
  }
  // File header carries raw UTF-8 filename bytes, as browsers do.
  parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: ${contentType}\r\n\r\n`, 'utf8'));
  parts.push(Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8'));
  parts.push(Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8'));
  return { payload: Buffer.concat(parts), headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } };
}

const TERMINAL = new Set(['succeeded', 'failed', 'cancelled', 'submission_unknown']);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitTask(app, headers, taskId, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    const r = await app.inject({ method: 'GET', url: `/api/bid/tasks/${taskId}?since=0`, headers });
    assert.equal(r.statusCode, 200, r.body);
    last = r.json();
    if (TERMINAL.has(last.task.state)) return last;
    await sleep(15);
  }
  assert.fail(`task ${taskId} did not settle: ${JSON.stringify(last)}`);
}

const dir = DATA_DIR;
const storage = new LocalStorageDriver();
const bidStore = new JsonlBidStore(join(dir, 'bid.jsonl'));
const taskStore = new JsonlTaskStore(join(dir, 'bid-tasks.jsonl'));
const executor = new InProcessBidExecutor({ store: taskStore, storage, strategy: createBidTaskStrategy({ bidStore }) });
const app = buildApp({
  storage,
  authStore: new MemoryAuthStore(),
  smsSender: new LogSmsSender(),
  drivers: { storage: 'local', authStore: 'memory' },
  bidStore,
  bidTaskStore: taskStore,
  bidTaskExecutor: executor,
});
await executor.sweep();
test.after(async () => {
  await executor.close();
  await app.close();
  await taskStore.close();
});

const alice = bearer(TENANT_A);
const bob = bearer(TENANT_B);
const ro = bearer(TENANT_A, 'study:read');

let project;
let file;
let uploadTask;

test('anonymous and read-only callers cannot write; tenant JWT can create a project', async () => {
  const anon = await app.inject({ method: 'GET', url: '/api/bid/projects' });
  assert.equal(anon.statusCode, 401);
  assert.equal(anon.json().error, 'tenant_auth_required');

  const roCreate = await app.inject({ method: 'POST', url: '/api/bid/projects', headers: ro, payload: { name: '只读不能写' } });
  assert.equal(roCreate.statusCode, 403);
  assert.equal(roCreate.json().error, 'tenant_scope_forbidden');

  const roList = await app.inject({ method: 'GET', url: '/api/bid/projects', headers: ro });
  assert.equal(roList.statusCode, 200);

  const created = await app.inject({ method: 'POST', url: '/api/bid/projects', headers: alice, payload: { name: '湿地观鸟研学标书', schoolName: '示例中学' } });
  assert.equal(created.statusCode, 201, created.body);
  project = created.json().project;
  assert.equal(project.revision, 0);
});

test('project data is isolated per tenant', async () => {
  const listB = await app.inject({ method: 'GET', url: '/api/bid/projects', headers: bob });
  assert.equal(listB.statusCode, 200);
  assert.equal(listB.json().total, 0);
  const getB = await app.inject({ method: 'GET', url: `/api/bid/projects/${project.projectId}`, headers: bob });
  assert.equal(getB.statusCode, 404);
  assert.equal(getB.json().error, 'bid_project_not_found');
});

test('upload parses asynchronously, keeps UTF-8 filename, and poll view is whitelisted', async () => {
  const form = multipart({
    fields: { role: 'tender' }, filename: '招标文件.txt', data: '第一章 项目概况\n本项目为湿地观鸟研学活动。\n第二章 投标人须知\n服务期一年。\n',
  });
  const up = await app.inject({ method: 'POST', url: `/api/bid/projects/${project.projectId}/files`, headers: { ...alice, ...form.headers }, payload: form.payload });
  assert.equal(up.statusCode, 202, up.body);
  const body = up.json();
  assert.equal(body.reused, false);
  assert.equal(body.poll, `/api/bid/tasks/${body.taskId}?since=0`);
  uploadTask = body.taskId;
  assert.equal(body.file.filename, '招标文件.txt');

  // Poll URL is relative to backend /api; browser plugin rewrites /api → /study/api.
  const poll = await waitTask(app, alice, uploadTask);
  assert.equal(poll.task.state, 'succeeded', JSON.stringify(poll));
  assert.equal(poll.task.tenantId, undefined, 'poll view must not leak tenantId');
  assert.equal(poll.task.exec, undefined, 'poll view must not leak exec/storage keys');
  assert.ok(Array.isArray(poll.logs) && poll.logs.length > 0);
  assert.ok(poll.nextSince >= poll.logs.length);

  const detail = await app.inject({ method: 'GET', url: `/api/bid/projects/${project.projectId}`, headers: alice });
  assert.equal(detail.statusCode, 200, detail.body);
  file = detail.json().files[0];
  assert.equal(file.parseStatus, 'ready');
  assert.equal(file.filename, '招标文件.txt');
  assert.equal(detail.json().project.stage, 'parsed');

  const content = await app.inject({ method: 'GET', url: `/api/bid/files/${file.fileId}/content`, headers: alice });
  assert.equal(content.statusCode, 200, content.body);
  assert.match(content.json().markdown, /湿地观鸟研学活动/);

  const foreignPoll = await app.inject({ method: 'GET', url: `/api/bid/tasks/${uploadTask}?since=0`, headers: bob });
  assert.equal(foreignPoll.statusCode, 404);
  assert.equal(foreignPoll.json().error, 'bid_task_not_found');
  const foreignContent = await app.inject({ method: 'GET', url: `/api/bid/files/${file.fileId}/content`, headers: bob });
  assert.equal(foreignContent.statusCode, 404);
});

test('private bid source key is never served by the static /api/files route', async () => {
  const key = `bid/${project.projectId}/${file.fileId}/source.txt`;
  const direct = await app.inject({ method: 'GET', url: `/api/files/${key}`, headers: alice });
  assert.equal(direct.statusCode, 404);
  assert.equal(direct.json().error, 'file_not_found');
  const doubleSlash = await app.inject({ method: 'GET', url: `/api/files//${key}`, headers: alice });
  assert.equal(doubleSlash.statusCode, 404);
});

test('invalid extension/magic and role are rejected without creating files', async () => {
  const badPdf = multipart({ fields: { role: 'tender' }, filename: 'fake.pdf', contentType: 'application/pdf', data: 'not a pdf' });
  const r1 = await app.inject({ method: 'POST', url: `/api/bid/projects/${project.projectId}/files`, headers: { ...alice, ...badPdf.headers }, payload: badPdf.payload });
  assert.equal(r1.statusCode, 415, r1.body);
  assert.equal(r1.json().error, 'bid_file_invalid');

  const badRole = multipart({ fields: { role: 'nope' }, filename: 'a.txt', data: 'hello' });
  const r2 = await app.inject({ method: 'POST', url: `/api/bid/projects/${project.projectId}/files`, headers: { ...alice, ...badRole.headers }, payload: badRole.payload });
  assert.equal(r2.statusCode, 400, r2.body);
  assert.equal(r2.json().error, 'invalid_field');

  const jsonBody = await app.inject({ method: 'POST', url: `/api/bid/projects/${project.projectId}/files`, headers: alice, payload: { file: 'x' } });
  assert.equal(jsonBody.statusCode, 400, jsonBody.body);
  assert.equal(jsonBody.json().error, 'invalid_multipart');

  const detail = await app.inject({ method: 'GET', url: `/api/bid/projects/${project.projectId}`, headers: alice });
  assert.equal(detail.json().files.length, 1);
});

test('mock analysis fills 18 items and protects manual edits on forced rerun', async () => {
  const start = await app.inject({ method: 'POST', url: `/api/bid/projects/${project.projectId}/analysis-tasks`, headers: alice, payload: { fileId: file.fileId } });
  assert.equal(start.statusCode, 202, start.body);
  const taskId = start.json().taskId;
  assert.equal(start.json().itemIds.length, 18);
  const done = await waitTask(app, alice, taskId);
  assert.equal(done.task.state, 'succeeded', JSON.stringify(done));

  const view = await app.inject({ method: 'GET', url: `/api/bid/projects/${project.projectId}/analysis?fileId=${file.fileId}`, headers: alice });
  assert.equal(view.statusCode, 200, view.body);
  const items = view.json().items;
  assert.equal(items.length, 18);
  assert.ok(items.every((it) => it.status === 'success' && it.protected === false), JSON.stringify(items.map((i) => [i.itemId, i.status])));
  const target = items[0];

  const patched = await app.inject({
    method: 'PATCH', url: `/api/bid/projects/${project.projectId}/analysis/items/${target.itemId}`, headers: alice,
    payload: { fileId: file.fileId, expectedRevision: target.revision, resultJson: { manual: true, note: '人工修订' } },
  });
  assert.equal(patched.statusCode, 200, patched.body);
  assert.equal(patched.json().item.status, 'edited');
  assert.equal(patched.json().item.protected, true);
  assert.equal(patched.json().item.revision, target.revision + 1);

  const staleEdit = await app.inject({
    method: 'PATCH', url: `/api/bid/projects/${project.projectId}/analysis/items/${target.itemId}`, headers: alice,
    payload: { fileId: file.fileId, expectedRevision: target.revision, resultJson: { manual: false } },
  });
  assert.equal(staleEdit.statusCode, 409, staleEdit.body);
  assert.equal(staleEdit.json().error, 'bid_analysis_conflict');

  const rerun = await app.inject({ method: 'POST', url: `/api/bid/projects/${project.projectId}/analysis-tasks`, headers: alice, payload: { fileId: file.fileId, force: true } });
  assert.equal(rerun.statusCode, 202, rerun.body);
  assert.equal(rerun.json().itemIds.includes(target.itemId), false, 'protected item must be skipped');
  assert.equal(rerun.json().itemIds.length, 17);
  const rerunDone = await waitTask(app, alice, rerun.json().taskId);
  assert.equal(rerunDone.task.state, 'succeeded', JSON.stringify(rerunDone));

  const after = await app.inject({ method: 'GET', url: `/api/bid/projects/${project.projectId}/analysis?fileId=${file.fileId}`, headers: alice });
  assert.equal(after.statusCode, 200, after.body);
  const kept = after.json().items.find((it) => it.itemId === target.itemId);
  assert.equal(kept.status, 'edited');
  assert.equal(kept.protected, true);
  assert.deepEqual(kept.result, { manual: true, note: '人工修订' });

  // Different tenant cannot start analysis on Alice's project/file.
  const foreign = await app.inject({ method: 'POST', url: `/api/bid/projects/${project.projectId}/analysis-tasks`, headers: bob, payload: { fileId: file.fileId } });
  assert.equal(foreign.statusCode, 404, foreign.body);
});
