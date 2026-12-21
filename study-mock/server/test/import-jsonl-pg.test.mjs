/**
 * JSONL → PostgreSQL 导入器的真实数据库集成测试。
 * 需要 YX_TEST_DATABASE_URL 指向一个隔离的本地实例；未配置时整体跳过（CI 里有专门任务跑）。
 *
 * 验收标准对应：
 * - 首轮逐表行数与主键集合符合独立预期（不是日志行数）；
 * - 同一快照导入两次：第二轮新增/更新/删除全零，两轮全表全列比较一致，源文件字节不变；
 * - 金额逐项精确（1 分 / 0 分 / 未核价 / 待询价 / 大额安全整数 / 小数数量 / 引用快照 / 报价各版本）；
 * - 负向：缺引用用户、同键异值、坏行、外键失败——全部非零退出且不留半批。
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { importJsonlToPg } from '../scripts/import-jsonl-core.mjs';
import { runMigrations } from '../src/db/pool.ts';
import { subtotalMinor } from '../src/planning/budget.ts';
import { writeSnapshotDir, TRUSTED_USERS, encode, T0 } from './import-jsonl-fixture.mjs';

const MIGRATIONS_DIR = new URL('../migrations', import.meta.url).pathname;

const TEST_URL = process.env.YX_TEST_DATABASE_URL;
const describe = TEST_URL ? test : test.skip;
const CLI = new URL('../scripts/import-jsonl-to-pg.mjs', import.meta.url).pathname;

const schema = 'import_test_' + randomUUID().replaceAll('-', '');
let admin;
let pool;

const silence = () => {};
const byTableGet = (report, table) => report.tables.find((row) => row.table === table);

function client(url) {
  return new pg.Pool({ connectionString: url ?? TEST_URL, max: 2, options: `-c search_path=${schema}` });
}

/** 稳定序列化：对象键排序，保证两轮全列比较有确定结果。 */
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    if (value instanceof Date) return JSON.stringify(value.toISOString());
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

const TABLE_PKS = {
  projects: 'id',
  project_materials: 'id',
  templates: 'id',
  asset_folders: 'id',
  assets: 'id',
  workspaces: 'id',
  workspace_members: 'workspace_id, user_id',
  workspace_invites: 'id',
  project_planning: 'project_id',
  project_planning_history: 'project_id, revision',
  context_entities: 'scope, kind, id',
  project_visual: 'project_id',
};

async function snapshotTables(db) {
  const snap = {};
  for (const [table, pk] of Object.entries(TABLE_PKS)) {
    const { rows } = await db.query(`SELECT * FROM ${table} ORDER BY ${pk}`);
    snap[table] = rows.map((row) => canonical(row));
  }
  return snap;
}

async function seedUsers(db, users) {
  await runMigrations(db, MIGRATIONS_DIR);
  for (const u of users) {
    await db.query('INSERT INTO users (id, phone, name) VALUES ($1, $2, $3) ON CONFLICT (id) DO NOTHING', [u.id, u.phone, u.name]);
  }
}

before(async () => {
  if (!TEST_URL) return;
  admin = new pg.Pool({ connectionString: TEST_URL, max: 1 });
  await admin.query(`CREATE SCHEMA ${schema}`);
  pool = client();
});

after(async () => {
  if (pool) await pool.end();
  if (admin) {
    await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin.end();
  }
});

// ---------------------------------------------------------------- 首轮 + 二轮 + 金额

