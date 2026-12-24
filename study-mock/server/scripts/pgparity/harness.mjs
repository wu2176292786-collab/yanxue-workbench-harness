/**
 * 对拍 harness（工作包 2-1）：两个真实后端进程 + 一份快照 + 逐接口对比读。
 *
 * 拓扑（README 有完整时序图与裁决记录）：
 *   1. 生成合成快照（七份 JSONL）落进 dataDirA；
 *   2. boot 内存后端（boot-memory.mjs，唯一分歧是 MemoryAuthStore 播种——
 *      内存模式没有也不可能有别的 auth 播种路径）；
 *   3. 三个确定性用户经 API 登录（建立会话基线；bootstrap 个人空间幂等——
 *      fixture 已含 ws_imp_personal/team，登录只产生会话不产生业务写入分叉）；
 *   4. 经 API 写入补种有效形状（planning PATCH / context POST 等——fixture 的
 *      回放形态面向导入器验收，部分字段形状不满足活读 API；补种走真实写路径，
 *      两侧吃同一份拷贝所以内容一致）；
 *   5. cp -rp dataDirA → snapshotDir（保留时间戳——etag 派生自 mtime）；
 *   6. PG：SQL 预插同一批用户（同 id/phone/name/createdAt）→ 运行
 *      import-jsonl-to-pg.mjs（迁移+单事务导入）→ 拷贝 snapshotDir → dataDirB
 *      → boot PG 后端（原封不动的 src/index.ts + DATABASE_URL）；
 *   7. 三个用户在 PG 侧登录（找到已插用户——不产生新 id）；
 *   8. probes 逐接口对拍。
 *
 * 两侧 env 完全一致（除 DATABASE_URL / PORT / YX_DATA_DIR）：optional 租户模式、
 * AUTH_DEV_MODE=true、YX_TELEMETRY=off、不配 SMS/LLM/浏览器证明密钥外的外部服务。
 */

import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { cpSync, mkdirSync, writeFileSync, rmSync, utimesSync, createWriteStream } from 'node:fs';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { writeParitySnapshot, FIXTURE_USERS, T0 } from './fixture.mjs';
import { mintTenantJwt, mintBrowserProof, bearer, TENANT_SECRET, BROWSER_PROOF_KEY } from './mint.mjs';

const SERVER_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const TSX = join(SERVER_ROOT, 'node_modules', '.bin', 'tsx');

export function freePort() {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

/** 造一张确定性的最小 PNG（二进制对拍用，内容固定不依赖任何库）。 */
export function tinyPng(seedByte = 0x61) {
  // 1x1 透明 PNG 的固定字节 + seed 混入注释区——确定性且两侧逐字节相同。
  const base = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64',
  );
  const copy = Buffer.from(base);
  copy[copy.length - 5] = seedByte;
  return copy;
}

/** 在 dataDir 里铺二进制文件（files/ 不是 JSONL 快照的一部分，单独铺）。 */
export function plantBinaryFiles(dataDir) {
  const filesDir = join(dataDir, 'files');
  mkdirSync(join(filesDir, 'tenants', 't_alpha', 'uploads'), { recursive: true });
  mkdirSync(join(filesDir, 'tenants', 't_beta', 'uploads'), { recursive: true });
  mkdirSync(join(filesDir, 'public'), { recursive: true });
  mkdirSync(join(filesDir, 'uploads'), { recursive: true });
  writeFileSync(join(filesDir, 'tenants', 't_alpha', 'uploads', 'parity-alpha.png'), tinyPng(0x61));
  writeFileSync(join(filesDir, 'tenants', 't_beta', 'uploads', 'parity-beta.png'), tinyPng(0x62));
  writeFileSync(join(filesDir, 'public', 'parity-public.png'), tinyPng(0x63));
  writeFileSync(join(filesDir, 'uploads', 'parity-legacy.png'), tinyPng(0x64));
  // 固定 mtime——etag 派生自 mtime，两侧拷贝也保留它，etag 必须相等。
  const when = new Date(T0);
  for (const rel of [
    'tenants/t_alpha/uploads/parity-alpha.png',
    'tenants/t_beta/uploads/parity-beta.png',
    'public/parity-public.png',
    'uploads/parity-legacy.png',
  ]) {
    utimesSync(join(filesDir, rel), when, when);
  }
}

