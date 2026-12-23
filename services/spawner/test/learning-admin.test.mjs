import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { loadConfig, describeConfig } from '../src/config.ts';
import { createPool } from '../src/db.ts';
import { runMigrations } from '../src/migrate.ts';
import { AdminService } from '../src/admin/service.ts';
import { MockUsageReader } from '../src/admin/usage.ts';
import { SessionStore } from '../src/auth/sessions.ts';
import { createApp } from '../src/http/app.ts';

const env = {
  YX_DATABASE_URL: process.env.YX_TEST_DATABASE_URL || 'postgres://localhost/test',
  YX_PUBLIC_BASE_URL: 'http://127.0.0.1:1', YX_COOKIE_SECURE: 'false',
  YX_SESSION_SECRET: 's'.repeat(48), YX_TENANT_TOKEN_SECRET: 't'.repeat(48),
};
const key = randomUUID();

test('管理密钥独立配置，旧部署可启动，密钥不进入实例和配置摘要', () => {
  assert.equal(loadConfig(env).learningAdmin, null);
  for (const invalid of ['a'.repeat(31), env.YX_SESSION_SECRET, env.YX_TENANT_TOKEN_SECRET]) {
    assert.throws(() => loadConfig({ ...env, YX_LEARNING_ADMIN_KEY: invalid }), /YX_LEARNING_ADMIN_KEY/);
  }
  const config = loadConfig({ ...env, YX_LEARNING_ADMIN_KEY: key, YX_INSTANCE_STUDY_API_BASE: 'http://127.0.0.1:12345' });
  assert.equal(config.learningAdmin.key, key);
  assert.equal(JSON.stringify(config.instances).includes(key), false);
  assert.equal(describeConfig(config).includes(key), false);
});

const listen = async server => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return 'http://127.0.0.1:' + server.address().port;
};