describe('首轮导入：逐表行数、主键集合与抽查内容符合独立预期', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'yx-import-snap-'));
  const { files, expected } = writeSnapshotDir(dir);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bytesBefore = Object.fromEntries(Object.keys(files).map((f) => [f, readFileSync(join(dir, f))]));

  await seedUsers(pool, TRUSTED_USERS);
  const report1 = await importJsonlToPg({
    sourceDir: dir, databaseUrl: TEST_URL, schema, log: silence,
  });
  assert.equal(report1.ok, true);

  // 报告计数：首轮新增+相同跳过覆盖全部预期、没有冲突。
  // 策划历史的当前版本由 017 触发器在插当前行时产生，逐版补写时它如实是「相同跳过」，
  // 所以 planning_history 首轮 identical 恰好是存活项目的数量（当前版本数）。
  for (const row of report1.tables) {
    assert.equal(row.inserted + row.identical, row.expected, `${row.table} 首轮应全部入库`);
    assert.equal(row.conflicts, 0);
  }
  assert.equal(byTableGet(report1, 'project_planning_history').identical, 2, '两个存活项目的当前版本历史由触发器产生');
  assert.equal(byTableGet(report1, 'projects').inserted, 4);

  // 主键集合独立核对
  const idsOf = async (table, col) => (await pool.query(`SELECT ${col} AS id FROM ${table}`)).rows.map((r) => r.id).sort();
  assert.deepEqual(await idsOf('projects', 'id'), [...expected.projectIds].sort());
  assert.deepEqual(await idsOf('templates', 'id'), [...expected.templateIds].sort());
  assert.deepEqual(await idsOf('asset_folders', 'id'), [...expected.folderIds].sort());
  assert.deepEqual(await idsOf('assets', 'id'), [...expected.assetIds].sort());
  assert.deepEqual(await idsOf('workspaces', 'id'), [...expected.workspaceIds].sort());
  assert.deepEqual(await idsOf('workspace_invites', 'id'), [...expected.inviteIds].sort());
  const memberRows = (await pool.query('SELECT workspace_id, user_id FROM workspace_members')).rows.map((r) => [r.workspace_id, r.user_id]).sort();
  assert.deepEqual(memberRows, [...expected.memberKeys].sort());
  const contextKeys = (await pool.query('SELECT scope, kind, id FROM context_entities')).rows.map((r) => [r.scope, r.kind, r.id]).sort();
  assert.deepEqual(contextKeys, [...expected.contextKeys].sort());
  assert.deepEqual(await idsOf('project_visual', 'project_id'), [...expected.visualProjectIds].sort());
  // 物料行总数与归属
  const materials = (await pool.query('SELECT id, project_id FROM project_materials')).rows;
  assert.equal(materials.length, 3);
  assert.ok(materials.every((r) => r.project_id === 'p_imp_main'));

  // 抽查：租户、时间、版本、空值、数组顺序
  const main = (await pool.query('SELECT * FROM projects WHERE id = $1', ['p_imp_main'])).rows[0];
  assert.equal(main.tenant_id, 't_alpha');
  assert.equal(main.headcount, 97);
  assert.deepEqual(main.courses, ['植物观察', '自然笔记']);
  assert.equal(main.created_at.getTime(), T0);
  assert.equal(main.updated_at.getTime(), T0 + 50);
  const legacy = (await pool.query('SELECT * FROM projects WHERE id = $1', ['p_imp_legacy'])).rows[0];
  assert.equal(legacy.tenant_id, null);
  assert.equal(legacy.school, null);
  assert.equal(legacy.workspace_id, null);
  assert.equal(legacy.anon_key, 'anon-legacy-1');
  assert.equal(legacy.status, 'archived');

  const row1 = (await pool.query('SELECT * FROM project_materials WHERE id = $1', ['pm_imp_1'])).rows[0];
  assert.equal(row1.quantity, 3);
  assert.deepEqual(row1.specs, { size: 'a3', studio: { rev: 3 } });
  assert.equal(row1.asset_id, 'a_imp_poster');
  const row2 = (await pool.query('SELECT * FROM project_materials WHERE id = $1', ['pm_imp_2'])).rows[0];
  assert.equal(row2.asset_id, null);
  assert.deepEqual(row2.specs, { size: '800x70', note: '验收批注' });

  const seed = (await pool.query('SELECT * FROM templates WHERE id = $1', ['seed_poster_nature'])).rows[0];
  assert.equal(seed.origin, 'seed');
  assert.equal(seed.tenant_id, null);
  assert.equal(seed.reference_images.length, 1);
  assert.equal(seed.reference_images[0].author, '原作者');
  const legacyTpl = (await pool.query('SELECT * FROM templates WHERE id = $1', ['tpl_imp_legacy'])).rows[0];
  assert.equal(legacyTpl.material_id, 'poster');
  assert.equal(legacyTpl.composition_notes, '旧提示词内容');

  const childFolder = (await pool.query('SELECT * FROM asset_folders WHERE id = $1', ['af_imp_child'])).rows[0];
  assert.equal(childFolder.parent_id, 'af_imp_root');
  const posterAsset = (await pool.query('SELECT record FROM assets WHERE id = $1', ['a_imp_poster'])).rows[0];
  assert.equal(posterAsset.record.folderId, 'af_imp_child');
  assert.deepEqual(posterAsset.record.tags, ['验收', '海报']); // 数组顺序保持
  const purging = (await pool.query('SELECT record FROM assets WHERE id = $1', ['a_imp_purging'])).rows[0];
  assert.equal(purging.record.purging, true);
  assert.ok(purging.record.trashedAt);

  const memberInvited = (await pool.query('SELECT * FROM workspace_members WHERE workspace_id = $1 AND user_id = $2', ['ws_imp_team', 'u_imp_third'])).rows[0];
  assert.equal(memberInvited.status, 'invited');
  assert.equal(memberInvited.joined_at, null);
  const inviteAccepted = (await pool.query('SELECT * FROM workspace_invites WHERE id = $1', ['wsi_imp_accepted'])).rows[0];
  assert.equal(inviteAccepted.accepted_at.getTime(), T0 + 86_400_000);
  assert.equal(inviteAccepted.accepted_by, 'u_imp_member');
  const inviteExpired = (await pool.query('SELECT * FROM workspace_invites WHERE id = $1', ['wsi_imp_expired'])).rows[0];
  assert.equal(inviteExpired.accepted_at, null);

  // 策划当前行与历史
  const planning = (await pool.query('SELECT * FROM project_planning WHERE project_id = $1', ['p_imp_main'])).rows[0];
  assert.equal(planning.revision, 3);
  assert.equal(planning.tenant_id, 't_alpha');
  assert.equal(planning.updated_at.getTime(), T0 + 2 * 86_400_000);
  const history = (await pool.query('SELECT revision, doc FROM project_planning_history WHERE project_id = $1 ORDER BY revision', ['p_imp_main'])).rows;
  assert.deepEqual(history.map((h) => h.revision), [1, 2, 3]);
  assert.equal(history[0].doc.revision, 1);
  // 删除后重建：只有两版重建历史
  const rebornHistory = (await pool.query('SELECT revision, doc FROM project_planning_history WHERE project_id = $1 ORDER BY revision', ['p_imp_reborn'])).rows;
  assert.equal(rebornHistory.length, 2);
  assert.equal(rebornHistory[0].doc.note, '重建');
  // 彻底删除的策划不存在
  assert.equal((await pool.query('SELECT COUNT(*) AS n FROM project_planning WHERE project_id = $1', ['p_imp_deleted'])).rows[0].n, '0');

  // 视觉：hero-only 行 spec_revision=0、租户按项目补齐
  const betaVisual = (await pool.query('SELECT * FROM project_visual WHERE project_id = $1', ['p_imp_beta'])).rows[0];
  assert.equal(betaVisual.spec_revision, expected.visualBetaSpecRevision);
  assert.equal(betaVisual.tenant_id, expected.visualBetaTenant);
  assert.equal(betaVisual.spec, null);
  assert.equal(betaVisual.hero.assetId, 'a_imp_beta');
  const mainVisual = (await pool.query('SELECT * FROM project_visual WHERE project_id = $1', ['p_imp_main'])).rows[0];
  assert.equal(mainVisual.spec_revision, 2);
  assert.equal(mainVisual.hero.url, '/api/files/y');
  assert.equal(mainVisual.updated_at.getTime(), Math.max(T0 + 86_400_000, T0 + 3 * 86_400_000));

  // 源文件字节不变
  for (const [file, before] of Object.entries(bytesBefore)) {
    assert.deepEqual(readFileSync(join(dir, file)), before, `${file} 字节必须不变`);
  }
});

