/** 试点跨模块回归。签发模拟实例 JWT，所有数据位于独立目录，PG 用独立 schema。 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync, rmSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { signToken } from './context-helpers.mjs';
import { buildApp } from '../src/app.ts';
import { JsonlContextStore, PostgresContextStore } from '../src/context/store.ts';
import { MemoryAuthStore } from '../src/auth/store.ts';
import { LocalStorageDriver } from '../src/storage/index.ts';
import { LogSmsSender } from '../src/auth/sms.ts';
import { learningConfig } from '../src/learning/model.ts';
import { runDueReviews } from '../src/learning/review.ts';

process.env.YX_LEARNING_AUTO_REVIEW = 'on';
const admin = randomUUID();
process.env.YX_LEARNING_ADMIN_KEY = admin;
const actor = 'test-admin';
const secret = '活动前发放蓝色通知单';
const add = (content) => ({ target: 'user', action: 'add', content });
const method = {
  action: 'create',
  name: 'rain',
  title: '雨天安排',
  description: '天气变化时调整行程',
  body: '先确认备用教室，再通知家长。',
};
const plan = (obj) => ({
  content: JSON.stringify(obj),
  model: 'test',
  durationMs: 5,
  usage: { promptTokens: 123, completionTokens: 21 },
});
const request = () => ({ requestId: randomUUID() });
async function fixture(t, pg = false) {
  const dir = mkdtempSync(join(tmpdir(), 'yx-pilot-'));
  const file = join(dir, 'context.jsonl');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let store = new JsonlContextStore(file);
  if (pg) {
    const { createPool } = await import('../src/db/pool.ts');
    const schema = 'pilot_' + randomUUID().replaceAll('-', '');
    const pool = createPool(process.env.YX_TEST_DATABASE_URL, { options: '-c search_path=' + schema });
    await pool.query('CREATE SCHEMA ' + schema);
    t.after(async () => {
      try {
        await pool.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
      } finally {
        await pool.end();
      }
    });
    await pool.query(readFileSync(new URL('../migrations/015_context_hub.sql', import.meta.url), 'utf8'));
    store = new PostgresContextStore(pool);
  }
  const clock = { at: Date.parse('2026-12-21T10:00:00+08:00') };
  const now = () => clock.at;
  let calls = 0;
  const llm = async () => {
    calls++;
    return plan({ memory: [add(secret)], methods: [method], note: '只是说明' });
  };
  const app = buildApp({
    contextStore: store,
    storage: new LocalStorageDriver(),
    authStore: new MemoryAuthStore(),
    smsSender: new LogSmsSender(),
    drivers: { storage: 'local', authStore: 'memory' },
    learningLlm: llm,
    learningNow: now,
    learningWorker: false,
  });
  t.after(() => app.close());
  async function send(method, url, headers, payload, status = 200) {
    const r = await app.inject({ method, url, headers, payload });
    assert.equal(r.statusCode, status, method + ' ' + url + ' ' + r.body.slice(0, 250));
    return r.json();
  }
  const manage = (action, extra = {}, status = 200, key = admin) =>
    send(
      'POST',
      '/internal/learning/admin',
      { 'x-yx-learning-admin-key': key },
      { actor, action, tenantId: 'alpha', reason: '合成试点', ...request(), ...extra },
      status,
    );
  const policy = (maxMode = 'shadow', extra = {}) => manage('policy', { maxMode, expectedRevision: 0, ...extra });
  const member = (role, expectedRevision = 0, tenantId = 'beta') =>
    manage('member', { role, tenantId, orgTenantId: 'alpha', expectedRevision });
  const run = (model = llm) => runDueReviews({ store, now, config: learningConfig(), llm: model });
  function client(tenant) {
    const headers = { authorization: 'Bearer ' + signToken(tenant) };
    const call = (path, payload, status = 200, agent = false, method = payload === undefined ? 'GET' : 'POST') =>
      send(method, '/api/learning/' + path, agent ? { ...headers, 'x-yx-actor': 'agent' } : headers, payload, status);
    const get = () => call('settings');
    const consent = async (scope, mode = 'shadow', allowedTypes) => {
      const { reviewToken, policyRevision } = await get();
      return call('consent', { ...request(), scope, mode, reviewToken, policyRevision, allowedTypes });
    };
    const queue = async (status = 202, extra = {}) => {
      const { reviewToken, epoch } = await get();
      return call(
        'reviews',
        {
          sessionId: 'session',
          digest: '【用户】以后都要提前发蓝色通知单。',
          reviewMemory: true,
          reviewSkills: true,
          reviewToken,
          settingsEpoch: epoch,
          ...extra,
        },
        status,
        true,
      );
    };
    const candidates = async () => (await call('candidates')).candidates;
    const decide = (item, choice, status = 200) =>
      call(
        'candidates/' + item.id + '/decision',
        { version: item.version, baseVersion: item.baseVersion, ...request(), decision: 'accept', ...choice },
        status,
      );
    return { get, call, consent, queue, candidates, decide };
  }
  const a = client('alpha'),
    b = client('beta'),
    other = client('other');
  const grant = async (mode = 'shadow') => {
    await policy(mode);
    await a.consent('org', mode);
    await a.consent('personal', mode);
  };
  return { a, b, other, client, manage, policy, member, grant, run, store, clock, app, file, calls: () => calls };
}

test('全局休眠：未入校租户 settings 关闭、快照为空、Agent 写入与复盘全部拒绝', async (t) => {
  const { app, manage } = await fixture(t);
  // 未入校（无平台策略行）的租户是评审探针场景：默认全局休眠。
  const headers = { authorization: 'Bearer ' + signToken('other'), 'x-yx-actor': 'agent', 'x-yx-learning-client': 'pilot-v1' };
  const read = async (path) => (await app.inject({ method: 'GET', url: '/api/learning/' + path, headers })).json();
  const write = async (path, payload) =>
    app.inject({ method: 'POST', url: '/api/learning/' + path, headers, payload });

  const settings = await read('settings');
  assert.equal(settings.enabled, false);
  assert.equal(settings.effectiveMode, 'off');
  assert.equal(settings.enrolled, false);
  assert.ok(settings.reasonCodes.includes('not_enrolled'));
  assert.equal(settings.canSubmitReview, false);

  // 快照不注入任何内容。
  const snap = await read('snapshot');
  assert.equal(snap.prompt, '');
  assert.deepEqual(snap.methods, []);
  assert.deepEqual(snap.memory, []);
  assert.equal(snap.enabled, false);

  // Agent 写 memory 被拒绝，且不留任何内容。
  const mem = await write('memory', { target: 'user', operations: [{ action: 'add', content: '以后方案封面不放价格' }] });
  assert.equal(mem.statusCode, 403);
  assert.equal(mem.json().error, 'learning_disabled');
  // 用户身份读取库内容确认没有任何残留（Agent 的读取本身也被休眠拦截）。
  const mine = (await app.inject({ method: 'GET', url: '/api/learning/memory', headers: { authorization: headers.authorization } })).json();
  assert.deepEqual(mine.memory[0].entries, []);

  // Agent 建方法被拒绝。
  const method = await write('methods', { action: 'create', name: 'probe-method', title: '测试方法', description: '测试用', body: '步骤一。' });
  assert.equal(method.statusCode, 403);

  // 复盘不入队。
  const review = await write('reviews', { sessionId: 'session', digest: '【用户】以后都要先发通知单', reviewMemory: true, reviewSkills: false });
  assert.equal(review.statusCode, 200);
  assert.equal(review.json().queued, false);
  assert.equal(review.json().reason, 'disabled');

  // 未升级的旧客户端同样看到关闭状态。
  const legacy = (await app.inject({ method: 'GET', url: '/api/learning/snapshot', headers: { authorization: headers.authorization, 'x-yx-actor': 'agent' } })).json();
  assert.equal(legacy.enabled, false);
  assert.equal(legacy.prompt, '');

  // 管理动作的对象是入校企业，未入校租户的目录全程为空。
  assert.deepEqual((await manage('expiring')).items, []);
});

test('G1 平台授权、企业选择和本人选择独立，旧客户端不入队，过期降级，回执可重试', async (t) => {
  const { a, b, other, manage, policy, clock, store } = await fixture(t);
  await other.call('settings', { enabled: false }, 200, false, 'PATCH');
  await manage('policy', {}, 403, 'incorrect');
  const req = { ...request(), expiresAt: clock.at + 60_000 };
  const receipt = await policy('auto', req);
  assert.deepEqual(await policy('auto', req), receipt);
  assert.equal((await manage('receipt', req)).revision, 1);
  assert.equal((await manage('expiring')).items.length, 1);
  await manage('pause', { expectedRevision: 0 }, 409);
  assert.equal((await a.get()).canSubmitReview, false);
  await a.consent('org', 'auto');
  assert.equal((await a.queue(200)).queued, false);
  await a.consent('personal', 'shadow');
  assert.equal((await a.queue(200, { reviewToken: undefined })).queued, false);
  assert.equal((await store.list('tenant:alpha', 'learning_review')).length, 0);
  // 全局休眠：未入校的 b 与 other 都没有平台授权，effectiveMode 一律 off；Agent 写入被拒绝。
  assert.deepEqual(await Promise.all([a, b, other].map(async (c) => (await c.get()).effectiveMode)), [
    'shadow',
    'off',
    'off',
  ]);
  assert.equal((await b.get()).enabled, false);
  assert.ok((await b.get()).reasonCodes.includes('not_enrolled'));
  await b.call('memory', add('主动保存'), 403, true);
  assert.equal((await b.queue(200)).queued, false);
  await a.call('consent', { scope: 'org' }, 403, true);
  await a.call('metrics', undefined, 403, true);
  await a.call('candidates', undefined, 403, true);
  clock.at += 60_000;
  assert.equal((await a.get()).effectiveMode, 'manual');
  assert.ok((await a.get()).reasonCodes.includes('expired'));
});

for (const pg of [false, true])
  test(
    'G2/G5 观察不污染，人工决定幂等，统计对账 ' + (pg ? 'PostgreSQL' : 'JSONL'),
    { skip: pg && !process.env.YX_TEST_DATABASE_URL },
    async (t) => {
      const { a, grant, run, manage, store } = await fixture(t, pg);
      await grant();
      const before = await a.call('snapshot');
      await a.queue();
      await run();
      assert.deepEqual(await a.call('snapshot'), before);
      assert.equal((await a.call('method-search?q=rain')).total, 0);
      assert.equal((await a.call('ledger')).entries.length, 0);
      const [job] = await store.list('tenant:alpha', 'learning_review');
      assert.equal(job.record.digest, '');
      assert.equal(job.record.note, '只是说明');
      assert.deepEqual(job.record.rejected, []);
      assert.match((await a.call('notices?sessionId=session')).notices[0].lines[0], /待核实/);
      const rows = await a.candidates();
      assert.equal(rows.length, 2);
      const pref = rows.find((c) => c.type === 'preference'),
        skill = rows.find((c) => c.type === 'method');
      const choice = { decision: 'edit', content: '改用绿色通知单', ...request() };
      await Promise.all([a.decide(pref, choice), a.decide(pref, choice)]);
      await a.decide(skill, { decision: 'reject', reason: 'scope' });
      assert.equal((await a.call('ledger')).entries.length, 1);
      const after = await a.call('snapshot');
      assert.match(after.prompt, /改用绿色/);
      assert.equal(after.methods.length, 0);
      const stats = await a.call('metrics?day=2026-12-21');
      assert.equal(stats.usage.calls, 1);
      assert.equal(stats.usage.promptTokens, 123);
      assert.equal(stats.cost.estimated, null);
      assert.deepEqual(await manage('metrics'), stats);
      assert.doesNotMatch(JSON.stringify(stats), /通知单|雨天|教室|只是说明/);
    },
  );

test('G3 私有记忆与同名方法隔离，主动共享后管理员核实，撤权对下载、目录、会话及任务同时生效', async (t) => {
  const { a, b, other, member, grant, run, calls } = await fixture(t);
  // 未入校的 b 处于全局休眠，写入被拒绝，任何内容都不会残留。
  await b.call('memory', add('加入前的个人资料'), 403);
  await grant();
  await member('editor');
  await b.consent('personal');
  await a.call('memory', add(secret));
  await a.call('methods', method, 201);
  await b.call('methods', { ...method, body: '自己的备用安排' }, 201);
  await b.call('consent', { scope: 'org' }, 403);
  await b.call('metrics', undefined, 403);
  for (const c of [b, other]) assert.doesNotMatch((await c.call('snapshot')).prompt, /蓝色|加入前/);
  await a.call('share', {
    reviewToken: (await a.get()).reviewToken,
    fingerprint: (await a.call('methods/rain?full=1')).method.fingerprint,
    target: 'method',
    name: 'rain',
    version: 1,
    confirm: true,
    ...request(),
  });
  const [shared] = await a.candidates();
  assert.equal(shared.scope, 'shared');
  assert.equal((await b.candidates()).length, 0);
  await b.decide(shared, {}, 403);
  await a.decide(shared);
  const names = (await b.call('snapshot')).methods.map((m) => m.name);
  assert.deepEqual(names.sort(), ['rain', 'shared.rain']);
  assert.match((await b.call('methods/shared.rain?use=1')).content, /备用教室/);
  assert.match((await b.call('methods/rain?full=1')).method.body, /自己的备用/);
  await other.call('methods/shared.rain?full=1', undefined, 404);
  const old = (await b.get()).scopeKey;
  await b.queue();
  await member('removed', 1);
  assert.notEqual((await b.get()).scopeKey, old);
  for (const path of [
    'methods/shared.rain?full=1',
    'methods/shared.rain?file=references/a.md',
    'ledger',
    'memory',
    'reviews',
    'candidates',
    'notices?sessionId=session',
  ])
    await b.call(path, undefined, 403);
  assert.equal((await b.call('snapshot')).prompt, '');
  await run();
  assert.equal(calls(), 0);
  assert.match((await a.call('snapshot')).prompt, /蓝色/);
});

test('G4 暂停重开、补读、截断补救和写回各自受当前版本控制', async (t) => {
  const { a, grant, run, manage, store } = await fixture(t);
  await grant('auto');
  await a.call('methods', method, 201);
  let revision = 1;
  const toggle = async () => {
    await manage('pause', { expectedRevision: revision++ });
    await manage('resume', { expectedRevision: revision++ });
  };
  const old = await a.get();
  await a.queue();
  await toggle();
  await run(async () => assert.fail('不应调模型'));
  assert.equal((await a.queue(200, { reviewToken: old.reviewToken })).queued, false);
  for (const result of [
    plan({ need_full: ['rain'] }),
    { ...plan({ memory: [add(secret)] }), truncated: true },
    plan({ memory: [add(secret)] }),
  ]) {
    await a.queue();
    let calls = 0;
    await run(async () => {
      calls++;
      await toggle();
      return result;
    });
    assert.equal(calls, 1);
    assert.equal((await a.call('snapshot')).prompt, '');
  }
  assert.ok(
    (await store.list('tenant:alpha', 'learning_review')).every(
      (r) => r.record.status === 'superseded' && !r.record.digest,
    ),
  );
});

test('受控前台需要确认，类型限制与平台变更对老候选生效', async (t) => {
  const { a, grant, manage } = await fixture(t);
  await grant('auto');
  await a.consent('personal', 'manual', ['preference']);
  const { reviewToken } = await a.get();
  await a.call('memory', { ...add(secret), approved: true }, 409, true);
  const pending = await a.call('memory', { ...add(secret), reviewToken }, 200, true);
  assert.equal(pending.pending, true);
  assert.equal((await a.call('snapshot')).prompt, '');
  await a.call('methods', { ...method, reviewToken }, 403, true);
  await a.call('material-methods', { name: 'm', title: '流程', text: '正文', source: '手册', reviewToken }, 403, true);
  const [row] = await a.candidates();
  await manage('policy', { expectedRevision: 1, maxMode: 'shadow' });
  await a.decide(row, {}, 409);
  assert.equal((await a.call('ledger')).entries.length, 0);
});

test('G4 预览绑定主体和内容，个人清除不影响已共享资产，企业清除不删除成员数据', async (t) => {
  const { a, b, grant, member, store, file, run, calls } = await fixture(t);
  await grant();
  await member('admin');
  await b.consent('personal');
  await a.call('memory', add(secret));
  await b.call('memory', add('另一位成员的私人笔记'));
  await a.call('share', {
    reviewToken: (await a.get()).reviewToken,
    target: 'user',
    content: secret,
    confirm: true,
    ...request(),
  });
  await b.decide((await b.candidates())[0]);
  const queue = await a.queue();
  const scope = 'personal';
  const { previewId } = await a.call('purge/preview', { scope });
  const body = { previewId, scope, confirm: true, ...request() };
  const receipt = await a.call('purge', body);
  assert.equal(receipt.status, 'completed');
  assert.equal((await a.call('purge', body)).id, receipt.id);
  assert.equal((await a.call('purge/' + receipt.id)).status, 'completed');
  assert.equal((await a.get()).enabled, false);
  assert.equal((await a.get()).canSubmitReview, false);
  await run();
  assert.equal(calls(), 0);
  assert.equal((await store.list('system:learning', 'learning_queue')).length, 0);
  assert.equal(await store.get('tenant:alpha', 'learning_review', queue.jobId), null);
  const restarted = new JsonlContextStore(file);
  for (const kind of ['learning_memory', 'learning_candidate', 'learning_method', 'learning_review', 'learning_ledger'])
    assert.equal((await restarted.list('tenant:alpha', kind)).length, 0);
  const snapshot = await b.call('snapshot');
  assert.match(snapshot.prompt, /蓝色/);
  assert.match(snapshot.prompt, /私人笔记/);
  const shared = await b.call('purge/preview', { scope: 'shared' });
  const result = await b.call('purge', { scope: 'shared', previewId: shared.previewId, ...request(), confirm: true });
  assert.equal(result.status, 'completed');
  assert.equal((await b.call('purge/' + result.id)).status, 'completed');
  assert.equal((await b.call('memory')).memory[0].entries[0], '另一位成员的私人笔记');
  assert.equal((await b.get()).canSubmitReview, false);
});

test('组织选择 Auto 需要个人单独同意，不能自动发布旧建议', async (t) => {
  const { a, grant, run } = await fixture(t);
  await grant('auto');
  await a.consent('personal', 'shadow');
  await a.queue();
  await run();
  const [old] = await a.candidates();
  await a.consent('personal', 'auto', ['method']);
  assert.equal((await a.call('snapshot')).prompt, '');
  assert.equal((await a.call('ledger')).entries.length, 0);
  await a.queue();
  await run();
  assert.equal((await a.call('methods')).methods.length, 1);
  assert.equal((await a.call('memory')).memory[0].entries.length, 0);
  assert.equal((await a.call('ledger')).entries.length, 1);
  assert.ok(old);
});

test('账号停用、恢复、删除和同一请求重试只作用于目标成员', async (t) => {
  const { a, b, grant, manage, member, store } = await fixture(t);
  await grant();
  // 未入校的 b 处于全局休眠，写入被 403 拒绝（409 只用于已入校未同意的拦截）。
  await b.call('memory', add('旧版个人记录'), 403);
  await member('editor');
  await b.consent('personal');
  await b.call('memory', add('新机构笔记'));
  await b.queue();
  await manage('disable', { tenantId: 'beta' });
  await b.call('ledger', undefined, 403);
  assert.equal((await b.get()).enabled, false);
  await manage('enable', { tenantId: 'beta' });
  assert.equal((await b.get()).canSubmitReview, false);
  const exit = { tenantId: 'beta', ...request() };
  const first = await manage('exit', exit);
  assert.deepEqual(await manage('exit', exit), first);
  assert.equal((await b.get()).enabled, false);
  assert.equal((await a.get()).effectiveMode, 'shadow');
  assert.deepEqual(await store.scopes('learning_memory'), []);
  assert.deepEqual(await store.scopes('learning_queue'), []);
});

test('改组后旧候选不能发布，返回原账号只取回原来的私有数据，原关闭状态不变', async (t) => {
  const { grant, a, b, member, manage, store } = await fixture(t);
  // 全局休眠后未入校不能写入，而「返回原账号只取回原来的私有数据」依赖试点前的遗留数据。
  // 已入校的账号不能离开自己企业加入别家（admin 明确拒绝），所以这里直接落库模拟试点前的既有数据。
  await store.put('tenant:beta', 'learning_memory', 'user', { target: 'user', entries: ['旧账号专属'] }, 0);
  await b.call('settings', { enabled: false }, 200, false, 'PATCH');
  await grant();
  await member('editor');
  assert.equal((await b.get()).effectiveMode, 'off');
  await b.consent('personal', 'manual');
  await b.call('memory', add(secret));
  await b.call('share', {
    reviewToken: (await b.get()).reviewToken,
    target: 'user',
    content: secret,
    ...request(),
    confirm: true,
  });
  const [row] = await a.candidates();
  await member('viewer', 1);
  await member('editor', 2);
  await a.decide(row, {}, 409);
  await manage('member', { tenantId: 'beta', role: 'owner', orgTenantId: 'beta', expectedRevision: 3 });
  assert.equal((await b.get()).enabled, false);
  assert.deepEqual((await b.call('memory')).memory[0].entries, ['旧账号专属']);
  assert.equal((await a.call('snapshot')).prompt, '');
});

test('清除个人数据后未发布的共享建议不得复活，已采纳项按组织所有权处理', async (t) => {
  const { grant, a, b, member } = await fixture(t);
  await grant();
  await member('editor');
  await b.call('memory', add(secret));
  await b.call('share', {
    reviewToken: (await b.get()).reviewToken,
    target: 'user',
    content: secret,
    ...request(),
    confirm: true,
  });
  const [item] = await a.candidates();
  const { previewId } = await b.call('purge/preview', { scope: 'personal' });
  await b.call('purge', { previewId, scope: 'personal', confirm: true, ...request() });
  assert.deepEqual(await a.candidates(), []);
  await b.consent('personal');
  await a.decide(item, {}, 404);
  assert.equal((await a.call('snapshot')).prompt, '');
});

test('新旧 Host 协商，未升级看不到可上报的 enabled，明确授权后也不能旧版上报', async (t) => {
  const { grant, app, store } = await fixture(t);
  const headers = { authorization: 'Bearer ' + signToken('alpha'), 'x-yx-actor': 'agent' };
  async function read(path, modern = false) {
    return (
      await app.inject({
        method: 'GET',
        url: '/api/learning/' + path,
        headers: modern ? { ...headers, 'x-yx-learning-client': 'pilot-v1' } : headers,
      })
    ).json();
  }
  for (const enrolled of [false, true]) {
    if (enrolled) await grant();
    for (const path of ['settings', 'snapshot']) {
      const legacy = await read(path);
      assert.equal(legacy.enabled, false);
      assert.equal(legacy.canSubmitReview, false);
      assert.ok(!legacy.reviewToken);
      const current = await read(path, true);
      // 全局休眠：未入校时新客户端同样看到 enabled false，入校后才按三层模式生效。
      assert.equal(current.enabled, enrolled);
      assert.equal(current.canSubmitReview, enrolled);
    }
  }
  assert.equal((await store.list('tenant:alpha', 'learning_review')).length, 0);
});

test('方法共享和按名称管理绑定首次选择的企业、授权版本和完整内容', async (t) => {
  const { a, b, member, grant, manage } = await fixture(t);
  await grant();
  await member('editor');
  await b.call('methods', method, 201);
  const { reviewToken } = await b.get();
  const { fingerprint } = (await b.call('methods')).methods[0];
  const body = { target: 'method', name: 'rain', version: 1, reviewToken, fingerprint, confirm: true, ...request() };
  await b.call('share', { ...body, fingerprint: 'wrong' }, 409);
  await b.call('methods/rain/pin', { pinned: true, reviewToken, fingerprint: 'wrong' }, 409);
  await b.call('methods/rain/lock', { locked: true, reviewToken, fingerprint }, 200);
  await b.call('share', body, 409);
  await manage('policy', { tenantId: 'other', maxMode: 'shadow', expectedRevision: 0 });
  await manage('member', { tenantId: 'beta', orgTenantId: 'other', role: 'editor', expectedRevision: 1 });
  await b.call('methods', { ...method, body: '另一家机构自己的安排' }, 201);
  await b.call('methods/rain/archive', { reviewToken, fingerprint }, 409);
  await b.call('share', body, 403);
  assert.deepEqual(await a.candidates(), []);
});

test('成员降级保留原类型限制，迁移后旧用量不计入新机构', async (t) => {
  const { a, b, other, member, grant, manage, run } = await fixture(t);
  await grant();
  await member('editor');
  await b.call('methods', method, 201);
  await b.consent('personal', 'shadow', ['preference']);
  await b.queue();
  await run();
  await member('viewer', 1);
  const view = await b.get();
  assert.deepEqual(view.allowedTypes, ['preference']);
  assert.equal(view.canSubmitReview, false);
  assert.deepEqual((await b.call('snapshot')).methods, []);
  await manage('policy', { tenantId: 'other', maxMode: 'shadow', expectedRevision: 0 });
  await manage('member', { tenantId: 'beta', orgTenantId: 'other', role: 'editor', expectedRevision: 2 });
  assert.equal((await a.call('metrics')).usage.calls, 1);
  assert.equal((await other.call('metrics')).usage.calls, 0);
});

test('平台授权到期时在途任务计入过期，不与人工暂停混算', async (t) => {
  const { a, policy, clock, run, calls } = await fixture(t);
  await policy('auto', { expiresAt: clock.at + 1000 });
  await a.consent('org');
  await a.consent('personal');
  await a.queue();
  clock.at += 1001;
  await run();
  assert.equal(calls(), 0);
  const { reviews } = await a.call('metrics');
  assert.equal(reviews.expired, 1);
  assert.equal(reviews.cancelled, 0);
});

test('旧条目原地盘点和迁移可重放，撤销链可用，外存回执可清理旧备份', async (t) => {
  const { inventory, exportReceipts, replayReceipts } = await import('../scripts/learning-maintenance.mjs');
  const { copyFileSync } = await import('node:fs');
  const { a, store, file, grant } = await fixture(t);
  await grant();
  const before = { target: 'user', entries: [] },
    after = { target: 'user', entries: [secret] };
  await store.put('tenant:alpha', 'learning_memory', 'user', after, 0);
  await store.put(
    'tenant:alpha',
    'learning_ledger',
    'lg_old',
    {
      id: 'lg_old',
      actor: 'user',
      action: 'memory',
      target: { kind: 'memory', id: 'user' },
      before,
      after,
      summary: '旧记录',
      at: 1,
    },
    0,
  );
  const saved = readFileSync(file, 'utf8');
  const readOnly = new JsonlContextStore(file, { readOnly: true });
  assert.equal((await inventory(readOnly))[0].missing, 1);
  assert.equal(readFileSync(file, 'utf8'), saved);
  const [row] = await inventory(store, true);
  assert.equal(row.updated, 1);
  assert.deepEqual(row.before, row.after);
  assert.equal((await inventory(store, true))[0].updated, 0);
  await a.call('ledger/lg_old/rollback', { reason: 'cleanup' });
  assert.equal((await a.call('memory')).memory[0].entries.length, 0);
  await a.call('memory', add(secret));
  await a.call('ledger/lg_old/rollback', {}, 409);
  await a.call('memory', add('旧备份的个人内容'));
  copyFileSync(file, file + '.bak');
  const scope = 'personal';
  const { previewId } = await a.call('purge/preview', { scope });
  await a.call('purge', { scope, previewId, ...request(), confirm: true });
  const output = file + '.receipts';
  assert.equal((await exportReceipts(store, output)).exported, 1);
  assert.doesNotMatch(readFileSync(output, 'utf8'), /旧备份|通知单/);
  const restored = new JsonlContextStore(file + '.bak');
  assert.equal((await replayReceipts(restored, output)).replayed, 1);
  assert.deepEqual(await restored.list('tenant:alpha', 'learning_memory'), []);
  assert.deepEqual(await restored.list('tenant:alpha', 'learning_ledger'), []);
});

function enableBeta(t) {
  const prior = process.env.YX_LEARNING_BETA_OPT_IN;
  t.after(() => {
    if (prior === undefined) delete process.env.YX_LEARNING_BETA_OPT_IN;
    else process.env.YX_LEARNING_BETA_OPT_IN = prior;
  });
  process.env.YX_LEARNING_BETA_OPT_IN = 'on';
}

test('内测入口只展示选择。企业及个人分别同意前，学习关闭且禁止写入、复盘和自动采纳', async (t) => {
  const { client, other, calls, store } = await fixture(t);
  const tenant = 't_1234567890abcdef';
  const a = client(tenant);
  assert.equal((await a.get()).enrolled, false);
  enableBeta(t);
  for (const outside of [other, client('__prewarm__')]) assert.equal((await outside.get()).enrolled, false);
  const first = await a.get();
  assert.equal(first.enrolled, true);
  assert.equal(first.canManageOrg, true);
  assert.equal(first.enabled, false);
  assert.equal(first.effectiveMode, 'off');
  assert.equal(first.canAutoApply, false);
  assert.equal(first.orgMode, 'off');
  assert.equal(first.memberMode, 'off');
  assert.equal(first.maxMode, 'shadow');
  assert.ok(first.reasonCodes.includes('org_consent_required'));
  assert.ok(first.reasonCodes.includes('member_consent_required'));
  assert.equal((await store.scopes('learning_policy')).length, 0);
  assert.equal((await store.scopes('learning_consent')).length, 0);
  const post = (scope, mode, agent = false) =>
    a.call('consent', { ...request(), scope, mode, reviewToken: first.reviewToken, policyRevision: 0 }, 403, agent);
  await post('org', 'shadow', true);
  await post('org', 'auto');
  await post('personal', 'shadow');
  await a.call('memory', { target: 'user', operations: [add(secret)] }, 403, true);
  assert.equal((await a.queue(200)).queued, false);
  await a.consent('org', 'shadow');
  assert.equal((await a.get()).enabled, false);
  assert.equal((await a.queue(200)).queued, false);
  await a.call('consent', { ...request(), scope: 'personal', mode: 'shadow', reviewToken: first.reviewToken, policyRevision: 0 }, 409);
  await a.consent('personal', 'manual');
  assert.equal((await a.get()).effectiveMode, 'manual');
  assert.equal((await a.get()).canSubmitReview, false);
  await a.consent('personal', 'shadow', ['preference']);
  const both = await a.get();
  assert.equal(both.canSubmitReview, true);
  assert.equal(both.canAutoApply, false);
  assert.deepEqual(both.allowedTypes, ['preference']);
  assert.equal((await client('t_fedcba0987654321').get()).enabled, false);
  await a.consent('personal', 'off');
  assert.equal((await a.get()).enabled, false);
  await a.consent('personal', 'shadow');
  await a.consent('org', 'off');
  assert.equal((await a.get()).enabled, false);
  assert.equal(calls(), 0);
});

test('已授权的云租户保留观察模式，尊重平台暂停、关闭及成员停用', async (t) => {
  const { client, manage } = await fixture(t);
  const tenantId = 't_abcdef1234567890';
  const a = client(tenantId);
  await manage('policy', { tenantId, expectedRevision: 0, maxMode: 'shadow' });
  await a.consent('org');
  await a.consent('personal');
  const old = await a.get();
  enableBeta(t);
  assert.deepEqual(await a.get(), old);
  await manage('pause', { tenantId, expectedRevision: 1 });
  assert.equal((await a.get()).enabled, false);
  await manage('resume', { tenantId, expectedRevision: 2 });
  await manage('policy', { tenantId, expectedRevision: 3, maxMode: 'off' });
  assert.equal((await a.get()).enabled, false);
  const otherId = 't_aaaaaaaaaaaaaaaa';
  await manage('disable', { tenantId: otherId, expectedRevision: 0 });
  const stopped = await client(otherId).get();
  assert.equal(stopped.enrolled, false);
  assert.equal(stopped.canManageOrg, false);
  assert.equal(stopped.enabled, false);
});