/**
 * 环境拼装：白名单制（评审 P2-3）。后端环境只允许两类键：
 *   1. 进程生存必需：PATH/HOME/TMPDIR（node 起子进程、临时文件）；
 *   2. 对拍显式配置：本函数写入的固定键。
 * 绝不 spread process.env——宿主 shell 里的 COS_SECRET_ID/ENHANCE_API_KEY/
 * STUDIO_LLM_API_KEY/WECHAT_SECRET/TENCENT_SMS_* 等真实密钥会漏进被测
 * 后端；YX_LOCAL_TRUST_BROWSER=1 会把一切请求强行标成 user actor，agent
 * 脱敏分叉语义就测不到（README 威胁模型已载）；AUTH_REQUIRED/CORS_ORIGIN
 * 等宿主调试键同样会污染对拍前提。缺失的键一律走 src 默认（默认就是
 * 「不配外部服务」）。
 */
export function backendEnv({ port, dataDir, databaseUrl = null }) {
  const env = {
    PATH: process.env.PATH ?? '/usr/bin:/bin',
    ...(process.env.HOME ? { HOME: process.env.HOME } : {}),
    ...(process.env.TMPDIR ? { TMPDIR: process.env.TMPDIR } : {}),
    PORT: String(port),
    HOST: '127.0.0.1',
    YX_DATA_DIR: dataDir,
    NODE_ENV: 'test',
    TENANT_AUTH_MODE: 'optional',
    TENANT_TOKEN_SECRET: TENANT_SECRET,
    AUTH_DEV_MODE: 'true',
    YX_TELEMETRY: 'off',
    YX_BROWSER_PROOF_KEY: BROWSER_PROOF_KEY,
    // 不配 SMS/LLM/COS/地图——对拍不吃外部服务。
    SMS_PROVIDER: 'log',
  };
  if (databaseUrl) env.DATABASE_URL = databaseUrl;
  return env;
}

export function spawnBackend({ kind, port, dataDir, databaseUrl = null, usersFile = null, logPath }) {
  const script = kind === 'memory'
    ? join(SERVER_ROOT, 'scripts', 'pgparity', 'boot-memory.mjs')
    : join(SERVER_ROOT, 'src', 'index.ts');
  const env = backendEnv({ port, dataDir, databaseUrl });
  if (usersFile) env.PGPARITY_USERS_FILE = usersFile;
  const child = spawn(TSX, [script], {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    cwd: SERVER_ROOT,
    // tsx shim 会再 spawn 真实 node 孙子进程——杀 shim 杀不死后端（实证：
    // SIGKILL shim 后 health 仍 200）。detached 成组， teardown 杀整个进程组。
    detached: true,
  });
  if (logPath) {
    const out = createWriteStream(logPath);
    child.stdout.pipe(out);
    child.stderr.pipe(out);
  }
  return child;
}

export async function waitHealthy(port, { timeoutMs = 20000, expectAuthStore } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (res.ok) {
        const body = await res.json();
        if (expectAuthStore && body?.drivers?.authStore !== expectAuthStore) {
          throw new Error(`health 报告的 authStore 是 ${body?.drivers?.authStore}，预期 ${expectAuthStore}——boot 错模式`);
        }
        return body;
      }
      lastError = new Error(`health ${res.status}`);
    } catch (err) {
      lastError = err;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`backend :${port} 在 ${timeoutMs}ms 内未就绪：${lastError?.message ?? 'unknown'}`);
}

export async function api(port, method, path, { token = null, body = undefined, headers = {}, raw = false, contentType = 'application/json' } = {}) {
  const init = { method, headers: { ...headers } };
  if (token) init.headers.authorization = `Bearer ${token}`;
  if (body !== undefined) {
    init.headers['content-type'] = contentType;
    init.body = typeof body === 'string' ? body : JSON.stringify(body);
  }
  const res = await fetch(`http://127.0.0.1:${port}${path}`, init);
  const buf = Buffer.from(await res.arrayBuffer());
  if (raw) return { status: res.status, headers: res.headers, body: buf };
  let json = null;
  const text = buf.toString('utf8');
  try { json = JSON.parse(text); } catch { /* non-json */ }
  return { status: res.status, headers: res.headers, json, text, body: buf };
}

/** legacy 登录（AUTH_DEV_MODE echo 验证码）。返回 { token, userId, loginBody }。 */
export async function loginUser(port, phone, name) {
  const send = await api(port, 'POST', '/api/auth/send-code', { body: { phone } });
  if (send.status !== 200 || !send.json?.devCode) {
    throw new Error(`send-code 失败（:${port} ${phone}）：status=${send.status} body=${send.text.slice(0, 200)}`);
  }
  const login = await api(port, 'POST', '/api/auth/login', { body: { phone, code: send.json.devCode, name } });
  if (login.status !== 200 || !login.json?.token) {
    throw new Error(`login 失败（:${port} ${phone}）：status=${login.status} body=${login.text.slice(0, 200)}`);
  }
  return { token: login.json.token, userId: login.json.user?.id, loginBody: login.json };
}