describe('第二轮导入：相同快照重跑零新增零更新零删除，两轮全表全列一致', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'yx-import-snap2-'));
  const { files } = writeSnapshotDir(dir);
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  // 用独立 schema 再跑一遍完整流程，避免依赖上一个测试的顺序状态
  const schema2 = schema + '_second';
  await admin.query(`CREATE SCHEMA ${schema2}`);
  t.after(async () => {
    await admin.query(`DROP SCHEMA IF EXISTS ${schema2} CASCADE`);
  });
  const pool2 = new pg.Pool({ connectionString: TEST_URL, max: 2, options: `-c search_path=${schema2}` });
  t.after(async () => {
    await pool2.end();
  });

  await seedUsers(pool2, TRUSTED_USERS);
  const bytesBefore = Object.fromEntries(Object.keys(files).map((f) => [f, readFileSync(join(dir, f))]));

  const round1 = await importJsonlToPg({ sourceDir: dir, databaseUrl: TEST_URL, schema: schema2, log: silence });
  assert.equal(round1.ok, true);
  const snap1 = await snapshotTables(pool2);

  const round2 = await importJsonlToPg({ sourceDir: dir, databaseUrl: TEST_URL, schema: schema2, log: silence });
  assert.equal(round2.ok, true);
  const snap2 = await snapshotTables(pool2);

  // 第二轮：新增/冲突全零，全部相同跳过；历史无重复、无版本漂移
  for (const row of round2.tables) {
    assert.equal(row.inserted, 0, `${row.table} 第二轮不应有新增`);
    assert.equal(row.conflicts, 0, `${row.table} 第二轮不应有冲突`);
    assert.equal(row.identical, row.expected, `${row.table} 第二轮应全部相同跳过`);
  }
  const historyCount1 = (await pool2.query('SELECT COUNT(*) AS n FROM project_planning_history')).rows[0].n;
  assert.equal(Number(historyCount1), 5, '策划历史总数（主项目 3 版 + 重建项目 2 版）不增不减');

  // 两轮全表全列比较（含生成列、时间戳、JSONB、历史）
  assert.deepEqual(Object.keys(snap1), Object.keys(snap2));
  for (const table of Object.keys(snap1)) {
    assert.deepEqual(snap2[table], snap1[table], `${table} 两轮全列必须一致`);
  }
  // 非零内容证明比较不是空集对空集
  assert.ok(snap1.projects.length >= 4);
  assert.ok(snap1.project_planning_history.length >= 5);
  assert.ok(snap1.context_entities.length >= 8);

  for (const [file, beforeBytes] of Object.entries(bytesBefore)) {
    assert.deepEqual(readFileSync(join(dir, file)), beforeBytes, `${file} 两轮后字节必须不变`);
  }
});

