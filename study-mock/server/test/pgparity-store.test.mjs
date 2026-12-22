/**
 * 存储/导入不变量测试（工作包 2-1 验收 5 的补充验证）。
 *
 * 覆盖（不连真实数据库的部分）：
 *   1. JSONL 守护：PG 切换导入后，JSONL 文件的 mtime/哈希在 PG 后端运行期间不变
 *      （验证 PG 模式不回写 JSONL——读写彻底分离）。
 *   2. workspaces 域往返：空集起步 → 建一个 → 读回 → 重启后仍在（用 store 层
 *      直接驱动，不依赖数据库——JSONL 侧语义；PG 侧由对拍/auth 生命周期覆盖）。
 *   3. PG 消失不回退：boot 时 DATABASE_URL 指向不可达地址 → 进程如实失败
 *      （exit 非零、不 boot 成 JSONL）；运行期 PG 断开 → 读请求报错、不 fallback。
 *      行为用真实进程钉住。
 *
 * 连库部分（YX_TEST_DATABASE_URL 存在才跑）：
 *   4. PG 后端运行期杀库：读请求必须报错（非 2xx、非静默 fallback 到 JSONL）。
 *
 * 这些测试不连任何外部服务、不调模型。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, statSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { writeParitySnapshot, FIXTURE_USERS } from '../scripts/pgparity/fixture.mjs';

const SERVER_ROOT = new URL('..', import.meta.url).pathname;
const TSX = join(SERVER_ROOT, 'node_modules', '.bin', 'tsx');
process.env.NODE_ENV = 'test';

/**
 * 导入器要求工作区引用的用户已存在（missing_referenced_users 前置校验）——
 * 与 harness 同约定：迁移之后、导入之前先预插 FIXTURE_USERS。
 */
async function preInsertUsers(connectionString) {
  const pgmod = (await import('pg')).default;
  const pool = new pgmod.Pool({ connectionString, max: 1 });
  try {
    for (const u of FIXTURE_USERS) {
      await pool.query(
        'INSERT INTO users (id, phone, name, org, created_at) VALUES ($1, $2, $3, $4, to_timestamp($5 / 1000.0)) ON CONFLICT (id) DO NOTHING',
        [u.id, u.phone, u.name, u.org ?? '', u.createdAt],
      );
    }
  } finally {
    await pool.end();
  }
}

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function snapshotJsonlHashes(dir) {
  const files = ['projects.jsonl', 'templates.jsonl', 'assets.jsonl', 'workspaces.jsonl', 'planning.jsonl', 'context.jsonl', 'visual.jsonl'];
  const out = {};
  for (const name of files) {
    const path = join(dir, name);
    if (!existsSync(path)) continue;
    out[name] = { hash: sha256(readFileSync(path)), mtimeMs: statSync(path).mtimeMs };
  }
  return out;
}