/** 带浏览器证明的写请求（user actor）。proof 绑定 method/path/content-type/原始字节。 */
export async function apiAsUser(port, method, path, { jwt, body = {}, tenant = 't_alpha', inst = 'inst_pgparity_test', rawBody: rawOverride = null, contentType = null } = {}) {
  // 证明绑定 method/path/content-type/正文字节——multipart 等非 JSON 上传
  // 也必须按真实字节签名（rawBody 覆盖时 body 参数被忽略）。
  const rawBody = rawOverride ?? JSON.stringify(body);
  const type = contentType ?? 'application/json';
  const proof = mintBrowserProof({ tenant, inst, method, path, type, bodyBytes: rawBody });
  return api(port, method, path, {
    token: jwt,
    body: rawBody,
    contentType: type,
    headers: { 'x-yx-browser-proof': proof },
  });
}

/**
 * 对拍编排。options:
 *   databaseUrl   —— PG 连接串（库已存在、可为空库）
 *   workDir       —— 工作目录（会建 A/B/snapshot 子目录）
 *   seedApiWrites —— async ({port, jwtAlpha, users}) => void，补种写（可选）
 *   log           —— (msg) => void
 * 返回 ctx 供 probes 使用；调用方负责 teardown()。
 */
export async function setupParity({ databaseUrl, workDir, seedApiWrites = null, log = () => {}, pgImportExtraArgs = [] }) {
  const dirA = join(workDir, 'A');
  const dirSnap = join(workDir, 'snapshot');
  const dirB = join(workDir, 'B');
  rmSync(workDir, { recursive: true, force: true });
  mkdirSync(dirA, { recursive: true });

  // 1. 快照 + 二进制
  writeParitySnapshot(dirA);
  plantBinaryFiles(dirA);
  log('snapshot written (7 jsonl + binary files)');

  // 2. 用户清单文件（boot-memory 播种用）
  const usersFile = join(workDir, 'users.json');
  writeFileSync(usersFile, JSON.stringify(FIXTURE_USERS));

  // 3. boot 内存后端
  const portA = await freePort();
  const procA = spawnBackend({
    kind: 'memory', port: portA, dataDir: dirA, usersFile,
    logPath: join(workDir, 'memory.log'),
  });
  const procs = [procA];
  const killTree = (p) => {
    try {
      process.kill(-p.pid, 'SIGKILL');
    } catch {
      try { p.kill('SIGKILL'); } catch { /* already dead */ }
    }
  };
  const teardown = async () => {
    for (const p of procs) killTree(p);
    await new Promise((r) => setTimeout(r, 300));
    for (const p of procs) killTree(p);
  };
  try {
    await waitHealthy(portA, { expectAuthStore: 'memory' });
    log(`memory backend up :${portA}`);

    // 4. 登录三用户（会话基线）
    const sessionsA = {};
    for (const u of FIXTURE_USERS) {
      sessionsA[u.id] = await loginUser(portA, u.phone, u.name);
    }
    log('memory-side logins done (3 users)');

    // 5. API 补种（有效形状）
    const jwtAlpha = mintTenantJwt({ sub: 't_alpha' });
    if (seedApiWrites) {
      await seedApiWrites({ port: portA, jwtAlpha, users: sessionsA, log });
      log('api seeding done');
    }

    // 6. 拷贝快照（保时间戳）
    cpSync(dirA, dirSnap, { recursive: true, preserveTimestamps: true });
    cpSync(dirA, dirB, { recursive: true, preserveTimestamps: true });
    log('snapshot copied (preserveTimestamps)');

    // 7. PG 侧准备，顺序有硬依赖：
    //    a) 每次运行独立的随机 schema（评审 P2-5）：CREATE SCHEMA pgparity_run_<hex>，
    //       绝不 DROP public——database-url 不再必须是「整个库一次性」，共享测试库
    //       的 public schema 与其他数据不会被清空（每次运行仍是干净空 schema，
    //       补种 id 随机不再依赖重置）。同时顺手回收上一次运行遗留的
    //       pgparity_run_* schema（只认这个前缀，别的不碰）。
    //    b) 迁移（tsx 直跑 src/db/pool.ts 的 runMigrations——users 表由迁移创建）；
    //       迁移与后续全部连接都走 search_path 钉到本运行 schema 的连接串。
    //    c) SQL 预插确定性用户——导入器在写入前校验「业务行引用的用户在库」，
    //       用户必须在导入前存在；
    //    d) import-jsonl-to-pg。
    const pg = (await import('pg')).default;
    const { randomUUID } = await import('node:crypto');
    const runSchema = 'pgparity_run_' + randomUUID().replaceAll('-', '').slice(0, 12);
    const scopedUrl = databaseUrl
      + (databaseUrl.includes('?') ? '&' : '?')
      + `options=-c%20search_path%3D${runSchema}`;
    {
      const reset = new pg.Pool({ connectionString: databaseUrl, max: 1 });
      try {
        await reset.query(`CREATE SCHEMA ${runSchema}`);
        const stale = await reset.query(
          "SELECT schema_name FROM information_schema.schemata WHERE schema_name LIKE 'pgparity_run_%' AND schema_name <> $1",
          [runSchema],
        );
        for (const row of stale.rows) {
          await reset.query(`DROP SCHEMA ${row.schema_name} CASCADE`).catch(() => {});
        }
        log(`pg schema ${runSchema} created（随机隔离，public 不动；回收 ${stale.rows.length} 个遗留运行 schema）`);
        // 迁移（不复用导入器内部的迁移步骤：用户预插必须发生在迁移之后、导入之前）
        const { createPool, runMigrations } = await import('../../src/db/pool.ts');
        const migPool = createPool(scopedUrl);
        try {
          await runMigrations(migPool, join(SERVER_ROOT, 'migrations'));
          log('pg migrations applied');
        } finally {
          await migPool.end();
        }
        // 用户预插必须在运行 schema 内（迁移把 users 建在那里）——reset 池
        // 连的是数据库默认 search_path（public），插错了 schema。
        const scoped = new pg.Pool({ connectionString: scopedUrl, max: 1 });
        try {
          for (const u of FIXTURE_USERS) {
            await scoped.query(
              'INSERT INTO users (id, phone, name, org, created_at) VALUES ($1, $2, $3, $4, to_timestamp($5 / 1000.0)) ON CONFLICT (id) DO NOTHING',
              [u.id, u.phone, u.name, u.org ?? '', u.createdAt],
            );
          }
        } finally {
          await scoped.end();
        }
        log('pg users pre-inserted');
      } finally {
        await reset.end();
      }
    }
    const importResult = await new Promise((resolve) => {
      const child = spawn('node', [
        join(SERVER_ROOT, 'scripts', 'import-jsonl-to-pg.mjs'),
        '--source', dirSnap,
        '--database-url', scopedUrl,
        '--json',
        ...pgImportExtraArgs,
      // 同 backendEnv 的白名单语义：导入器只需要 PATH（其余配置全部走 argv），
      // 宿主 YX_IMPORT_* 等键漏进来会产生 argv 与环境变量双源矛盾。
      ], { cwd: SERVER_ROOT, env: { PATH: process.env.PATH ?? '/usr/bin:/bin', ...(process.env.HOME ? { HOME: process.env.HOME } : {}) } });
      let out = '';
      let err = '';
      child.stdout.on('data', (d) => { out += d; });
      child.stderr.on('data', (d) => { err += d; });
      child.on('exit', (code) => resolve({ code, out, err }));
    });
    if (importResult.code !== 0) {
      throw new Error(`import-jsonl-to-pg 失败（exit ${importResult.code}）：${importResult.err.slice(-600)}`);
    }
    log('jsonl snapshot imported to pg');

    const admin = new pg.Pool({ connectionString: scopedUrl, max: 2 });
    try {
      for (const u of FIXTURE_USERS) {
        await admin.query(
          'INSERT INTO users (id, phone, name, org, created_at) VALUES ($1, $2, $3, $4, to_timestamp($5 / 1000.0)) ON CONFLICT (id) DO NOTHING',
          [u.id, u.phone, u.name, u.org ?? '', u.createdAt],
        );
      }
      log('pg users pre-inserted');
    } finally {
      await admin.end();
    }

    // 8. boot PG 后端（原封 src/index.ts）
    const portB = await freePort();
    const procB = spawnBackend({
      kind: 'pg', port: portB, dataDir: dirB, databaseUrl: scopedUrl,
      logPath: join(workDir, 'pg.log'),
    });
    procs.push(procB);
    await waitHealthy(portB, { expectAuthStore: 'postgres' });
    log(`pg backend up :${portB}`);

    // 9. PG 侧登录
    const sessionsB = {};
    for (const u of FIXTURE_USERS) {
      sessionsB[u.id] = await loginUser(portB, u.phone, u.name);
    }
    log('pg-side logins done (3 users)');

    return {
      ports: { jsonl: portA, pg: portB },
      dirs: { A: dirA, B: dirB, snapshot: dirSnap },
      sessions: { jsonl: sessionsA, pg: sessionsB },
      users: FIXTURE_USERS,
      teardown,
      databaseUrl: scopedUrl,
      workDir,
    };
  } catch (err) {
    await teardown();
    throw err;
  }
}

export { mintTenantJwt, bearer, TENANT_SECRET, BROWSER_PROOF_KEY, FIXTURE_USERS, T0 };