describe('金额与数量逐项精确：整数分原值落库，预算函数复核 2500×33/1000=83', async () => {
  const docRow = (await pool.query('SELECT doc FROM project_planning WHERE project_id = $1', ['p_imp_main'])).rows[0];
  const items = docRow.doc.budgetItems;
  const byId = new Map(items.map((i) => [i.itemId, i]));
  // 逐项：1 分、0 分、未核价、大额安全整数、小数数量
  assert.equal(byId.get('bi_imp_cent').unitPriceMinor, 1);
  assert.equal(byId.get('bi_imp_free').unitPriceMinor, 0);
  assert.equal(byId.get('bi_imp_free').priceSource, 'confirmed');
  assert.equal(byId.get('bi_imp_ticket').unitPriceMinor, null);
  assert.equal(byId.get('bi_imp_big').unitPriceMinor, 999999999999);
  assert.equal(byId.get('bi_imp_bus').quantityMilli, 2500);
  assert.equal(byId.get('bi_imp_bus').unitPriceMinor, 33);
  // 引用快照逐项
  const snapshot = byId.get('bi_imp_bus').hubRef.snapshot;
  assert.equal(snapshot.amountMinor, 33);
  assert.equal(snapshot.priceState, 'priced');
  assert.equal(snapshot.status, 'confirmed');
  // 人均预算（分）原值
  assert.equal(docRow.doc.requirements.budgetPerHead.value, 35000);
  assert.equal(docRow.doc.requirements.budgetPerHead.status, 'pending');

  // SQL 侧精确比较（numeric/bigint 语义）
  const numeric = await pool.query(
    `SELECT COUNT(*) AS n FROM project_planning,
       jsonb_array_elements(doc->'budgetItems') AS item
      WHERE project_id = 'p_imp_main' AND item->>'itemId' = 'bi_imp_big'
        AND (item->>'unitPriceMinor')::numeric = 999999999999`,
  );
  assert.equal(Number(numeric.rows[0].n), 1);

  // 报价各版本逐项（含待询价、1 分、0 分 free、大额、zero_unverified）
  const quote = (await pool.query("SELECT record FROM context_entities WHERE scope = 'tenant:t_alpha' AND kind = 'quote' AND id = 'q_alpha_1'")).rows[0];
  const revisions = quote.record.revisions;
  assert.equal(revisions.length, 6);
  const byRev = new Map(revisions.map((r) => [r.revision, r]));
  assert.equal(byRev.get(1).priceState, 'pending_inquiry');
  assert.equal(byRev.get(1).amountMinor, null);
  assert.equal(byRev.get(2).amountMinor, 33);
  assert.equal(byRev.get(3).amountMinor, 1);
  assert.equal(byRev.get(4).priceState, 'free');
  assert.equal(byRev.get(4).amountMinor, 0);
  assert.equal(byRev.get(5).amountMinor, 999999999999);
  assert.equal(byRev.get(6).priceState, 'zero_unverified');
  assert.equal(byRev.get(6).amountMinor, 0);

  // 历史版本里的金额同样逐项精确（rev 1 与 rev 3 的 doc 都要在）
  const historyDocs = (await pool.query('SELECT revision, doc FROM project_planning_history WHERE project_id = $1 ORDER BY revision', ['p_imp_main'])).rows;
  for (const h of historyDocs) {
    const bus = h.doc.budgetItems.find((i) => i.itemId === 'bi_imp_bus');
    assert.equal(bus.quantityMilli, 2500);
    assert.equal(bus.unitPriceMinor, 33);
  }

  // 预算函数复核：2500 × 33 分 / 1000 = 83 分（半数进位）；未定价仍是 null
  assert.equal(subtotalMinor({ quantityMilli: 2500, unitPriceMinor: 33 }), 83);
  assert.equal(subtotalMinor({ quantityMilli: 2500, unitPriceMinor: null }), null);
});