// 真实平台账号、会话和 HTTP。研学服务被本机回执服务替代，绝不使用部署配置。
describe('学习管理与退出', { skip: !process.env.YX_TEST_DATABASE_URL }, () => {
  let pool, backend, app, config, base, admin, alice, owner, respond, manager;
  const schema = 'spawner_learning_' + randomUUID().replaceAll('-', '');
  const calls = [], logs = [];
  async function start() {
    const service = new AdminService({ pool, manager, usage: new MockUsageReader(), learningAdmin: config.learningAdmin });
    app = createApp({ config, pool, admin: service, logger: line => logs.push(line) });
    base = await listen(app.server);
  }
  async function account(name, role = 'user') {
    const user = { userId: 'u_' + name, tenantId: 't_' + randomUUID().slice(-16).replaceAll('-', '0'), username: name, role, displayName: null };
    await pool.query(
      "INSERT INTO users (id, tenant_id, username, password_hash, role) VALUES ($1, $2, $3, 'x', $4)",
      [user.userId, user.tenantId, name, role],
    );
    const { token } = await new SessionStore(pool, 60).create(user);
    return { ...user, cookie: config.cookieName + '=' + token };
  }
  const post = (body, cookie = admin.cookie, headers = {}, path = '/api/admin/learning') => fetch(base + path, {
    method: 'POST', headers: { cookie, 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body), redirect: 'manual',
  });
  before(async () => {
    backend = createServer(async (req, res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks));
      calls.push({ method: req.method, path: req.url, headers: req.headers, body });
      const [status, reply] = await respond(body);
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(reply));
    });
    const url = new URL(env.YX_DATABASE_URL);
    url.searchParams.set('options', '-c search_path=' + schema);
    config = loadConfig({ ...env, YX_DATABASE_URL: url.href, YX_LEARNING_ADMIN_KEY: key, YX_LEARNING_ADMIN_BASE_URL: await listen(backend) });
    pool = createPool(config);
    await pool.query('CREATE SCHEMA ' + schema);
    await runMigrations(pool);
    manager = { async stopInstance() {}, async deleteUserData() { return { instanceDestroyed: true, keyRevoked: true, volumeRemoved: true }; } };
    await start();
  });
  beforeEach(async () => {
    calls.length = logs.length = 0;
    respond = () => [200, { ok: true }];
    await pool.query('TRUNCATE learning_account_tasks, audit_log, sessions, users CASCADE');
    admin = await account('pilot_admin', 'admin');
    alice = await account('alice');
    owner = await account('company');
  });
  after(async () => {
    await app?.close();
    backend?.close();
    try { await pool?.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE'); }
    finally { await pool?.end(); }
  });

  test('管理员关联成员，双账号由平台解析，成员版本和操作编号原样传递，审计不留正文', async () => {
    const input = { action: 'member', userId: alice.userId, orgUserId: owner.userId, role: 'editor',
      expectedRevision: 7, requestId: randomUUID(), reason: '转入课程部' };
    assert.equal((await post(input, '')).status, 401);
    assert.equal((await post(input, alice.cookie)).status, 403);
    assert.equal((await post(input, admin.cookie, { origin: 'https://other.invalid' })).status, 403);
    assert.equal((await post({ ...input, orgUserId: 'missing' })).status, 404);
    for (const extra of [{ actor: 'fake' }, { tenantId: 'bad' }, { orgTenantId: 'bad' }, { role: 'other' },
      { expectedRevision: undefined }, { requestId: '' }, { reason: '' }, { action: 'exit' }]) {
      assert.equal((await post({ ...input, ...extra })).status, 400);
    }
    assert.equal(calls.length, 0);
    const receipt = { action: 'member', requestId: input.requestId, membershipRevision: 8, status: 'completed' };
    respond = () => [200, { ...receipt, content: '客户原文' }];
    const res = await post(input);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), receipt);
    assert.equal(calls.length, 1);
    const { method, path, headers, body } = calls[0];
    assert.equal(method, 'POST');
    assert.equal(path, '/internal/learning/admin');
    assert.equal(headers['x-yx-learning-admin-key'], key);
    assert.equal(headers.cookie, undefined);
    assert.deepEqual(body, { action: 'member', actor: admin.userId, tenantId: alice.tenantId, orgTenantId: owner.tenantId,
      role: 'editor', expectedRevision: 7, reason: input.reason, requestId: input.requestId });
    const { rows } = await pool.query("SELECT actor_user_id, target_id, metadata FROM audit_log WHERE action = 'learning.admin'");
    assert.equal(rows.at(-1).target_id, alice.userId);
    assert.equal(rows.at(-1).actor_user_id, admin.userId);
    assert.equal(rows.at(-1).metadata.requestId, input.requestId);
    for (const value of [alice.tenantId, owner.tenantId, key, input.reason, '客户原文']) {
      assert.equal(JSON.stringify([rows, logs]).includes(value), false);
    }
  });

  test('策略授权、暂停、恢复携带版本，冲突返回 409，按请求编号查回执', async () => {
    const input = { action: 'policy', requestId: randomUUID(), userId: owner.userId, reason: '试点', expectedRevision: 0,
      maxMode: 'shadow', allowedTypes: ['preference', 'insight', 'method'], startsAt: 100, expiresAt: 200 };
    for (const extra of [{ maxMode: 'full' }, { allowedTypes: ['source'] }, { expectedRevision: -1 }, { expectedRevision: '0' },
      { startsAt: 201 }, { expiresAt: true }, { action: 'pause' }, { action: 'disable' }, { action: 'enable' }, { action: 'exit' }]) {
      assert.equal((await post({ ...input, ...extra })).status, 400);
    }
    const result = { action: input.action, requestId: input.requestId, revision: 1, status: 'completed' };
    respond = () => [200, { ...result, signature: 'secret', reason: '不可外发', raw: { prompt: '摘要' } }];
    assert.deepEqual(await (await post(input)).json(), result);
    const { userId, ...params } = input;
    assert.deepEqual(calls[0].body, { ...params, tenantId: owner.tenantId, actor: admin.userId });
    assert.deepEqual(await (await post({ action: 'receipt', userId, requestId: input.requestId })).json(), result);
    assert.equal(calls[1].body.requestId, input.requestId);
    const receiptId = input.requestId;
    assert.deepEqual(await (await post({ action: 'receipt', userId, requestId: randomUUID(), receiptId })).json(), result);
    assert.equal(calls.at(-1).body.receiptId, receiptId);
    respond = () => [409, { message: key, error: 'revision_conflict' }];
    for (const action of ['pause', 'resume']) {
      const res = await post({ action, userId, requestId: randomUUID(), expectedRevision: 1, reason: '按需变更' });
      assert.equal(res.status, 409);
      assert.equal((await res.json()).error.code, 'revision_conflict');
      assert.equal(calls.at(-1).body.expectedRevision, 1);
    }
    respond = () => [503, { error: key }];
    const failure = await post(input);
    assert.equal(failure.status, 503);
    assert.equal((await failure.text()).includes(key), false);
  });

  test('状态、到期列表与日报只展示策略元数据和聚合，不转发正文或令牌，保留未定价与 0', async () => {
    const userId = owner.userId, day = '2026-12-21';
    const request = action => ({ action, userId, requestId: randomUUID() });
    const status = { tenantId: owner.tenantId, orgTenantId: owner.tenantId, role: 'owner', disabled: false, exited: false,
      effectiveMode: 'manual', reasonCodes: ['member_consent_required'], policy: { revision: 2, paused: false }, membershipRevision: 4 };
    const item = { tenantId: owner.tenantId, revision: 2, expiresAt: 123, paused: false };
    const rollbackReasons = { correction: 2, cleanup: 1, unknown: 0 };
    const group = { source: 'review', type: 'preference', applied: 6, rolledBack: 3, rollbackRate: 0.5, rollbackReasons };
    const metrics = { day, usage: { calls: 0, byModel: [{ model: 'm-v2', promptTokens: null }] }, cost: { estimated: null, status: '未定价' },
      changes: { rollbackReasons, bySourceAndType: [group] } };
    respond = ({ action }) => [200, {
      status: { ...status, policy: { ...status.policy, reason: '原文' }, summary: '正文', reviewToken: key },
      expiring: { items: [{ ...item, content: '正文' }] },
      metrics: { ...metrics, phone: 13800000000, changes: { rollbackReasons, bySourceAndType: [{ ...group, text: '正文' }] },
        usage: { ...metrics.usage, raw: '正文', byModel: [{ ...metrics.usage.byModel[0], prompt: '原文' }] }, lines: ['对话'] },
    }[action]];
    assert.deepEqual(await (await post(request('status'))).json(), status);
    assert.deepEqual(await (await post(request('expiring'))).json(), { items: [item] });
    assert.equal((await post({ ...request('metrics'), day: '2026-02-29' })).status, 400);
    assert.deepEqual(await (await post({ ...request('metrics'), day })).json(), metrics);
    assert.equal(calls.at(-1).body.day, day);
    assert.equal(calls.at(-1).body.tenantId, owner.tenantId);
  });

  test('写操作不能把无关、未完成或不匹配的回执当作成功', async () => {
    const input = { action: 'pause', userId: owner.userId, expectedRevision: 2, requestId: randomUUID(), reason: '暂停试点' };
    for (const extra of [{ requestId: 'other' }, { action: 'resume' }, { status: 'pending' }]) {
      respond = () => [200, { action: 'pause', requestId: input.requestId, status: 'completed', ...extra }];
      assert.equal((await post(input)).status, 503);
    }
  });

  const change = (user, action) => post({}, admin.cookie, {}, '/admin/users/' + user.userId + '/' + action);
  const me = user => fetch(base + '/api/auth/me', { headers: { cookie: user.cookie } });
  const tasksPath = '/api/admin/learning/tasks';
  const tasks = async () => (await (await fetch(base + tasksPath, { headers: { cookie: admin.cookie } })).json()).items;
  const retry = requestId => post({ requestId }, admin.cookie, {}, tasksPath + '/retry');
  const completed = ({ requestId, action }) => [200, { action, requestId, status: 'completed', membershipRevision: 2 }];

  test('停用事务先撤销旧会话，503 后重启重放原请求，再按顺序恢复，旧会话不会复活', async () => {
    assert.equal((await me(alice)).status, 200);
    let during;
    respond = async () => {
      during = (await me(alice)).status;
      return [503, { message: key }];
    };
    const response = await change(alice, 'disable');
    assert.equal(response.headers.get('location'), '/admin?ok=disabled_pending');
    assert.equal(during, 401);
    const original = calls[0].body;
    assert.ok(original.reason && original.requestId);
    assert.equal(original.actor, admin.userId);
    assert.equal(original.action, 'disable');
    assert.equal(original.tenantId, alice.tenantId);
    await app.close();
    await start();
    const pending = await tasks();
    assert.equal(pending.length, 1);
    assert.equal(pending[0].requestId, original.requestId);
    assert.equal(pending[0].attempts, 1);
    assert.equal(JSON.stringify(pending).includes(alice.tenantId), false);
    assert.equal((await fetch(base + tasksPath, { headers: { cookie: owner.cookie } })).status, 403);
    assert.equal((await post({ requestId: original.requestId }, owner.cookie, {}, tasksPath + '/retry')).status, 403);
    await change(alice, 'enable');
    assert.equal((await me(alice)).status, 401);
    const queue = await tasks();
    assert.deepEqual(queue.map(t => t.action), ['disable', 'enable']);
    assert.equal((await retry(queue[1].requestId)).status, 409);
    respond = completed;
    assert.equal((await retry(original.requestId)).status, 200);
    assert.deepEqual(calls.at(-1).body, original);
    assert.equal((await retry(queue[1].requestId)).status, 200);
    assert.equal(calls.at(-1).body.action, 'enable');
    assert.ok(calls.at(-1).body.reason);
    assert.equal(calls.at(-1).body.actor, admin.userId);
    assert.equal(calls.at(-1).body.tenantId, alice.tenantId);
    assert.notEqual(calls.at(-1).body.requestId, original.requestId);
    assert.deepEqual(await tasks(), []);
    assert.equal((await me(alice)).status, 401);
    assert.equal((await me(owner)).status, 200);
  });

  test('自助删除先撤权并保存退出任务，账号消失后仍按原身份重试，未完成回执不算清除成功', async t => {
    let beforeTeardown;
    const original = manager.deleteUserData;
    t.after(() => { manager.deleteUserData = original; });
    manager.deleteUserData = async () => {
      beforeTeardown = { auth: (await me(alice)).status, jobs: await tasks() };
      return original();
    };
    respond = ({ action, requestId }) => [200, { action, requestId, status: 'pending' }];
    const res = await post({}, alice.cookie, {}, '/account/delete');
    assert.equal(beforeTeardown.auth, 401);
    assert.equal(beforeTeardown.jobs[0].action, 'exit');
    assert.match(await res.text(), /学习.*待重试/);
    assert.equal(await app.admin.getUser(alice.userId), null);
    const job = (await tasks())[0];
    assert.equal(job.requestId, beforeTeardown.jobs[0].requestId);
    const sent = calls[0].body;
    assert.ok(sent.reason);
    assert.equal(sent.requestId, job.requestId);
    assert.equal(sent.actor, alice.userId);
    assert.equal(sent.tenantId, alice.tenantId);
    assert.equal(sent.action, 'exit');
    await app.close();
    await start();
    respond = () => [200, { action: 'exit', requestId: 'mismatch', status: 'completed' }];
    assert.equal((await retry(job.requestId)).status, 202);
    respond = completed;
    assert.equal((await retry(job.requestId)).status, 200);
    assert.deepEqual(calls.at(-1).body, sent);
    assert.deepEqual(await tasks(), []);
    assert.equal((await retry(job.requestId)).status, 404);
    const { rows } = await pool.query("SELECT actor_user_id, target_id, metadata FROM audit_log WHERE action = 'learning.sync' ORDER BY id");
    assert.equal(rows.at(-1).metadata.status, 'completed');
    assert.equal(rows.at(-1).metadata.retryBy, admin.userId);
    assert.equal(JSON.stringify(rows).includes(alice.tenantId), false);
    assert.equal((await me(owner)).status, 200);
  });

  test('删除实例出错保留停用账号，拒绝重启和提权，管理员重试删除仅投递一次退出', async t => {
    const original = manager.deleteUserData;
    t.after(() => { manager.deleteUserData = original; });
    manager.deleteUserData = async () => { throw new Error('runtime offline'); };
    respond = completed;
    const res = await change(alice, 'delete');
    assert.match(res.headers.get('location'), /error=/);
    assert.equal((await me(alice)).status, 401);
    assert.equal((await app.admin.getUser(alice.userId)).status, 'disabled');
    for (const action of ['enable', 'promote']) assert.match((await change(alice, action)).headers.get('location'), /error=/);
    manager.deleteUserData = original;
    assert.equal((await change(alice, 'delete')).headers.get('location'), '/admin?ok=deleted');
    assert.equal(await app.admin.getUser(alice.userId), null);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].body.actor, admin.userId);
    assert.equal(calls[0].body.action, 'exit');
    assert.deepEqual(await tasks(), []);
  });

  test('会话校验跨进程反映停用状态，迟到的登录不能给已停用账号签发可复活的会话', async t => {
    const old = process.env.YX_SESSION_CACHE_TTL_MS;
    process.env.YX_SESSION_CACHE_TTL_MS = '60000';
    t.after(() => {
      if (old === undefined) delete process.env.YX_SESSION_CACHE_TTL_MS;
      else process.env.YX_SESSION_CACHE_TTL_MS = old;
    });
    await app.close();
    await start();
    assert.equal((await me(alice)).status, 200);
    // 另一个进程提交停用事务，本进程没有机会主动清缓存。
    await pool.query("UPDATE users SET status = 'disabled' WHERE id = $1", [alice.userId]);
    assert.equal((await me(alice)).status, 401);
    await assert.rejects(app.auth.sessionStore.create(alice), { code: 'account_disabled' });
  });

  test('同一账号重试互斥，投递中的账号不会阻断其他账号', { timeout: 8000 }, async () => {
    respond = () => [503, {}];
    await change(alice, 'disable');
    const [{ requestId }] = await tasks();
    const blocked = Promise.withResolvers(), release = Promise.withResolvers();
    respond = async body => {
      if (body.requestId === requestId) {
        blocked.resolve();
        await release.promise;
      }
      return completed(body);
    };
    const inFlight = retry(requestId);
    await blocked.promise;
    try {
      assert.equal((await retry(requestId)).status, 409);
      assert.equal((await change(owner, 'disable')).headers.get('location'), '/admin?ok=disabled');
      assert.equal(calls.filter(c => c.body.requestId === requestId).length, 2);
    } finally {
      release.resolve();
      await inFlight;
    }
    assert.deepEqual(await tasks(), []);
  });

  test('已迁移但尚未配管理密钥的旧部署保留任务，补配后后台可处理', async () => {
    const legacy = new AdminService({ pool, manager, usage: new MockUsageReader() });
    await assert.rejects(legacy.learning(admin, { action: 'status' }), { code: 'service_unavailable' });
    await legacy.setDisabled(admin, alice.userId, true, '127.0.0.1');
    const result = await legacy.deleteUser(admin, owner.userId, 'admin', '127.0.0.1');
    assert.equal(result.learningPending, true);
    assert.equal(calls.length, 0);
    assert.deepEqual((await tasks()).map(t => t.action), ['disable', 'exit']);
    respond = completed;
    const { deliverLearningTask } = await import('../src/admin/learning-tasks.ts');
    assert.equal(await deliverLearningTask(pool, config.learningAdmin), 'completed');
    assert.equal(await deliverLearningTask(pool, config.learningAdmin), 'completed');
    assert.equal(await deliverLearningTask(pool, config.learningAdmin), null);
    assert.deepEqual(calls.map(c => c.body.tenantId), [alice.tenantId, owner.tenantId]);
    assert.deepEqual(await tasks(), []);
  });

  test('未迁移 016 时拒绝管理员和本人删除，保留原身份、会话、实例与审计状态', async t => {
    // 仅切换本测试独占 schema 里的表名，模拟旧库缺少退出队列。
    await pool.query('ALTER TABLE learning_account_tasks RENAME TO uninstalled_tasks');
    t.after(() => pool.query('ALTER TABLE uninstalled_tasks RENAME TO learning_account_tasks'));
    const teardown = t.mock.method(manager, 'deleteUserData');
    assert.equal((await change(alice, 'delete')).headers.get('location'), '/admin?error=service_unavailable');
    assert.equal((await post({}, alice.cookie, {}, '/account/delete')).status, 503);
    for (const learningAdmin of [null, config.learningAdmin]) {
      const service = new AdminService({ pool, manager, usage: new MockUsageReader(), learningAdmin });
      for (const [actor, by] of [[admin, 'admin'], [alice, 'self']]) {
        await assert.rejects(service.deleteUser(actor, alice.userId, by, '127.0.0.1'),
          err => err.code === 'service_unavailable' && err.message.includes('016'));
      }
    }
    assert.equal(calls.length, 0);
    assert.equal(teardown.mock.callCount(), 0);
    assert.equal((await app.admin.getUser(alice.userId)).status, 'active');
    assert.equal((await me(alice)).status, 200);
    assert.equal((await pool.query('SELECT 1 FROM audit_log')).rowCount, 0);
  });

  test('任务插入失败回滚整个账号变更，停用和注销均不提前撤权或销毁实例', async t => {
    await pool.query('ALTER TABLE learning_account_tasks ADD CONSTRAINT simulate_failure CHECK (false)');
    t.after(() => pool.query('ALTER TABLE learning_account_tasks DROP CONSTRAINT simulate_failure'));
    const stop = t.mock.method(manager, 'stopInstance');
    const teardown = t.mock.method(manager, 'deleteUserData');
    for (const action of ['disable', 'delete']) {
      assert.match((await change(alice, action)).headers.get('location'), /error=/);
      assert.equal((await me(alice)).status, 200);
      assert.equal((await app.admin.getUser(alice.userId)).status, 'active');
    }
    assert.equal(stop.mock.callCount() + teardown.mock.callCount(), 0);
    assert.equal(calls.length, 0);
    assert.deepEqual(await tasks(), []);
  });
});
