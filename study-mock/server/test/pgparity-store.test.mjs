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
import { fileURLToPath } from 'node:url';
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { writeParitySnapshot, FIXTURE_USERS } from '../scripts/pgparity/fixture.mjs';
import { mintTenantJwt, mintBrowserProof, TENANT_SECRET, BROWSER_PROOF_KEY } from '../scripts/pgparity/mint.mjs';

const SERVER_ROOT = fileURLToPath(new URL('..', import.meta.url));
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
  // 白名单制（评审 P2-3，与 harness.mjs backendEnv 同语义）：不 spread
  // process.env——宿主的 COS/LLM/WECHAT 密钥与 YX_LOCAL_TRUST_BROWSER/
  // AUTH_REQUIRED 等调试键漏进被测后端会污染测试前提（尤其信任浏览器键
  // 会把一切请求标成 user actor）。extra 仍允许用例显式注入。
  return {
    PATH: process.env.PATH ?? '/usr/bin:/bin',
    ...(process.env.HOME ? { HOME: process.env.HOME } : {}),
    ...(process.env.TMPDIR ? { TMPDIR: process.env.TMPDIR } : {}),
    YX_DATA_DIR: dir,
    NODE_ENV: 'test',
    TENANT_AUTH_MODE: 'optional',
    TENANT_TOKEN_SECRET: TENANT_SECRET,
    AUTH_DEV_MODE: 'true',
    YX_TELEMETRY: 'off',
    YX_BROWSER_PROOF_KEY: BROWSER_PROOF_KEY,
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
    // 迁移用 scripts/pgparity/run-migrations.mjs——tsx -e 的 eval 脚本按 CJS 编译，
    // 顶层 await 语法报错（实证），必须落盘成 ESM 文件跑。
    execFileSync(TSX, [
      join(SERVER_ROOT, 'scripts', 'pgparity', 'run-migrations.mjs'),
      '--database-url', scopedUrl,
    ], { cwd: SERVER_ROOT, stdio: 'pipe' });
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
    const exitPromise = new Promise((resolve) => {
      child.on('exit', (code) => { resolve(code); });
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
    execFileSync(TSX, [
      join(SERVER_ROOT, 'scripts', 'pgparity', 'run-migrations.mjs'),
      '--database-url', directScopedUrl,
    ], { cwd: SERVER_ROOT, stdio: 'pipe' });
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

      // 收紧版（评审 P2-2）：用能越过 auth 的合法租户 JWT——用无效令牌测
      // 数据库路径会把 401 当成「报错」充数，根本没碰到 store。
      const token = mintTenantJwt({ sub: 't_alpha' });
      const res = await fetch(`http://127.0.0.1:${port}/api/projects`, {
        headers: { authorization: `Bearer ${token}` },
      });
      // 期望：500 + 统一错误形状 internal_error——合法请求必须穿过鉴权层
      // 到达 store 并被 PG 断开击穿；任何 2xx/401/403 都说明测试没打到目标路径。
      assert.equal(res.status, 500, `PG 断开后合法读请求返回 ${res.status}（期望 500 internal_error）——疑似回退或鉴权层短路`);
      const errBody = await res.json().catch(() => null);
      assert.equal(errBody?.error, 'internal_error', `PG 断开后的错误形状不符：${JSON.stringify(errBody)}`);
      // 双重证据：store 层直接调用同样必须 reject（不依赖 HTTP 面转译）。
      const pgmod2 = (await import('pg')).default;
      const directPool = new pgmod2.Pool({ connectionString: proxiedUrl, max: 1, connectionTimeoutMillis: 2000 });
      let storeErr = null;
      try {
        await directPool.query('SELECT 1');
      } catch (e) {
        storeErr = e;
      } finally {
        await directPool.end().catch(() => {});
      }
      assert.ok(storeErr, '代理断开后直连 pool 查询仍然成功——TCP 代理没有真的断开');
      // 不是静默 JSONL 回退：health 报告的驱动不得变成 memory。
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

describe('PG 侧 workspaces 往返（数据库缺席时跳过）', () => {
  test('空库起步 → 建空间+成员 → 读回 → 新 store 实例（重启语义）后仍在', { skip: !process.env.YX_TEST_DATABASE_URL }, async () => {
    const { randomUUID } = await import('node:crypto');
    const schema = 'wsrt_' + randomUUID().replaceAll('-', '').slice(0, 12);
    const scopedUrl = `${process.env.YX_TEST_DATABASE_URL}${process.env.YX_TEST_DATABASE_URL.includes('?') ? '&' : '?'}options=-c%20search_path%3D${schema}`;
    const pgmod = (await import('pg')).default;
    const setup = new pgmod.Pool({ connectionString: process.env.YX_TEST_DATABASE_URL, max: 1 });
    try {
      await setup.query(`CREATE SCHEMA ${schema}`);
      // 迁移——workspaces 表由迁移创建
      execFileSync(TSX, [
        join(SERVER_ROOT, 'scripts', 'pgparity', 'run-migrations.mjs'),
        '--database-url', scopedUrl,
      ], { cwd: SERVER_ROOT, stdio: 'pipe' });
      // workspaces.owner_user_id 是 users 的外键——直接驱动 store 也要先插用户
      await preInsertUsers(scopedUrl);

      const { PostgresWorkspaceStore } = await import('../src/workspaces/store.ts');
      const pg = (await import('pg')).default;
      const pool1 = new pg.Pool({ connectionString: scopedUrl, max: 2 });
      const store1 = new PostgresWorkspaceStore(pool1);
      assert.deepEqual(await store1.listActiveForUser('u_f1'), [], '起步应为空集');

      const now = 1700000000000;
      await store1.createWorkspace({
        id: 'ws_pg_rt', name: 'PG 往返测试空间', ownerUserId: 'u_f1', kind: 'team',
        brandColor: null, logoAssetId: null, plan: 'free', createdAt: now, updatedAt: now,
      });
      await store1.putMember({
        workspaceId: 'ws_pg_rt', userId: 'u_f1', role: 'owner', status: 'active',
        invitedBy: null, joinedAt: now, createdAt: now, updatedAt: now,
      });
      const read1 = await store1.listActiveForUser('u_f1');
      assert.equal(read1.length, 1, '建后读回应有 1 个空间');
      assert.equal(read1[0].workspace.id, 'ws_pg_rt');
      assert.equal(read1[0].workspace.name, 'PG 往返测试空间');
      assert.equal(read1[0].role, 'owner');
      await pool1.end();

      // 「重启」= 全新连接池 + 全新 store 实例（进程内无法真正重启，连接级重建是最强近似）
      const pool2 = new pg.Pool({ connectionString: scopedUrl, max: 2 });
      const store2 = new PostgresWorkspaceStore(pool2);
      const read2 = await store2.listActiveForUser('u_f1');
      assert.equal(read2.length, 1, '连接重建（重启语义）后工作区丢失');
      assert.equal(read2[0].workspace.id, 'ws_pg_rt');
      assert.equal(read2[0].workspace.name, 'PG 往返测试空间');
      assert.equal(read2[0].workspace.ownerUserId, 'u_f1');
      await pool2.end();
    } finally {
      const cleanup = new pgmod.Pool({ connectionString: process.env.YX_TEST_DATABASE_URL, max: 1 });
      await cleanup.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`).catch(() => {});
      await cleanup.end();
      await setup.end().catch(() => {});
    }
  });
});

describe('PG 模式各域合成写 → 重启读回 → JSONL 零改写（数据库缺席时跳过）', () => {
  test('六个可写域各写一条 → 重启后读回内容一致 → 七个 JSONL 文件 mtime/hash 不变且无新建', { skip: !process.env.YX_TEST_DATABASE_URL }, async () => {
    const { randomUUID } = await import('node:crypto');
    const schema = 'writes_' + randomUUID().replaceAll('-', '').slice(0, 12);
    const scopedUrl = `${process.env.YX_TEST_DATABASE_URL}${process.env.YX_TEST_DATABASE_URL.includes('?') ? '&' : '?'}options=-c%20search_path%3D${schema}`;
    const dir = mkdtempSync(join(tmpdir(), 'pgpar-writes-'));
    writeParitySnapshot(dir);
    const JSONL_FILES = ['projects.jsonl', 'templates.jsonl', 'assets.jsonl', 'workspaces.jsonl', 'planning.jsonl', 'context.jsonl', 'visual.jsonl'];
    const before = snapshotJsonlHashes(dir);
    const { readdirSync } = await import('node:fs');
    const filesBefore = readdirSync(dir).filter((f) => f.endsWith('.jsonl')).sort();

    const pgmod = (await import('pg')).default;
    const setup = new pgmod.Pool({ connectionString: process.env.YX_TEST_DATABASE_URL, max: 1 });
    await setup.query(`CREATE SCHEMA ${schema}`);
    await setup.end();
    execFileSync(TSX, [
      join(SERVER_ROOT, 'scripts', 'pgparity', 'run-migrations.mjs'),
      '--database-url', scopedUrl,
    ], { cwd: SERVER_ROOT, stdio: 'pipe' });
    await preInsertUsers(scopedUrl);
    execFileSync('node', [
      join(SERVER_ROOT, 'scripts', 'import-jsonl-to-pg.mjs'),
      '--source', dir, '--database-url', process.env.YX_TEST_DATABASE_URL, '--schema', schema, '--json',
    ], { cwd: SERVER_ROOT, stdio: 'pipe' });

    const jwt = mintTenantJwt({ sub: 't_alpha' });
    const asUser = async (port, method, path, body) => {
      const rawBody = body === undefined ? '' : JSON.stringify(body);
      const type = body === undefined ? '' : 'application/json';
      const proof = mintBrowserProof({ tenant: 't_alpha', inst: 'inst_pgparity_test', method, path, type, bodyBytes: rawBody });
      const init = { method, headers: { authorization: `Bearer ${jwt}`, 'x-yx-browser-proof': proof } };
      if (body !== undefined) { init.headers['content-type'] = type; init.body = rawBody; }
      const res = await fetch(`http://127.0.0.1:${port}${path}`, init);
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch { /* non-json */ }
      return { status: res.status, json, text };
    };

    const port = await freePort();
    const boot = () => spawn(TSX, [join(SERVER_ROOT, 'src', 'index.ts')], {
      cwd: SERVER_ROOT,
      env: bootEnv(dir, { PORT: String(port), HOST: '127.0.0.1', DATABASE_URL: scopedUrl }),
      stdio: 'pipe',
      detached: true,
    });
    const killProc = async (child) => {
      try { process.kill(-child.pid, 'SIGKILL'); } catch { try { child.kill('SIGKILL'); } catch { /* dead */ } }
      await new Promise((r) => setTimeout(r, 400));
    };

    const written = {};
    const children = [];
    const bootTracked = () => {
      const c = boot();
      children.push(c);
      return c;
    };
    try {
      // ── 第一轮 boot：各域合成写 ──
      const child1 = bootTracked();
      assert.equal(await waitHealthy(port), true, '第一轮 PG 后端未就绪');

      // projects（tenant JWT 写）
      const proj = await asUser(port, 'POST', '/api/projects', { name: '写回验证项目', school: '写回小学', headcount: 30 });
      assert.equal(proj.status, 201, `projects 写失败 ${proj.status}: ${proj.text.slice(0, 200)}`);
      written.projectId = proj.json.project.projectId;

      // templates（tenant JWT 写）
      const tpl = await asUser(port, 'POST', '/api/templates', { title: '写回验证模板', materialId: 'poster', theme: '自然' });
      assert.equal(tpl.status, 201, `templates 写失败 ${tpl.status}: ${tpl.text.slice(0, 200)}`);
      written.templateId = tpl.json.template.id;

      // context supplier（需要 user actor——浏览器证明）
      const sup = await asUser(port, 'POST', '/api/context/suppliers', {
        name: '写回验证餐厅', category: 'catering', contact: { person: '李经理', phone: '01099998888' },
      });
      assert.equal(sup.status, 201, `context 写失败 ${sup.status}: ${sup.text.slice(0, 200)}`);
      written.supplierId = sup.json.supplier.supplierId;

      // planning（PATCH unicode 项目已存在文档——requirements）
      const planGet = await asUser(port, 'GET', '/api/projects/p_par_unicode/planning');
      if (planGet.status === 200) {
        const rev = planGet.json?.revision ?? 0;
        const patch = await asUser(port, 'PATCH', '/api/projects/p_par_unicode/planning', {
          expectedRevision: rev,
          requirements: { notes: '写回验证备注' },
        });
        assert.equal(patch.status, 200, `planning 写失败 ${patch.status}: ${patch.text.slice(0, 200)}`);
        written.planning = true;
      } else {
        // p_par_unicode 没有 planning 文档时 PUT/PATCH 语义按应用实际——如实记录跳过该域
        written.planning = `skipped: GET planning ${planGet.status}`;
      }

      // visual（PUT spec）
      const visGet = await asUser(port, 'GET', '/api/projects/p_par_unicode/visual');
      const visRev = visGet.json?.revision ?? visGet.json?.spec?.revision ?? 0;
      const vis = await asUser(port, 'PUT', '/api/projects/p_par_unicode/visual/spec', {
        expectedRevision: visRev,
        primaryColor: '#112233', secondaryColor: '#ffffff', accentColor: '#ffcc00',
        illustrationStyle: '扁平插画', coreElements: ['山', '水', '树'], titleStyle: '黑体', forbiddenElements: [],
      });
      assert.equal(vis.status, 200, `visual 写失败 ${vis.status}: ${vis.text.slice(0, 200)}`);
      written.visual = true;

      // workspaces（legacy 会话写——u_f1 登录）
      const send = await fetch(`http://127.0.0.1:${port}/api/auth/send-code`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ phone: FIXTURE_USERS[0].phone }) });
      const sendJson = await send.json();
      const login = await fetch(`http://127.0.0.1:${port}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ phone: FIXTURE_USERS[0].phone, code: sendJson.devCode, name: FIXTURE_USERS[0].name }) });
      const loginJson = await login.json();
      const legacyToken = loginJson.token;
      const ws = await fetch(`http://127.0.0.1:${port}/api/workspaces`, {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${legacyToken}` },
        body: JSON.stringify({ name: '写回验证工作空间' }),
      });
      const wsJson = await ws.json();
      assert.equal(ws.status, 201, `workspaces 写失败 ${ws.status}: ${JSON.stringify(wsJson).slice(0, 200)}`);
      written.workspaceId = wsJson.workspace?.workspace?.id ?? wsJson.workspace?.id;
      assert.ok(written.workspaceId, `workspace id 未返回：${JSON.stringify(wsJson).slice(0, 200)}`);

      // assets（multipart 上传——拼图素材写路径）
      const pngBytes = Buffer.from('89504e470d0a1a0a0000000d494844520000000100000001080600000 01f15c4890000000d49444154789c626001000000ffff03000006000557bfabd40000000049454e44ae426082'.replace(/ /g, ''), 'hex');
      const boundary = 'writertestboundary';
      const mparts = [
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="writeback.png"\r\nContent-Type: image/png\r\n\r\n`,
      ].join('');
      const mpayload = Buffer.concat([
        Buffer.from(mparts, 'utf8'),
        pngBytes,
        Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8'),
      ]);
      // 上传端点是 /api/assets/upload（不是 /api/assets——写错路径会 404
      // 静默跳过，上一轮返修正因如此素材域根本没被验证）。上传失败是硬
      // 断言，没有 skipped 退路。
      const assetRes = await fetch(`http://127.0.0.1:${port}/api/assets/upload`, {
        method: 'POST',
        headers: { authorization: `Bearer ${jwt}`, 'content-type': `multipart/form-data; boundary=${boundary}` },
        body: mpayload,
      });
      const assetText = await assetRes.text();
      assert.equal(assetRes.status, 201, `素材上传失败 ${assetRes.status}: ${assetText.slice(0, 200)}`);
      written.assetId = JSON.parse(assetText).asset?.id;
      assert.ok(written.assetId, `素材 id 未返回：${assetText.slice(0, 200)}`);
      await killProc(child1);

      // ── 第二轮 boot：重启读回 ──
      const child2 = bootTracked();
      assert.equal(await waitHealthy(port), true, '第二轮 PG 后端未就绪');

      const projRead = await fetch(`http://127.0.0.1:${port}/api/projects/${written.projectId}`, { headers: { authorization: `Bearer ${jwt}` } });
      assert.equal(projRead.status, 200, `重启后项目丢失 ${projRead.status}`);
      const projJson = await projRead.json();
      assert.equal(projJson.project?.name ?? projJson.name, '写回验证项目', '项目内容读回不一致');

      const tplRead = await fetch(`http://127.0.0.1:${port}/api/templates/${written.templateId}`, { headers: { authorization: `Bearer ${jwt}` } });
      assert.equal(tplRead.status, 200, `重启后模板丢失 ${tplRead.status}`);

      const supRead = await fetch(`http://127.0.0.1:${port}/api/context/suppliers/${written.supplierId}`, { headers: { authorization: `Bearer ${jwt}` } });
      assert.equal(supRead.status, 200, `重启后供应商丢失 ${supRead.status}`);

      if (written.planning === true) {
        const planRead = await fetch(`http://127.0.0.1:${port}/api/projects/p_par_unicode/planning`, { headers: { authorization: `Bearer ${jwt}` } });
        assert.equal(planRead.status, 200, '重启后策划文档不可读');
        const planJson = await planRead.json();
        assert.equal((planJson.requirements?.notes ?? planJson.doc?.requirements?.notes)?.value ?? planJson.requirements?.notes ?? planJson.doc?.requirements?.notes, '写回验证备注', 'planning 内容读回不一致');
      }

      const visRead = await fetch(`http://127.0.0.1:${port}/api/projects/p_par_unicode/visual`, { headers: { authorization: `Bearer ${jwt}` } });
      assert.equal(visRead.status, 200, `重启后视觉规范丢失 ${visRead.status}`);
      const visJson = await visRead.json();
      assert.equal(visJson.spec?.primaryColor ?? visJson.primaryColor, '#112233', 'visual 内容读回不一致');

      // 没有 GET /api/assets/:id 详情路由（既有 API 面）——读回经列表端点核实。
      const assetList = await fetch(`http://127.0.0.1:${port}/api/assets`, { headers: { authorization: `Bearer ${jwt}` } });
      assert.equal(assetList.status, 200, `重启后素材列表不可读 ${assetList.status}`);
      const assetListJson = await assetList.json();
      const assetIds = (assetListJson.assets ?? []).map((a) => a.id);
      assert.ok(assetIds.includes(written.assetId), `重启后素材丢失（列表 ${assetIds.length} 条，找不到 ${written.assetId}）`);

      const wsRead = await fetch(`http://127.0.0.1:${port}/api/workspaces`, { headers: { authorization: `Bearer ${legacyToken}` } });
      assert.equal(wsRead.status, 200, `重启后工作区列表不可读 ${wsRead.status}`);
      const wsListJson = await wsRead.json();
      const names = (wsListJson.workspaces ?? []).map((w) => (w.workspace ?? w).name);
      assert.ok(names.includes('写回验证工作空间'), `重启后工作区丢失（现有：${names.join('/')}）`);

      await killProc(child2);
    } finally {
      // 防御性清理——任何 assert 失败都不能留活口后端（stdio 管道挂住 test runner）
      for (const c of children) await killProc(c);
    }

    // ── JSONL 守护断言：七文件 hash/mtime 不变 + 目录无新建 jsonl ──
    const after = snapshotJsonlHashes(dir);
    for (const name of JSONL_FILES) {
      if (!before[name]) continue;
      assert.equal(after[name]?.hash, before[name].hash, `${name} 哈希变化——PG 模式回写了 JSONL`);
      assert.equal(after[name]?.mtimeMs, before[name].mtimeMs, `${name} mtime 变化——PG 模式回写了 JSONL`);
    }
    const filesAfter = readdirSync(dir).filter((f) => f.endsWith('.jsonl')).sort();
    assert.deepEqual(filesAfter, filesBefore, `PG 模式运行后目录里 jsonl 文件集合变化：before=${filesBefore.join(',')} after=${filesAfter.join(',')}`);

    rmSync(dir, { recursive: true, force: true });
    const cleanup = new pgmod.Pool({ connectionString: process.env.YX_TEST_DATABASE_URL, max: 1 });
    await cleanup.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`).catch(() => {});
    await cleanup.end();
  });
});