// ---------------------------------------------------------------- 负向用例

async function freshSchema(name) {
  const s = `${schema}_${name}`;
  await admin.query(`CREATE SCHEMA ${s}`);
  const db = new pg.Pool({ connectionString: TEST_URL, max: 2, options: `-c search_path=${s}` });
  return { schemaName: s, db, drop: async () => { await db.end(); await admin.query(`DROP SCHEMA IF EXISTS ${s} CASCADE`); } };
}

describe('负向：缺引用用户 → 非零退出且不留半批', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'yx-import-nouser-'));
  writeSnapshotDir(dir);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { schemaName, db, drop } = await freshSchema('nouser');
  t.after(drop);
  // 不 seed 用户
  await assert.rejects(
    importJsonlToPg({ sourceDir: dir, databaseUrl: TEST_URL, schema: schemaName, log: silence }),
    (err) => err.category === 'missing_referenced_users' && /u_imp_owner/.test(err.message),
  );
  // 不留半批：业务表全空
  for (const table of ['projects', 'templates', 'workspaces', 'context_entities']) {
    assert.equal((await db.query(`SELECT COUNT(*) AS n FROM ${table}`)).rows[0].n, '0');
  }
});

describe('负向：同键异值 → 冲突报错回滚，原数据原样保留', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'yx-import-conflict-'));
  writeSnapshotDir(dir);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { schemaName, db, drop } = await freshSchema('conflict');
  t.after(drop);
  await seedUsers(db, TRUSTED_USERS);
  await importJsonlToPg({ sourceDir: dir, databaseUrl: TEST_URL, schema: schemaName, log: silence });
  const before = await snapshotTables(db);

  // 修改快照中一个项目的名字（同键异值）
  const projectsPath = join(dir, 'projects.jsonl');
  const lines = readFileSync(projectsPath, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const create = lines.find((l) => l.kind === 'create' && l.projectId === 'p_imp_main');
  create.record.name = '被篡改的项目名';
  writeFileSync(projectsPath, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');

  await assert.rejects(
    importJsonlToPg({ sourceDir: dir, databaseUrl: TEST_URL, schema: schemaName, log: silence }),
    (err) => err.category === 'conflict',
  );
  // 原数据原样保留（全表全列一致）
  const afterSnap = await snapshotTables(db);
  for (const table of Object.keys(before)) {
    assert.deepEqual(afterSnap[table], before[table], `${table} 冲突回滚后必须与导入前一致`);
  }
});

