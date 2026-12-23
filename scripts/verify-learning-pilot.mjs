/** 真实 Spawner 会话 → 内网策略 → 已签名的工作台学习请求。只用临时 schema、随机密钥、回环端口和合成数据。 */
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadConfig } from '../services/spawner/src/config.ts';
import { createPool } from '../services/spawner/src/db.ts';
import { runMigrations } from '../services/spawner/src/migrate.ts';
import { AdminService } from '../services/spawner/src/admin/service.ts';
import { MockUsageReader } from '../services/spawner/src/admin/usage.ts';
import { SessionStore } from '../services/spawner/src/auth/sessions.ts';
import { createApp } from '../services/spawner/src/http/app.ts';
import { signTenantToken } from '../services/spawner/src/tenant-token.ts';
import { proofPath, signBrowser } from '../services/spawner/src/proxy/browser-proof.ts';

const key = () => randomBytes(32).toString('hex');
test('平台管理员开通，双重授权，成员共享，撤权，灰度回退', { skip: !process.env.YX_TEST_DATABASE_URL }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'yx-enterprise-'));
  const url = new URL(process.env.YX_TEST_DATABASE_URL);
  const schema = 'pilot_' + randomUUID().replaceAll('-', '');
  url.searchParams.set('options', '-c search_path=' + schema);
  const pool = createPool({ databaseUrl: url.href });
  await pool.query('CREATE SCHEMA ' + schema);
  t.after(async () => {
    try {
      await pool.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
    } finally {
      await pool.end();
      rmSync(dir, { recursive: true, force: true });
    }
  });
  await runMigrations(pool);
  await pool.query(
    readFileSync(new URL('../study-mock/server/migrations/015_context_hub.sql', import.meta.url), 'utf8'),
  );
  const browser = key(),
    adminKey = key(),
    secret = key();
  Object.assign(process.env, {
    NODE_ENV: 'test',
    TENANT_AUTH_MODE: 'required',
    TENANT_TOKEN_SECRET: secret,
    YX_BROWSER_PROOF_KEY: browser,
    YX_LEARNING_ADMIN_KEY: adminKey,
    YX_LEARNING_AUTO_REVIEW: 'on',
    YX_DATA_DIR: dir,
    YX_LOCAL_TRUST_BROWSER: '0',
  });
  const { buildApp } = await import('../study-mock/server/src/app.ts');
  const { PostgresContextStore } = await import('../study-mock/server/src/context/store.ts');
  const { MemoryAuthStore } = await import('../study-mock/server/src/auth/store.ts');
  const { LocalStorageDriver } = await import('../study-mock/server/src/storage/index.ts');
  const { LogSmsSender } = await import('../study-mock/server/src/auth/sms.ts');
  const { runDueReviews } = await import('../study-mock/server/src/learning/review.ts');
  const { learningConfig } = await import('../study-mock/server/src/learning/model.ts');
  const store = new PostgresContextStore(pool);
  const llm = async () => ({
    content: JSON.stringify({ memory: [{ target: 'user', action: 'add', content: '校方通知用短句' }] }),
    model: 'pilot',
    durationMs: 10,
    usage: null,
  });
  const backend = buildApp({
    contextStore: store,
    storage: new LocalStorageDriver(),
    authStore: new MemoryAuthStore(),
    smsSender: new LogSmsSender(),
    drivers: { storage: 'local', authStore: 'memory' },
    learningLlm: llm,
    learningWorker: false,
  });
  const base = await backend.listen({ host: '127.0.0.1', port: 0 });
  t.after(() => backend.close());
  const config = loadConfig({
    YX_DATABASE_URL: url.href,
    YX_PUBLIC_BASE_URL: 'http://127.0.0.1:1',
    YX_COOKIE_SECURE: 'false',
    YX_SESSION_SECRET: key(),
    YX_TENANT_TOKEN_SECRET: secret,
    YX_LEARNING_ADMIN_KEY: adminKey,
    YX_LEARNING_ADMIN_BASE_URL: base,
  });
  const manager = {
    async stopInstance() {},
    async deleteUserData() {
      return { instanceDestroyed: true, keyRevoked: true, volumeRemoved: true };
    },
  };
  const service = new AdminService({
    pool,
    manager,
    usage: new MockUsageReader(),
    learningAdmin: config.learningAdmin,
  });
  const spawner = createApp({ config, pool, admin: service, logger: () => {} });
  await new Promise((resolve) => spawner.server.listen(0, '127.0.0.1', resolve));
  t.after(() => spawner.close());
  const ids = ['admin', 'alpha', 'beta', 'other'];
  for (const id of ids)
    await pool.query("INSERT INTO users (id,tenant_id,username,password_hash,role) VALUES ($1,$2,$1,'x',$3)", [
      id,
      't_' + id,
      id === 'admin' ? 'admin' : 'user',
    ]);
  const admin = { userId: 'admin', username: 'admin', displayName: null, tenantId: 't_admin', role: 'admin' };
  const { token } = await new SessionStore(pool, 60).create(admin);
  async function response(res, status) {
    const data = await res.json();
    assert.equal(res.status, status, JSON.stringify(data).slice(0, 260));
    return data;
  }
  async function platform(action, params = {}, status = 200) {
    const json = { action, userId: 'alpha', requestId: randomUUID(), ...params };
    return response(
      await fetch('http://127.0.0.1:' + spawner.server.address().port + '/api/admin/learning', {
        method: 'POST',
        headers: { cookie: config.cookieName + '=' + token, 'content-type': 'application/json' },
        body: JSON.stringify(json),
      }),
      status,
    );
  }
  function client(id) {
    const tenantId = 't_' + id,
      instanceId = 'inst_' + id;
    const { token } = signTenantToken({ tenantId, instanceId, config: config.instances });
    async function call(path, payload, status = 200, human = true) {
      const url = '/study/api/learning/' + path;
      const type = payload ? 'application/json' : '';
      const raw = payload ? JSON.stringify(payload, null, 2) : '';
      const method = payload ? 'POST' : 'GET';
      const headers = { authorization: 'Bearer ' + token };
      if (type) headers['content-type'] = type;
      const backendPath = proofPath(url);
      if (human)
        headers['x-yx-browser-proof'] = signBrowser(
          browser,
          tenantId,
          instanceId,
          method,
          backendPath,
          type,
          Buffer.from(raw),
        );
      return response(await fetch(base + backendPath, { method, headers, body: raw || undefined }), status);
    }
    const consent = async (scope) => {
      const { policyRevision, reviewToken } = await call('settings');
      await call('consent', { policyRevision, reviewToken, scope, mode: 'shadow', requestId: randomUUID() });
    };
    return { call, consent };
  }
  const a = client('alpha'),
    b = client('beta'),
    other = client('other');
  const reason = '测试企业观察';
  const pageUrl = 'http://127.0.0.1:' + spawner.server.address().port + '/admin/users/alpha/learning';
  const headers = { cookie: config.cookieName + '=' + token };
  const initial = await fetch(pageUrl, { headers });
  assert.equal(initial.status, 200);
  const html = await initial.text();
  assert.ok(html.includes('企业授权上限') && html.includes('未入选'));
  const requestId = html.match(/name="requestId" value="([^"]+)"/)[1];
  const form = new URLSearchParams({ requestId, action: 'policy', maxMode: 'shadow', reason, expectedRevision: '0' });
  for (const type of ['preference', 'insight', 'method']) form.append('allowedTypes', type);
  const posted = await fetch(pageUrl, { method: 'POST', headers, body: form, redirect: 'manual' });
  assert.equal(posted.status, 303);
  const saved = await fetch(new URL(posted.headers.get('location'), pageUrl), { headers });
  assert.ok((await saved.text()).includes('已处理申请 ' + requestId));
  await platform('policy', { maxMode: 'auto', reason, expectedRevision: 0 }, 409);
  await platform('member', { userId: 'beta', orgUserId: 'alpha', role: 'editor', reason, expectedRevision: 0 });
  await a.call('consent', {}, 403, false);
  await a.consent('org');
  await b.consent('personal');
  assert.equal((await platform('status', { userId: 'beta' })).effectiveMode, 'shadow');
  assert.equal((await other.call('settings')).effectiveMode, 'manual');
  const { reviewToken, epoch } = await b.call('settings');
  await b.call(
    'reviews',
    { sessionId: 'first', reviewToken, settingsEpoch: epoch, reviewMemory: true, digest: '【用户】校方通知用短句' },
    202,
    false,
  );
  assert.equal(await runDueReviews({ store, config: learningConfig(), now: Date.now, llm }), 1);
  assert.deepEqual((await a.call('candidates')).candidates, []);
  assert.equal((await b.call('snapshot')).prompt, '');
  const approve = async (c) => {
    const [item] = (await c.call('candidates')).candidates;
    const input = { requestId: randomUUID(), version: item.version, baseVersion: item.baseVersion, decision: 'accept' };
    const path = 'candidates/' + item.id + '/decision';
    await c.call(path, input, 403, false);
    await c.call(path, input);
  };
  await approve(b);
  const selected = '校方通知用短句';
  assert.ok(!(await a.call('snapshot')).prompt.includes(selected));
  await b.call('share', { reviewToken, target: 'user', content: selected, requestId: randomUUID(), confirm: true });
  await approve(a);
  assert.ok((await a.call('snapshot')).prompt.includes(selected));
  assert.equal((await other.call('snapshot')).prompt, '');
  const metrics = await platform('metrics');
  const exported = await fetch(pageUrl + '?report=metrics', { headers });
  assert.deepEqual(await exported.json(), metrics);
  assert.equal(metrics.usage.calls, 1);
  assert.equal(metrics.candidates.accepted, 2);
  assert.ok(!JSON.stringify(metrics).includes(selected));
  await platform('member', { userId: 'beta', orgUserId: 'alpha', role: 'removed', reason, expectedRevision: 1 });
  assert.equal((await b.call('snapshot')).enabled, false);
  await platform('pause', { expectedRevision: 1, reason });
  assert.equal((await a.call('snapshot')).prompt, '');
  assert.equal((await other.call('settings')).effectiveMode, 'manual');
  await platform('resume', { expectedRevision: 2, reason });
  assert.ok((await a.call('snapshot')).prompt.includes(selected));
  await service.setDisabled(admin, 'other', true, '127.0.0.1');
  assert.equal((await other.call('settings')).enabled, false);
  await service.setDisabled(admin, 'other', false, '127.0.0.1');
  assert.equal((await other.call('settings')).effectiveMode, 'manual');
  const deleted = await service.deleteUser(admin, 'beta', 'admin', '127.0.0.1');
  assert.equal(deleted.learningPending, false);
  assert.deepEqual((await service.learningTasks(admin)).items, []);
  assert.equal((await b.call('settings')).enabled, false);
  assert.ok((await a.call('snapshot')).prompt.includes(selected));
});
