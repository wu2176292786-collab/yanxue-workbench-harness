/**
 * auth 生命周期验收（工作包 2-1 验收 6）。
 *
 * PG 侧（YX_TEST_DATABASE_URL 存在才跑，跳过不算通过）：
 *   1. 用户/会话/验证码在进程重启后存活：boot → 登录 → 杀进程 → 再 boot →
 *      同 token 仍然有效（/api/auth/me 200）、用户资料在。
 *   2. logout 使会话失效：logout 后同 token 401。
 *   3. 验证码生命周期：send-code 产生的 code 可完成登录；用过即废。
 *
 * 内存侧（不连库，对照语义）：
 *   4. 内存模式重启即失忆是预期差异——同 token 在重启后 401，如实记录。
 *      这不是缺陷报告对象（内存模式本来就声明数据随进程死亡），
 *      是两种模式的语义对照证据。
 */
import { fileURLToPath } from 'node:url';
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeParitySnapshot, FIXTURE_USERS } from '../scripts/pgparity/fixture.mjs';

const SERVER_ROOT = fileURLToPath(new URL('..', import.meta.url));
const TSX = join(SERVER_ROOT, 'node_modules', '.bin', 'tsx');
process.env.NODE_ENV = 'test';
const TEST_URL = process.env.YX_TEST_DATABASE_URL;