describe('负向：坏行/截断 → 非零退出，数据库未被触碰', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'yx-import-badline-'));
  const snapshot = writeSnapshotDir(dir);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { schemaName, db, drop } = await freshSchema('badline');
  t.after(drop);
  await seedUsers(db, TRUSTED_USERS);
  // 截断一行
  writeFileSync(join(dir, 'templates.jsonl'), snapshot.files['templates.jsonl'] + '{"kind":"put","id":"tpl_broken"');
  await assert.rejects(
    importJsonlToPg({ sourceDir: dir, databaseUrl: TEST_URL, schema: schemaName, log: silence }),
    (err) => err.category === 'bad_line' && err.file === 'templates.jsonl',
  );
  assert.equal((await db.query('SELECT COUNT(*) AS n FROM templates')).rows[0].n, '0');
});

describe('负向：无法解析的操作 → 非零退出', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'yx-import-badop-'));
  const snapshot = writeSnapshotDir(dir);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { schemaName, db, drop } = await freshSchema('badop');
  t.after(drop);
  await seedUsers(db, TRUSTED_USERS);
  writeFileSync(join(dir, 'context.jsonl'), snapshot.files['context.jsonl'] + encode([{ op: 'merge', scope: 'local', kind: 'profile', id: 'x', record: {} }]));
  await assert.rejects(
    importJsonlToPg({ sourceDir: dir, databaseUrl: TEST_URL, schema: schemaName, log: silence }),
    (err) => err.category === 'unparseable_op',
  );
  assert.equal((await db.query('SELECT COUNT(*) AS n FROM context_entities')).rows[0].n, '0');
});

describe('负向：悬空外键（孤儿物料文件夹）→ PG 外键失败回滚', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'yx-import-fk-'));
  writeSnapshotDir(dir);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { schemaName, db, drop } = await freshSchema('fkfail');
  t.after(drop);
  await seedUsers(db, TRUSTED_USERS);
  // 把子文件夹的 parentId 指向不存在的文件夹
  const content = readFileSync(join(dir, 'assets.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const child = content.find((l) => l.folder && l.folder.id === 'af_imp_child');
  child.folder.parentId = 'af_nonexistent';
  writeFileSync(join(dir, 'assets.jsonl'), content.map((l) => JSON.stringify(l)).join('\n') + '\n');
  await assert.rejects(
    importJsonlToPg({ sourceDir: dir, databaseUrl: TEST_URL, schema: schemaName, log: silence }),
    (err) => err.category === 'foreign_key_violation' && err.table === 'assets',
  );
  // 回滚：文件夹与素材一行不留
  assert.equal((await db.query('SELECT COUNT(*) AS n FROM asset_folders')).rows[0].n, '0');
  assert.equal((await db.query('SELECT COUNT(*) AS n FROM assets')).rows[0].n, '0');
});