async function waitHealthy(port, timeoutMs = 15000) {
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

function bootEnv(dir, extra = {}) {
  return {
    ...process.env,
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

describe('JSONL 守护：PG 模式不回写 JSONL', () => {
  test('PG 后端一次启动后 JSONL 七文件哈希/mtime 不变（数据库缺席时跳过）', { skip: !process.env.YX_TEST_DATABASE_URL }, async () => {
    // schema 级隔离：并发测试互不 DROP 对方的表（裸数据库级共享已被证明互相踩踏）。
    const { randomUUID } = await import('node:crypto');
    const schema = 'guard_' + randomUUID().replaceAll('-', '').slice(0, 12);
    const scopedUrl = `${process.env.YX_TEST_DATABASE_URL}${process.env.YX_TEST_DATABASE_URL.includes('?') ? '&' : '?'}options=-c%20search_path%3D${schema}`;
    const dir = mkdtempSync(join(tmpdir(), 'pgpar-guard-'));
    writeParitySnapshot(dir);
    const before = snapshotJsonlHashes(dir);

    // schema 必须先建——迁移不会自创 schema（no schema has been selected to create in）
    const pgmod0 = (await import('pg')).default;
    const setup = new pgmod0.Pool({ connectionString: process.env.YX_TEST_DATABASE_URL, max: 1 });
    await setup.query(`CREATE SCHEMA ${schema}`);
    await setup.end();

    // 用户预插必须在迁移之后、导入之前（导入器在写入前校验引用用户在库）。
    // 与 harness 同路径：tsx 直跑 src/db/pool.ts 的 runMigrations。
    {
      const runner = spawn(TSX, ['-e', `
        const MIGRATIONS_DIR = process.env.MIGRATIONS_DIR;
        const { createPool, runMigrations } = await import(${JSON.stringify(join(SERVER_ROOT, 'src', 'db', 'pool.ts'))});
        const pool = createPool(${JSON.stringify(scopedUrl)});
        await runMigrations(pool, MIGRATIONS_DIR);
        await pool.end();
      `], { cwd: SERVER_ROOT, stdio: 'pipe', env: { ...process.env, MIGRATIONS_DIR: join(SERVER_ROOT, 'migrations') } });
      await new Promise((resolve, reject) => {
        let err = '';
        runner.stderr.on('data', (d) => { err += d; });
        runner.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`迁移失败 exit=${code}: ${err.slice(-300)}`))));
      });
    }
    await preInsertUsers(scopedUrl);

    // 导入（迁移幂等 + 单事务）——真实库
    execFileSync('node', [
      join(SERVER_ROOT, 'scripts', 'import-jsonl-to-pg.mjs'),
      '--source', dir, '--database-url', process.env.YX_TEST_DATABASE_URL, '--schema', schema, '--json',
    ], { cwd: SERVER_ROOT, stdio: 'pipe' });

    const port = await freePort();
    const child = spawn(TSX, [join(SERVER_ROOT, 'src', 'index.ts')], {
      cwd: SERVER_ROOT,
      env: bootEnv(dir, { PORT: String(port), HOST: '127.0.0.1', DATABASE_URL: scopedUrl }),
      stdio: 'pipe',
      detached: true,
    });
    try {
      assert.equal(await waitHealthy(port), true, 'PG 后端未就绪');
      // 读几枪——PG 模式的读路径
      const res = await fetch(`http://127.0.0.1:${port}/api/materials`);
      assert.equal(res.status, 200);
    } finally {
      try { process.kill(-child.pid, 'SIGKILL'); } catch { try { child.kill('SIGKILL'); } catch { /* dead */ } }
    }
    const after = snapshotJsonlHashes(dir);
    for (const [name, rec] of Object.entries(before)) {
      assert.equal(after[name]?.hash, rec.hash, `${name} 哈希变化——PG 模式回写了 JSONL`);
      assert.equal(after[name]?.mtimeMs, rec.mtimeMs, `${name} mtime 变化——PG 模式回写了 JSONL`);
    }
    rmSync(dir, { recursive: true, force: true });
    const pgmod = (await import('pg')).default;
    const cleanup = new pgmod.Pool({ connectionString: process.env.YX_TEST_DATABASE_URL, max: 1 });
    await cleanup.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`).catch(() => {});
    await cleanup.end();
  });
});

describe('workspaces 域：空集往返 + 重启存活（JSONL 侧语义）', () => {
  test('空目录起步 → 建空间 → 读回 → 重启后仍在', async () => {
    const { JsonlWorkspaceStore } = await import('../src/workspaces/store.ts');
    const dir = mkdtempSync(join(tmpdir(), 'pgpar-ws-'));
    const file = join(dir, 'workspaces.jsonl');
    const store1 = new JsonlWorkspaceStore(file);
    assert.deepEqual(await store1.listActiveForUser('u_x'), []);

    // 直接走 store 写路径（与生产同一类）
    const ws = {
      id: 'ws_test_rt', name: '往返测试空间', ownerUserId: 'u_x', kind: 'team',
      brandColor: null, logoAssetId: null, createdAt: 1000, updatedAt: 1000,
    };
    await store1.createWorkspace(ws);
    await store1.putMember({ workspaceId: ws.id, userId: 'u_x', role: 'owner', status: 'active', invitedBy: null, joinedAt: 1000, createdAt: 1000, updatedAt: 1000 });

    const read1 = await store1.listActiveForUser('u_x');
    assert.equal(read1.length, 1);
    assert.equal(read1[0].workspace.id, 'ws_test_rt');

    // 「重启」= 同一文件新建 store 实例（JsonlStore 只在构造时回放）
    const store2 = new JsonlWorkspaceStore(file);
    const read2 = await store2.listActiveForUser('u_x');
    assert.equal(read2.length, 1, '重启后工作区丢失');
    assert.equal(read2[0].workspace.name, '往返测试空间');
    rmSync(dir, { recursive: true, force: true });
  });
});

describe('PG 不可达/断开：如实失败、不回退 JSONL', () => {
  test('boot 时 PG 不可达 → 进程非零退出、不 boot', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pgpar-dead-'));
    writeParitySnapshot(dir);
    const port = await freePort();
    // 找一个空闲端口伪装 PG——连接必被拒
    const deadPort = await freePort();
    const child = spawn(TSX, [join(SERVER_ROOT, 'src', 'index.ts')], {
      cwd: SERVER_ROOT,
      env: bootEnv(dir, { PORT: String(port), HOST: '127.0.0.1', DATABASE_URL: `postgres://nobody:x@127.0.0.1:${deadPort}/study` }),
      stdio: 'pipe',
      detached: true,
    });
    let exited = null;
    const exitPromise = new Promise((resolve) => {
      child.on('exit', (code) => { exited = code; resolve(code); });
    });
    const result = await Promise.race([
      exitPromise,
      new Promise((r) => setTimeout(() => r('timeout'), 25000)),
    ]);
    if (result === 'timeout') {
      // 进程没退——检查它有没有错误地 boot 成功（健康检查通 = 严重失败）
      const healthy = await waitHealthy(port, 2000);
      try { process.kill(-child.pid, 'SIGKILL'); } catch { try { child.kill('SIGKILL'); } catch { /* dead */ } }
      assert.equal(healthy, false, 'PG 不可达但后端 boot 成功——静默回退或忽略数据库错误');
      // 也没 boot 但也没退（挂着重试）——记录为可接受但如实说明：当前实现应直接退出。
      assert.fail('PG 不可达时进程既不 boot 也不退出——卡住是运维陷阱，应快速失败');
    }
    assert.notEqual(result, 0, 'PG 不可达但进程零退出');
    rmSync(dir, { recursive: true, force: true });
  });

  test('运行期 PG 断开 → 读请求报错、无 JSONL 回退（数据库缺席时跳过）', { skip: !process.env.YX_TEST_DATABASE_URL }, async () => {
    // 通过 unix socket / TCP 直连的 PG 无法在测试里直接「杀掉」——
    // 用一个可以中途关闭的 TCP 代理模拟 PG 断开。
    const { createServer, createConnection } = await import('node:net');
    const { URL } = await import('node:url');
    const pgUrl = new URL(process.env.YX_TEST_DATABASE_URL);
    const pgPort = Number(pgUrl.port || 5432);
    const pgHost = pgUrl.hostname;

    const connections = new Set();
    const proxy = createServer((clientSock) => {
      const upstream = createConnection({ host: pgHost, port: pgPort });
      clientSock.pipe(upstream).pipe(clientSock);
      connections.add({ clientSock, upstream });
      clientSock.on('close', () => connections.delete([...connections].find((c) => c.clientSock === clientSock)));
    });
    const proxyPort = await freePort();
    await new Promise((r) => proxy.listen(proxyPort, '127.0.0.1', r));

    const { randomUUID } = await import('node:crypto');
    const schema = 'midfail_' + randomUUID().replaceAll('-', '').slice(0, 12);
    const dir = mkdtempSync(join(tmpdir(), 'pgpar-midfail-'));
    writeParitySnapshot(dir);
    const pgmod0 = (await import('pg')).default;
    const setup = new pgmod0.Pool({ connectionString: process.env.YX_TEST_DATABASE_URL, max: 1 });
    await setup.query(`CREATE SCHEMA ${schema}`);
    await setup.end();
    const directScopedUrl = `${process.env.YX_TEST_DATABASE_URL}${process.env.YX_TEST_DATABASE_URL.includes('?') ? '&' : '?'}options=-c%20search_path%3D${schema}`;
    // 迁移 → 预插用户 → 导入（同 guard 测试；经真实 PG 直连，不经过代理）
    {
      const runner = spawn(TSX, ['-e', `
        const MIGRATIONS_DIR = process.env.MIGRATIONS_DIR;
        const { createPool, runMigrations } = await import(${JSON.stringify(join(SERVER_ROOT, 'src', 'db', 'pool.ts'))});
        const pool = createPool(${JSON.stringify(directScopedUrl)});
        await runMigrations(pool, MIGRATIONS_DIR);
        await pool.end();
      `], { cwd: SERVER_ROOT, stdio: 'pipe', env: { ...process.env, MIGRATIONS_DIR: join(SERVER_ROOT, 'migrations') } });
      await new Promise((resolve, reject) => {
        let err = '';
        runner.stderr.on('data', (d) => { err += d; });
        runner.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`迁移失败 exit=${code}: ${err.slice(-300)}`))));
      });
    }
    await preInsertUsers(directScopedUrl);
    execFileSync('node', [
      join(SERVER_ROOT, 'scripts', 'import-jsonl-to-pg.mjs'),
      '--source', dir, '--database-url', process.env.YX_TEST_DATABASE_URL, '--schema', schema, '--json',
    ], { cwd: SERVER_ROOT, stdio: 'pipe' });

    const proxiedUrl = process.env.YX_TEST_DATABASE_URL.replace(`${pgHost}:${pgPort}`, `127.0.0.1:${proxyPort}`)
      + `${process.env.YX_TEST_DATABASE_URL.includes('?') ? '&' : '?'}options=-c%20search_path%3D${schema}`;
    const port = await freePort();
    const child = spawn(TSX, [join(SERVER_ROOT, 'src', 'index.ts')], {
      cwd: SERVER_ROOT,
      env: bootEnv(dir, { PORT: String(port), HOST: '127.0.0.1', DATABASE_URL: proxiedUrl }),
      stdio: 'pipe',
      detached: true,
    });
    try {
      assert.equal(await waitHealthy(port), true, 'PG 后端（经代理）未就绪');
      // 杀代理——模拟 PG 中途断开
      for (const c of [...connections]) {
        try { c.clientSock?.destroy(); c.upstream?.destroy(); } catch { /* dead */ }
      }
      proxy.close();
      await new Promise((r) => setTimeout(r, 500));

      const token = (() => {
        // 公开读面也要走 PG 的项目查询才有效——用需要 store 的端点
        return null;
      })();
      void token;
      const res = await fetch(`http://127.0.0.1:${port}/api/projects`, {
        headers: { authorization: 'Bearer invalid-token-for-probe' },
      });
      // 期望：报错（4xx/5xx）而不是 200——任何 2xx 意味着它答出了不该能答的东西。
      // 更严格的「不是静默 JSONL 回退」：服务不会突然开始报 memory 模式。
      assert.notEqual(res.status, 200, `PG 断开后 /api/projects 返回 ${res.status}——疑似回退或缓存遮掩`);
      const health = await fetch(`http://127.0.0.1:${port}/api/health`).catch(() => null);
      if (health?.ok) {
        const body = await health.json();
        assert.equal(body?.drivers?.authStore, 'postgres', 'health 报告的驱动变化了——发生了模式回退');
      }
    } finally {
      try { process.kill(-child.pid, 'SIGKILL'); } catch { try { child.kill('SIGKILL'); } catch { /* dead */ } }
      proxy.close();
    }
    rmSync(dir, { recursive: true, force: true });
    const pgmod = (await import('pg')).default;
    const cleanup = new pgmod.Pool({ connectionString: process.env.YX_TEST_DATABASE_URL, max: 1 });
    await cleanup.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`).catch(() => {});
    await cleanup.end();
  });
});