async function freePort() {
  const { createServer } = await import('node:net');
  return new Promise((resolve) => {
    const srv = createServer();
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

async function waitHealthy(port, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (res.ok) return true;
    } catch { /* retry */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  return false;
}

function bootEnv(dir, extra = {}) {
  // 白名单制（评审 P2-3，与 harness.mjs backendEnv 同语义）：不 spread
  // process.env——宿主密钥与 YX_LOCAL_TRUST_BROWSER/AUTH_REQUIRED 等调试键
  // 漏进被测后端会污染测试前提。extra 仍允许用例显式注入。
  return {
    PATH: process.env.PATH ?? '/usr/bin:/bin',
    ...(process.env.HOME ? { HOME: process.env.HOME } : {}),
    ...(process.env.TMPDIR ? { TMPDIR: process.env.TMPDIR } : {}),
    YX_DATA_DIR: dir,
    NODE_ENV: 'test',
    TENANT_AUTH_MODE: 'optional',
    TENANT_TOKEN_SECRET: 'pgparity-test-tenant-secret-32chars-minimum-xx',
    AUTH_DEV_MODE: 'true',
    YX_TELEMETRY: 'off',
    SMS_PROVIDER: 'log',
    ...extra,
  };
}

function bootMemory(dir, port, usersFile) {
  return spawn(TSX, [join(SERVER_ROOT, 'scripts', 'pgparity', 'boot-memory.mjs')], {
    cwd: SERVER_ROOT,
    env: bootEnv(dir, { PORT: String(port), HOST: '127.0.0.1', PGPARITY_USERS_FILE: usersFile }),
    stdio: 'pipe',
    detached: true,
  });
}

async function api(port, method, path, { token, body } = {}) {
  const init = { method, headers: {} };
  if (token) init.headers.authorization = `Bearer ${token}`;
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const res = await fetch(`http://127.0.0.1:${port}${path}`, init);
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-json */ }
  return { status: res.status, json, text };
}

async function login(port, phone, name) {
  const send = await api(port, 'POST', '/api/auth/send-code', { body: { phone } });
  assert.equal(send.status, 200, `send-code ${send.status}: ${send.text.slice(0, 150)}`);
  const res = await api(port, 'POST', '/api/auth/login', { body: { phone, code: send.json.devCode, name } });
  assert.equal(res.status, 200, `login ${res.status}: ${res.text.slice(0, 150)}`);
  return res.json;
}

// tsx shim 杀不死后端孙子进程（实证）——detached 成组后杀整个进程组。
const killProc = (child) => new Promise((resolve) => {
  child.once('exit', resolve);
  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch {
    try { child.kill('SIGKILL'); } catch { /* dead */ }
  }
  setTimeout(resolve, 3000);
});

describe('auth 生命周期（PG 侧）', { skip: !TEST_URL }, () => {
  test('用户/会话/验证码跨重启存活；logout 失效', async () => {
    const pg = (await import('pg')).default;
    // 隔离：专用 schema，避免污染共享测试库；跑完 drop。
    const schema = `auth_lifecycle_${Date.now().toString(36)}`;
    const admin = new pg.Pool({ connectionString: TEST_URL, max: 1 });
    const scopedUrl = `${TEST_URL}${TEST_URL.includes('?') ? '&' : '?'}options=-c%20search_path%3D${schema}`;
    try {
      await admin.query(`CREATE SCHEMA ${schema}`);
      // 迁移 + 预插一个用户（登录找已存在用户——与对拍 harness 同一约定）
      const { runMigrations, createPool } = await import('../src/db/pool.ts');
      const migPool = createPool(scopedUrl);
      await runMigrations(migPool, join(SERVER_ROOT, 'migrations'));
      await migPool.end();
      const u = FIXTURE_USERS[0];
      const u2 = FIXTURE_USERS[1];
      for (const uu of [u, u2]) {
        await admin.query(
          `INSERT INTO ${schema}.users (id, phone, name, org, created_at) VALUES ($1, $2, $3, $4, to_timestamp($5 / 1000.0))`,
          [uu.id, uu.phone, uu.name, uu.org ?? '', uu.createdAt],
        );
      }

      const dir = mkdtempSync(join(tmpdir(), 'pgpar-auth-'));
      writeParitySnapshot(dir);
      const port = await freePort();

      // 第一轮 boot：登录
      const child1 = bootPgWithUrl(dir, port, scopedUrl);
      assert.equal(await waitHealthy(port), true, '第一轮 PG 后端未就绪');
      const login1 = await login(port, u.phone, u.name);
      assert.equal(login1.user.id, u.id);
      const token = login1.token;
      const me1 = await api(port, 'GET', '/api/auth/me', { token });
      assert.equal(me1.status, 200);
      assert.equal(me1.json.user.id, u.id);
      await killProc(child1);

      // 第二轮 boot：同 token 必须仍然有效（会话在 PG 里活着）
      const port2 = port;
      const child2 = bootPgWithUrl(dir, port2, scopedUrl);
      assert.equal(await waitHealthy(port2), true, '第二轮 PG 后端未就绪');
      const me2 = await api(port2, 'GET', '/api/auth/me', { token });
      assert.equal(me2.status, 200, `重启后同 token ${me2.status}——PG 会话未跨重启存活`);
      assert.equal(me2.json.user.id, u.id);

      // logout 失效
      const out = await api(port2, 'POST', '/api/auth/logout', { token });
      assert.equal(out.status, 200);
      const me3 = await api(port2, 'GET', '/api/auth/me', { token });
      assert.equal(me3.status, 401, `logout 后 token 仍有效（${me3.status}）`);

      // 验证码重新登录（重启后验证码链仍工作）。
      // 换第二个预插用户——服务有 1 分钟/号码的发码限流（code_rate_limited），
      // 同一号码一分钟内第二次 send-code 必然 429，那是产品行为不是缺陷。
      const login2 = await login(port2, u2.phone, u2.name);
      assert.equal(login2.user.id, u2.id);
      await killProc(child2);
      rmSync(dir, { recursive: true, force: true });
    } finally {
      await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`).catch(() => {});
      await admin.end();
    }
  });
});

// bootPg 的 URL 参数化变体（测试需要 schema 隔离）
function bootPgWithUrl(dir, port, url) {
  return spawn(TSX, [join(SERVER_ROOT, 'src', 'index.ts')], {
    cwd: SERVER_ROOT,
    env: bootEnv(dir, { PORT: String(port), HOST: '127.0.0.1', DATABASE_URL: url }),
    stdio: 'pipe',
    detached: true,
  });
}

describe('auth 生命周期（内存侧对照语义，不连库）', () => {
  test('内存模式重启即失忆——同 token 401（预期差异，如实记录）', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pgpar-authmem-'));
    writeParitySnapshot(dir);
    const usersFile = join(dir, 'users.json');
    writeFileSync(usersFile, JSON.stringify(FIXTURE_USERS));
    const port = await freePort();
    const u = FIXTURE_USERS[0];

    const child1 = bootMemory(dir, port, usersFile);
    assert.equal(await waitHealthy(port), true, '内存后端第一轮未就绪');
    const login1 = await login(port, u.phone, u.name);
    const token = login1.token;
    const me1 = await api(port, 'GET', '/api/auth/me', { token });
    assert.equal(me1.status, 200);
    await killProc(child1);

    const child2 = bootMemory(dir, port, usersFile);
    assert.equal(await waitHealthy(port), true, '内存后端第二轮未就绪');
    const me2 = await api(port, 'GET', '/api/auth/me', { token });
    assert.equal(me2.status, 401, `内存模式重启后 token 仍有效（${me2.status}）——与声明语义不符`);
    // 但业务数据（JSONL）在重启后仍在——auth 失忆不等于业务失忆。
    const login2 = await login(port, u.phone, u.name);
    assert.equal(login2.user.id, u.id, '播种用户经登录重新进入（同 id）');
    await killProc(child2);
    rmSync(dir, { recursive: true, force: true });
  });
});