describe('负向：中途写入失败（唯一约束撞车）→ 真实 unique_violation，不被误判为同键异值，整批回滚', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'yx-import-unique-'));
  writeSnapshotDir(dir);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { schemaName, db, drop } = await freshSchema('uniquevio');
  t.after(drop);
  await seedUsers(db, TRUSTED_USERS);
  // 两份邀请 id 不同但 tokenHash 相同：token_hash 是唯一索引。
  // 裸 ON CONFLICT DO NOTHING 会把它吞成「同键异值」，点名判重键后必须如实报 unique_violation。
  const content = readFileSync(join(dir, 'workspaces.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const pending = content.find((l) => l.kind === 'invite' && l.invite.id === 'wsi_imp_pending');
  pending.invite.tokenHash = 'hash-accepted-fixture';
  writeFileSync(join(dir, 'workspaces.jsonl'), content.map((l) => JSON.stringify(l)).join('\n') + '\n');
  await assert.rejects(
    importJsonlToPg({ sourceDir: dir, databaseUrl: TEST_URL, schema: schemaName, log: silence }),
    (err) => err.category === 'unique_violation' && err.table === 'workspaces',
  );
  // 中途失败回滚：projects/templates/assets 已写过也一行不留
  for (const table of ['projects', 'templates', 'assets', 'workspaces', 'workspace_invites']) {
    assert.equal((await db.query(`SELECT COUNT(*) AS n FROM ${table}`)).rows[0].n, '0', `${table} 回滚后应为空`);
  }
});

describe('负向：不安全金额（浮点分）→ 整批拒绝，不舍入', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'yx-import-float-'));
  writeSnapshotDir(dir);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { schemaName, db, drop } = await freshSchema('floatmoney');
  t.after(drop);
  await seedUsers(db, TRUSTED_USERS);
  const content = readFileSync(join(dir, 'planning.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const first = content.find((l) => l.kind === 'put' && l.projectId === 'p_imp_main');
  first.doc.budgetItems[0].unitPriceMinor = 33.5;
  writeFileSync(join(dir, 'planning.jsonl'), content.map((l) => JSON.stringify(l)).join('\n') + '\n');
  await assert.rejects(
    importJsonlToPg({ sourceDir: dir, databaseUrl: TEST_URL, schema: schemaName, log: silence }),
    (err) => err.category === 'unsafe_number',
  );
  assert.equal((await db.query('SELECT COUNT(*) AS n FROM project_planning')).rows[0].n, '0');
});

describe('负向：策划文档缺时间/坏版本 → 非零退出，不取纪元不取导入时间', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'yx-import-planningtime-'));
  writeSnapshotDir(dir);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { schemaName, db, drop } = await freshSchema('planningtime');
  t.after(drop);
  await seedUsers(db, TRUSTED_USERS);
  const content = readFileSync(join(dir, 'planning.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const last = content.filter((l) => l.kind === 'put' && l.projectId === 'p_imp_main').at(-1);
  delete last.doc.updatedAt;
  writeFileSync(join(dir, 'planning.jsonl'), content.map((l) => JSON.stringify(l)).join('\n') + '\n');
  await assert.rejects(
    importJsonlToPg({ sourceDir: dir, databaseUrl: TEST_URL, schema: schemaName, log: silence }),
    (err) => err.category === 'invalid_record' && err.file === 'planning.jsonl',
  );
  assert.equal((await db.query('SELECT COUNT(*) AS n FROM project_planning')).rows[0].n, '0');
});

describe('负向：源目录无业务文件 / 缺业务文件 → 配置错误', async () => {
  const empty = mkdtempSync(join(tmpdir(), 'yx-import-empty-'));
  await assert.rejects(
    importJsonlToPg({ sourceDir: empty, databaseUrl: TEST_URL, schema, log: silence }),
    (err) => err.name === 'ImportConfigError' && /没有任何业务/.test(err.message),
  );
  const partial = mkdtempSync(join(tmpdir(), 'yx-import-partial-'));
  writeFileSync(join(partial, 'projects.jsonl'), encode([]));
  await assert.rejects(
    importJsonlToPg({ sourceDir: partial, databaseUrl: TEST_URL, schema, log: silence }),
    (err) => err.name === 'ImportConfigError' && /缺少业务文件/.test(err.message),
  );
  rmSync(empty, { recursive: true, force: true });
  rmSync(partial, { recursive: true, force: true });
});

// ---------------------------------------------------------------- CLI 级验收（退出码）

describe('CLI：缺配置退出码 2，成功退出码 0', async (t) => {
  const run = (argv, env = {}) => {
    try {
      const stdout = execFileSync(process.execPath, [CLI, ...argv], {
        encoding: 'utf8',
        env: { ...process.env, ...env, YX_IMPORT_SOURCE_DIR: '', YX_IMPORT_DATABASE_URL: '' },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      return { code: 0, stdout, stderr: '' };
    } catch (err) {
      return { code: err.status, stdout: err.stdout?.toString() ?? '', stderr: err.stderr?.toString() ?? '' };
    }
  };

  const missing = run([]);
  assert.equal(missing.code, 2);
  assert.match(missing.stderr, /缺少必要配置/);

  const dir = mkdtempSync(join(tmpdir(), 'yx-import-cli-'));
  writeSnapshotDir(dir);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { schemaName, db, drop } = await freshSchema('cli');
  t.after(drop);
  await seedUsers(db, TRUSTED_USERS);
  // CLI 进程需要把 search_path 传进去：用 --schema 参数
  const ok = run(['--source', dir, '--database-url', TEST_URL, '--schema', schemaName]);
  assert.equal(ok.code, 0, `stderr: ${ok.stderr}`);
  assert.match(ok.stdout, /逐文件读取/);
  assert.match(ok.stdout, /逐表写入/);
  assert.match(ok.stdout, /不在导入范围/);
  assert.match(ok.stdout, /projects\.jsonl：读取 \d+ 行/);
  assert.match(ok.stdout, /projects：预期 4，新增 4，相同跳过 0，冲突 0/);
  assert.match(ok.stdout, /telemetry\.jsonl/);
  assert.match(ok.stdout, /users \/ sessions/);
  assert.match(ok.stdout, /二进制/);
  // 错误输出不含敏感原文：手机号不应出现在任何 CLI 输出中
  assert.ok(!ok.stdout.includes('13800001002'), '输出不得包含手机号');
  assert.ok(!ok.stderr.includes('13800001002'), '错误输出不得包含手机号');

  // 可选项缺失：--allow-partial-domains 逐项报告并跳过
  const partialDir = mkdtempSync(join(tmpdir(), 'yx-import-cli-partial-'));
  writeSnapshotDir(partialDir);
  rmSync(join(partialDir, 'visual.jsonl'));
  rmSync(join(partialDir, 'context.jsonl'));
  t.after(() => rmSync(partialDir, { recursive: true, force: true }));
  const { schemaName: s2, db: db2, drop: drop2 } = await freshSchema('clipartial');
  t.after(drop2);
  await seedUsers(db2, TRUSTED_USERS);
  const partialOk = run(['--source', partialDir, '--database-url', TEST_URL, '--schema', s2, '--allow-partial-domains']);
  assert.equal(partialOk.code, 0, `stderr: ${partialOk.stderr}`);
  assert.match(partialOk.stdout, /visual\.jsonl：缺失（按可选项跳过）/);
  assert.match(partialOk.stdout, /context\.jsonl：缺失（按可选项跳过）/);
  assert.match(partialOk.stdout, /project_visual：预期 0/);
  // 不带开关时同样的目录应失败（退出码 2）
  const partialFail = run(['--source', partialDir, '--database-url', TEST_URL, '--schema', s2]);
  assert.equal(partialFail.code, 2);
  assert.match(partialFail.stderr, /缺少业务文件/);

  // 非法 schema 名 → 退出码 2
  const badSchema = run(['--source', partialDir, '--database-url', TEST_URL, '--schema', 'evil;drop', '--allow-partial-domains']);
  assert.equal(badSchema.code, 2);
});
