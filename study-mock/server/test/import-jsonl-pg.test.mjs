/**
 * JSONL → PostgreSQL 导入器的真实数据库集成测试。
 * 需要 YX_TEST_DATABASE_URL 指向一个隔离的本地实例；未配置时整体跳过
 * （CI 没有为该测试注入数据库——spawner-db 任务的数据库属于 spawner 套件；
 * 本套测试依赖本地隔离实例验证，跳过不算通过）。
 *
 * 验收标准对应：
 * - 首轮逐表行数与主键集合符合独立预期（不是日志行数）；
 * - 同一快照导入两次：第二轮新增/更新/删除全零，两轮全表全列比较一致，源文件字节不变；
 * - 金额逐项精确（1 分 / 0 分 / 未核价 / 待询价 / 大额安全整数 / 小数数量 / 引用快照 / 报价各版本）；
 * - 负向：schema 矛盾、源中途被改、金额精度溢出、形状错误、租户矛盾、迁移缺件、
 *   缺引用用户、同键异值、坏行、外键失败——全部非零退出且不留半批。
 */
import { fileURLToPath } from 'node:url';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, cpSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { importJsonlToPg } from '../scripts/import-jsonl-core.mjs';
import { runMigrations } from '../src/db/pool.ts';
import { subtotalMinor } from '../src/planning/budget.ts';
import { writeSnapshotDir, TRUSTED_USERS, encode, T0 } from './import-jsonl-fixture.mjs';

const MIGRATIONS_DIR = fileURLToPath(new URL('../migrations', import.meta.url));

const TEST_URL = process.env.YX_TEST_DATABASE_URL;
const describe = TEST_URL ? test : test.skip;
const CLI = fileURLToPath(new URL('../scripts/import-jsonl-to-pg.mjs', import.meta.url));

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
  planning_course_receipts: 'project_id, batch',
  course_drafts: 'task_id',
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
  // 测试连接池同样受「连接串覆盖 options」影响：验证实际 schema 与目标一致，
  // 不一致时整套测试的结论都不可信。
  const { rows } = await pool.query('SELECT current_schema() AS s');
  assert.equal(rows[0].s, schema, '测试连接池的实际 schema 必须与目标一致');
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
  assert.equal(report1.committed, true);

  // 报告计数：首轮新增+相同跳过覆盖全部预期、没有冲突。
  // 策划历史的当前版本由 017 触发器在插当前行时产生，单独记「触发器新增」，
  // 逐版补写时它如实是「相同跳过」；实际行数与键集核对在事务内完成。
  for (const row of report1.tables) {
    assert.equal(row.inserted + row.identical, row.expected, `${row.table} 首轮应全部入库`);
    assert.equal(row.conflicts, 0);
    assert.equal(row.matchedKeys, row.expected, `${row.table} 键集应全部落位`);
    assert.equal(row.actual, row.expected, `${row.table} 空库首轮实际行数应等于预期`);
  }
  const historyRow = byTableGet(report1, 'project_planning_history');
  assert.equal(historyRow.identical, 2, '两个存活项目的当前版本历史由触发器产生');
  assert.equal(historyRow.triggered, 2, '触发器新增单列计数');
  assert.equal(historyRow.inserted, 3);
  assert.equal(historyRow.actual, 5, '历史表实际 5 行：3 显式补写 + 2 触发器');
  assert.equal(byTableGet(report1, 'projects').inserted, 4);
  // 幂等空操作计数进报告（迟到补丁 × 1）
  assert.equal(report1.noopCounts['projects.jsonl:patch_without_project'], 1);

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
  // 物料行完整主键集合独立核对（不只计数）
  const materialIds = (await pool.query('SELECT id FROM project_materials ORDER BY id')).rows.map((r) => r.id);
  assert.deepEqual(materialIds, ['pm_imp_1', 'pm_imp_2', 'pm_imp_3']);
  const materials = (await pool.query('SELECT id, project_id FROM project_materials')).rows;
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

  // 第二轮：新增/冲突全零，全部相同跳过；历史无重复、无版本漂移；触发器新增为零
  for (const row of round2.tables) {
    assert.equal(row.inserted, 0, `${row.table} 第二轮不应有新增`);
    assert.equal(row.conflicts, 0, `${row.table} 第二轮不应有冲突`);
    assert.equal(row.triggered, 0, `${row.table} 第二轮不应有触发器新增`);
    assert.equal(row.identical, row.expected, `${row.table} 第二轮应全部相同跳过`);
    assert.equal(row.actual, row.expected, `${row.table} 第二轮实际行数不变`);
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

describe('负向：缺引用用户 → 非零退出且不留半批，用户 id 不外泄', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'yx-import-nouser-'));
  writeSnapshotDir(dir);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { schemaName, db, drop } = await freshSchema('nouser');
  t.after(drop);
  // 不 seed 用户
  await assert.rejects(
    importJsonlToPg({ sourceDir: dir, databaseUrl: TEST_URL, schema: schemaName, log: silence }),
    (err) => {
      assert.equal(err.category, 'missing_referenced_users');
      // 脱敏：用户 id（可能携带手机号形态）一律不回显，只有计数
      assert.ok(!err.message.includes('u_imp_owner'), '错误不得回显用户 id');
      assert.ok(/3 个/.test(err.message), '错误应报告缺失计数');
      return true;
    },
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
    (err) => err.category === 'conflict' && err.rolledBack === true,
  );
  // 原数据原样保留（全表全列一致）
  const afterSnap = await snapshotTables(db);
  for (const table of Object.keys(before)) {
    assert.deepEqual(afterSnap[table], before[table], `${table} 冲突回滚后必须与导入前一致`);
  }
});

describe('负向：源在写入中途被改 → 提交前复核拦截，全部回滚，已有行与新行都不留', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'yx-import-srcmod-'));
  writeSnapshotDir(dir);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { schemaName, db, drop } = await freshSchema('srcmod');
  t.after(drop);
  await seedUsers(db, TRUSTED_USERS);
  // 首轮正常导入：目标库已有完整一批
  await importJsonlToPg({ sourceDir: dir, databaseUrl: TEST_URL, schema: schemaName, log: silence });
  const before = await snapshotTables(db);

  // 第二轮导入进行到提交前时，从测试端向源文件追加一个删除事件（模拟快照被并发改写）。
  // 复核必须在 COMMIT 之前拦截：错误如实、回滚真实发生、已提交的行与本轮尝试都不留痕迹。
  await assert.rejects(
    importJsonlToPg({
      sourceDir: dir, databaseUrl: TEST_URL, schema: schemaName, log: silence,
      beforeCommitCheck: () => {
        writeFileSync(join(dir, 'projects.jsonl'), readFileSync(join(dir, 'projects.jsonl'), 'utf8') + '{"kind":"delete","projectId":"p_imp_main","at":1}\n');
      },
    }),
    (err) => {
      assert.equal(err.category, 'source_modified');
      assert.equal(err.rolledBack, true, '回滚必须真实确认');
      assert.equal(err.inTransaction, true);
      return true;
    },
  );
  // 首轮已提交的行原样保留，本轮任何写入都不在
  const afterSnap = await snapshotTables(db);
  for (const table of Object.keys(before)) {
    assert.deepEqual(afterSnap[table], before[table], `${table} 源复核回滚后必须与导入前一致`);
  }
  // 新增源行（目录清单变化的另一形态）：文件数变化也必须拦截
  await assert.rejects(
    importJsonlToPg({
      sourceDir: dir, databaseUrl: TEST_URL, schema: schemaName, log: silence,
      beforeCommitCheck: () => {
        writeFileSync(join(dir, 'unexpected-extra.jsonl'), '{}\n');
      },
    }),
    (err) => err.category === 'source_modified',
  );
  rmSync(join(dir, 'unexpected-extra.jsonl'), { force: true });
});

describe('负向：跨实体显式租户矛盾 → 整批拒绝，不碰数据库', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'yx-import-tenants-'));
  writeSnapshotDir(dir);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { schemaName, db, drop } = await freshSchema('tenants');
  t.after(drop);
  await seedUsers(db, TRUSTED_USERS);
  // 同项目：项目显式 t_alpha、策划改写成显式 t_other——矛盾归属不可信
  const content = readFileSync(join(dir, 'planning.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  for (const l of content) {
    if (l.kind === 'put' && l.projectId === 'p_imp_main') l.doc.tenantId = 't_other';
  }
  writeFileSync(join(dir, 'planning.jsonl'), content.map((l) => JSON.stringify(l)).join('\n') + '\n');
  await assert.rejects(
    importJsonlToPg({ sourceDir: dir, databaseUrl: TEST_URL, schema: schemaName, log: silence }),
    (err) => {
      assert.equal(err.category, 'tenant_mismatch');
      // 脱敏：tenant id 值不外泄
      assert.ok(!err.message.includes('t_alpha') && !err.message.includes('t_other'), '错误不得回显租户 id');
      assert.ok(!err.inTransaction, '矛盾检查在写入之前');
      return true;
    },
  );
  // 未碰数据库：所有业务表为空（连迁移后的种子都没有）
  for (const table of ['projects', 'project_planning', 'project_visual']) {
    assert.equal((await db.query(`SELECT COUNT(*) AS n FROM ${table}`)).rows[0].n, '0');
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

describe('负向：悬空外键（孤儿物料文件夹）→ PG 外键失败回滚，错误报告真实表名', async (t) => {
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
    (err) => {
      assert.equal(err.category, 'foreign_key_violation');
      assert.equal(err.table, 'asset_folders', '子表失败必须报真实表名');
      return true;
    },
  );
  // 回滚：文件夹与素材一行不留
  assert.equal((await db.query('SELECT COUNT(*) AS n FROM asset_folders')).rows[0].n, '0');
  assert.equal((await db.query('SELECT COUNT(*) AS n FROM assets')).rows[0].n, '0');
});

describe('负向：中途写入失败（唯一约束撞车）→ 真实 unique_violation 报真实表名，整批回滚', async (t) => {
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
    (err) => {
      assert.equal(err.category, 'unique_violation');
      assert.equal(err.table, 'workspace_invites', '子表失败必须报真实表名而非域名');
      return true;
    },
  );
  // 中途失败回滚：projects/templates/assets 已写过也一行不留
  for (const table of ['projects', 'templates', 'assets', 'workspaces', 'workspace_invites']) {
    assert.equal((await db.query(`SELECT COUNT(*) AS n FROM ${table}`)).rows[0].n, '0', `${table} 回滚后应为空`);
  }
});

describe('负向：金额精度——浮点/精度溢出/小数点尾巴全部整批拒绝，原始文本判定', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'yx-import-float-'));
  writeSnapshotDir(dir);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { schemaName, db, drop } = await freshSchema('floatmoney');
  t.after(drop);
  await seedUsers(db, TRUSTED_USERS);
  const original = readFileSync(join(dir, 'planning.jsonl'), 'utf8');

  // 33.5 浮点单价
  const lines = original.split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const first = lines.find((l) => l.kind === 'put' && l.projectId === 'p_imp_main');
  first.doc.budgetItems[0].unitPriceMinor = 33.5;
  writeFileSync(join(dir, 'planning.jsonl'), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  await assert.rejects(
    importJsonlToPg({ sourceDir: dir, databaseUrl: TEST_URL, schema: schemaName, log: silence }),
    (err) => {
      assert.equal(err.category, 'unsafe_number');
      assert.ok(!err.inTransaction, '金额校验在有损转换之前、写库之前');
      return true;
    },
  );
  assert.equal((await db.query('SELECT COUNT(*) AS n FROM project_planning')).rows[0].n, '0');

  // 9007199254740993：直接写原始数字文本（JS 数值会先丢精度，必须手写原文）
  writeFileSync(join(dir, 'planning.jsonl'), original.replace('"unitPriceMinor":33', '"unitPriceMinor":9007199254740993'));
  await assert.rejects(
    importJsonlToPg({ sourceDir: dir, databaseUrl: TEST_URL, schema: schemaName, log: silence }),
    (err) => err.category === 'unsafe_number',
  );

  // 33.0000000000000001：JSON.parse 先舍成 33，原文校验必须拦下
  writeFileSync(join(dir, 'planning.jsonl'), original.replace('"unitPriceMinor":33', '"unitPriceMinor":33.0000000000000001'));
  await assert.rejects(
    importJsonlToPg({ sourceDir: dir, databaseUrl: TEST_URL, schema: schemaName, log: silence }),
    (err) => err.category === 'unsafe_number',
  );

  // 嵌套人均预算 requirements.budgetPerHead.value 浮点（真实路径）
  writeFileSync(join(dir, 'planning.jsonl'), original.replace('"budgetPerHead":{"value":35000', '"budgetPerHead":{"value":350.5'));
  await assert.rejects(
    importJsonlToPg({ sourceDir: dir, databaseUrl: TEST_URL, schema: schemaName, log: silence }),
    (err) => err.category === 'unsafe_number',
  );
  assert.equal((await db.query('SELECT COUNT(*) AS n FROM project_planning')).rows[0].n, '0');
});

describe('负向：形状错误——字符串 revision / 对象 materials / 空模板 record 全部拒绝', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'yx-import-shapes-'));
  writeSnapshotDir(dir);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { schemaName, db, drop } = await freshSchema('shapes');
  t.after(drop);
  await seedUsers(db, TRUSTED_USERS);
  const originalPlanning = readFileSync(join(dir, 'planning.jsonl'), 'utf8');
  const originalProjects = readFileSync(join(dir, 'projects.jsonl'), 'utf8');
  const originalTemplates = readFileSync(join(dir, 'templates.jsonl'), 'utf8');

  // 字符串 revision="1"：不能静默不进版本表（先写字符串版再写合法第 2 版也必须失败）
  writeFileSync(join(dir, 'planning.jsonl'), originalPlanning.replace('"revision":1,"updatedAt"', '"revision":"1","updatedAt"'));
  await assert.rejects(
    importJsonlToPg({ sourceDir: dir, databaseUrl: TEST_URL, schema: schemaName, log: silence }),
    (err) => err.category === 'invalid_record' && err.file === 'planning.jsonl',
  );
  writeFileSync(join(dir, 'planning.jsonl'), originalPlanning);

  // create.materials 写成对象（不能静默当空数组）
  const projLines = originalProjects.split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const createMain = projLines.find((l) => l.kind === 'create' && l.projectId === 'p_imp_main');
  createMain.materials = { id: 'pm_imp_1' };
  writeFileSync(join(dir, 'projects.jsonl'), projLines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  await assert.rejects(
    importJsonlToPg({ sourceDir: dir, databaseUrl: TEST_URL, schema: schemaName, log: silence }),
    (err) => err.category === 'invalid_record' && err.file === 'projects.jsonl',
  );
  writeFileSync(join(dir, 'projects.jsonl'), originalProjects);

  // 模板 put 外层有 id 但 record={}
  writeFileSync(join(dir, 'templates.jsonl'), originalTemplates + '{"kind":"put","id":"tpl_empty","at":1,"record":{}}\n');
  await assert.rejects(
    importJsonlToPg({ sourceDir: dir, databaseUrl: TEST_URL, schema: schemaName, log: silence }),
    (err) => err.category === 'invalid_record' && err.file === 'templates.jsonl',
  );
  writeFileSync(join(dir, 'templates.jsonl'), originalTemplates);

  // 三次拒绝都不留任何行
  for (const table of ['projects', 'templates', 'project_planning']) {
    assert.equal((await db.query(`SELECT COUNT(*) AS n FROM ${table}`)).rows[0].n, '0');
  }
});

describe('负向（边缘修复）：visual 垃圾形状 / 字符串金额 / 缺 status 需求浮点 / rev 字符串 / 历史租户矛盾', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'yx-import-edge-'));
  writeSnapshotDir(dir);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { schemaName, db, drop } = await freshSchema('edge');
  t.after(drop);
  await seedUsers(db, TRUSTED_USERS);
  const originals = Object.fromEntries(
    ['visual.jsonl', 'planning.jsonl', 'context.jsonl'].map((f) => [f, readFileSync(join(dir, f), 'utf8')]),
  );
  const restore = () => {
    for (const [f, content] of Object.entries(originals)) writeFileSync(join(dir, f), content);
  };
  const expectReject = async (category, file) => {
    await assert.rejects(
      importJsonlToPg({ sourceDir: dir, databaseUrl: TEST_URL, schema: schemaName, log: silence }),
      (err) => err.category === category && (!file || err.file === file),
    );
    restore();
  };

  // N1：visual spec 垃圾字符串——有效 spec 不能被静默清空
  const visLines = originals['visual.jsonl'].split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const specV2 = visLines.find((l) => l.kind === 'spec' && l.projectId === 'p_imp_main' && l.spec && l.spec.revision === 2);
  specV2.spec = 'not-an-object';
  writeFileSync(join(dir, 'visual.jsonl'), visLines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  await expectReject('invalid_record', 'visual.jsonl');
  // 确认 valid spec 没有被导入（防止变成静默 null）
  assert.equal((await db.query('SELECT COUNT(*) AS n FROM project_visual')).rows[0].n, '0');

  // N2a：字符串金额 "33.5"——不能落库成 JSONB string
  writeFileSync(join(dir, 'planning.jsonl'), originals['planning.jsonl'].replace('"unitPriceMinor":33', '"unitPriceMinor":"33.5"'));
  await expectReject('unsafe_number', 'planning.jsonl');

  // N2b：缺 status 的需求浮点——伴随形状缺失不能绕过校验
  writeFileSync(join(dir, 'planning.jsonl'), originals['planning.jsonl'].replace(
    '"budgetPerHead":{"value":35000,"source":"user","sourceRef":null,"status":"pending","updatedAt"',
    '"budgetPerHead":{"value":350.5,"source":"user","sourceRef":null,"updatedAt"',
  ));
  await expectReject('unsafe_number', 'planning.jsonl');

  // N3：context rev 字符串 "7"——不能静默变 1
  writeFileSync(join(dir, 'context.jsonl'), originals['context.jsonl'].replace(
    '"kind":"profile","id":"profile_1","rev":1',
    '"kind":"profile","id":"profile_1","rev":"7"',
  ));
  await expectReject('invalid_record', 'context.jsonl');

  // 历史版本显式租户与当前/项目矛盾——归属在生命周期内不可解释地变化，拒绝
  const planLines = originals['planning.jsonl'].split('\n').filter(Boolean).map((l) => JSON.parse(l));
  for (const l of planLines) {
    if (l.kind === 'put' && l.projectId === 'p_imp_main' && l.doc.revision < 3) l.doc.tenantId = 't_beta';
  }
  writeFileSync(join(dir, 'planning.jsonl'), planLines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  await expectReject('tenant_mismatch');

  // 全部拒绝之后业务表全空（预算/上下文/视觉都不在）
  for (const table of ['project_planning', 'context_entities', 'project_visual']) {
    assert.equal((await db.query(`SELECT COUNT(*) AS n FROM ${table}`)).rows[0].n, '0');
  }
});

describe('负向：迁移文件缺件 → 非零退出，不碰数据库', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'yx-import-migm-'));
  writeSnapshotDir(dir);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  // 复制迁移目录后去掉 003_wechat.sql——缺一即拒（编号连续推断发现不了这个空档）
  const migDir = mkdtempSync(join(tmpdir(), 'yx-import-migrations-'));
  t.after(() => rmSync(migDir, { recursive: true, force: true }));
  for (const file of readdirSync(MIGRATIONS_DIR)) {
    if (file === '003_wechat.sql') continue;
    cpSync(join(MIGRATIONS_DIR, file), join(migDir, file));
  }
  const { schemaName, db, drop } = await freshSchema('migmissing');
  t.after(drop);
  await seedUsers(db, TRUSTED_USERS);
  await assert.rejects(
    importJsonlToPg({ sourceDir: dir, databaseUrl: TEST_URL, schema: schemaName, migrationsDir: migDir, log: silence }),
    (err) => err.name === 'ImportConfigError' && /迁移目录不完整/.test(err.message),
  );
  assert.equal((await db.query('SELECT COUNT(*) AS n FROM projects')).rows[0].n, '0');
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

describe('CLI：退出码、schema 矛盾拒绝、开关严格解析、输出脱敏', async (t) => {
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
  assert.match(ok.stdout, /projects：预期 4，新增 4，相同跳过 0，冲突 0，目标实际行数 4/);
  assert.match(ok.stdout, /project_planning_history：预期 5，新增 3，相同跳过 2，冲突 0，其中触发器新增 2，目标实际行数 5/);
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
  // --allow-partial-domains=false：开关不接受取值——Boolean('false') 的陷阱必须显性拒绝
  const boolValue = run(['--source', partialDir, '--database-url', TEST_URL, '--schema', s2, '--allow-partial-domains=false']);
  assert.equal(boolValue.code, 2);
  assert.match(boolValue.stderr, /不接受取值/);

  // 非法 schema 名 → 退出码 2
  const badSchema = run(['--source', partialDir, '--database-url', TEST_URL, '--schema', 'evil;drop', '--allow-partial-domains']);
  assert.equal(badSchema.code, 2);

  // 孤立 --schema（无值，在命令末尾）→ 退出码 2，绝不静默当未提供
  const bareSchema = run(['--source', dir, '--database-url', TEST_URL, '--schema']);
  assert.equal(bareSchema.code, 2);
  assert.match(bareSchema.stderr, /缺少值/);
  // --schema 后面跟另一个开关：同样是无值
  const flagEaten = run(['--source', dir, '--database-url', TEST_URL, '--schema', '--json']);
  assert.equal(flagEaten.code, 2);
  assert.match(flagEaten.stderr, /缺少值/);
  // --schema= 空值
  const emptySchema = run(['--source', dir, '--database-url', TEST_URL, '--schema=']);
  assert.equal(emptySchema.code, 2);

  // schema 矛盾：URL 带 options=-c search_path=otherdest，--schema 另指 requested。
  // pg 会让连接串覆盖 options——必须拒绝，错误目标零 DDL 零写入。
  const suffix = schema.slice(-8);
  const requested = `req_${suffix}`;
  const otherdest = `oth_${suffix}`;
  await admin.query(`CREATE SCHEMA ${requested}`);
  await admin.query(`CREATE SCHEMA ${otherdest}`);
  t.after(async () => {
    await admin.query(`DROP SCHEMA IF EXISTS ${requested} CASCADE`);
    await admin.query(`DROP SCHEMA IF EXISTS ${otherdest} CASCADE`);
  });
  const sep = TEST_URL.includes('?') ? '&' : '?';
  const urlWithOptions = `${TEST_URL}${sep}options=-c%20search_path%3D${otherdest}`;
  const conflicted = run(['--source', dir, '--database-url', urlWithOptions, '--schema', requested]);
  assert.equal(conflicted.code, 2);
  assert.match(conflicted.stderr, /矛盾/);
  for (const s of [requested, otherdest]) {
    const { rows } = await admin.query('SELECT COUNT(*)::int AS n FROM information_schema.tables WHERE table_schema = $1', [s]);
    assert.equal(rows[0].n, 0, `schema ${s} 必须零 DDL 零写入`);
  }
  // 同理：URL 里的 options 不被显式 schema 静默覆盖——这次验证方向反过来也成立：
  // 显式 schema 单独使用时正常落位（本测试开头的 ok 已覆盖），矛盾输入一律拒绝。

  // 缺用户 CLI 负例：合成手机号形态的 ownerUserId 不得出现在错误输出
  const noUserDir = mkdtempSync(join(tmpdir(), 'yx-import-cli-nouser-'));
  writeSnapshotDir(noUserDir);
  t.after(() => rmSync(noUserDir, { recursive: true, force: true }));
  const wsLines = readFileSync(join(noUserDir, 'workspaces.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  for (const l of wsLines) {
    if (l.kind === 'workspace' && l.workspace.id === 'ws_imp_team') l.workspace.ownerUserId = '13800001999';
  }
  writeFileSync(join(noUserDir, 'workspaces.jsonl'), wsLines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  const { schemaName: s3, db: db3, drop: drop3 } = await freshSchema('clinouser');
  t.after(drop3);
  // 只 seed member/third，不 seed owner（owner 已换成手机号形态）
  await runMigrations(db3, MIGRATIONS_DIR);
  for (const u of TRUSTED_USERS) {
    await db3.query('INSERT INTO users (id, phone, name) VALUES ($1, $2, $3) ON CONFLICT (id) DO NOTHING', [u.id, u.phone, u.name]);
  }
  const noUser = run(['--source', noUserDir, '--database-url', TEST_URL, '--schema', s3]);
  assert.equal(noUser.code, 1);
  assert.match(noUser.stderr, /missing_referenced_users/);
  assert.ok(!noUser.stderr.includes('13800001999'), '错误输出不得回显手机号形态的用户 id');
  assert.ok(!noUser.stderr.includes('u_imp_owner'), '错误输出不得回显用户 id');
});

describe('课程副本导入两次后保留原回执、部分采纳与私有草稿，拒绝无法关联的草稿', async t => {
  const { PostgresPlanningStore } = await import('../src/planning/store.ts')
  const { createHash } = await import('node:crypto')
  const dir = mkdtempSync(join(tmpdir(), 'yx-import-course-'))
  const { schemaName: schema, db: pool, drop } = await freshSchema('course')
  t.after(drop)
  t.after(() => rmSync(dir, {recursive:true,force:true}))
  writeSnapshotDir(dir)
  const projectId = 'p_imp_main'
  const file = join(dir, 'planning.jsonl')
  const lines = readFileSync(file,'utf8').trim().split('\n').map(s=>JSON.parse(s))
  for (const row of lines.slice(0,3)) row.doc.revision += 6
  const key = { projectId, owner:'tenant:t_alpha',scope:'workspace:ws_imp_team' }
  const receipt = { owner:key.owner,scope:key.scope,actor:'agent',batch:'course-test-01',digest:'a'.repeat(64),
    expectedRevision:7,savedRevision:8,savedAt:lines[1].doc.updatedAt }
  lines[1].receipt = receipt
  lines[2].accepted = {version:'old',next:'current',ids:['one']}
  // A workspace-only project lets a second editor reach the draft ACL itself.
  const teamId = 'p_imp_editor'
  const projectsFile = join(dir, 'projects.jsonl')
  const projects = readFileSync(projectsFile, 'utf8').trim().split('\n').map(s => JSON.parse(s))
  const main = projects.find(event => event.kind === 'create' && event.projectId === projectId)
  projects.push({ ...main, projectId: teamId, materials: [],
    record: { ...main.record, projectId: teamId, tenantId: null } })
  writeFileSync(projectsFile, encode(projects))
  lines.push({ kind: 'put', projectId: teamId, doc: { ...lines[0].doc, projectId: teamId, tenantId: null } })
  writeFileSync(file,encode(lines))
  const side = file+'.'+createHash('sha256').update(projectId).digest('hex')+'.drafts'
  const now = Date.now()
  const draft = { taskId:'course-1',version:'manual',baseRevision:7,day:1,itemId:null,values:{title:'观鸟'},original:{},editedAt:now,expiresAt:now+604800000 }
  const proposal = { taskId:'course-2',version:'old',baseRevision:7,digest:'b'.repeat(64),reason:'观察',
    changes:['one','two'].map(id=>({id,itemId:'it_1',field:'objective',original:'旧',proposed:id,title:'课程',label:'目标'})),
    editedAt:now,expiresAt:draft.expiresAt }
  const sideRows = [draft,proposal,{taskId:'course-3',closed:true},{...proposal,taskId:'expired',version:'expired',editedAt:1,expiresAt:604800001}]
  writeFileSync(side,JSON.stringify(sideRows.map(draft=>({...key,draft}))))
  const teamSide = file+'.'+createHash('sha256').update(teamId).digest('hex')+'.drafts'
  writeFileSync(teamSide, JSON.stringify([draft, proposal].map(draft =>
    ({ projectId: teamId, scope: key.scope, owner: 'user:u_imp_owner', draft: { ...draft, taskId: 'team-' + draft.taskId } }))))
  const run = () => importJsonlToPg({sourceDir:dir,databaseUrl:TEST_URL,schema,log:silence})
  await seedUsers(pool, TRUSTED_USERS)
  await run()
  await run()
  const store = new PostgresPlanningStore(pool)
  assert.deepEqual(await store.courseReceipt(projectId,receipt.batch),receipt)
  const { replayCourse } = await import('../src/planning/course-receipt.ts')
  const latest = await store.get(projectId)
  const evidence = replayCourse(await store.courseReceipt(projectId,receipt.batch),receipt,projectId,latest.revision)
  assert.deepEqual(evidence,{projectId,revision:9,savedRevision:8,changed:false,replayed:true})
  assert.deepEqual(await store.get(projectId),latest)
  assert.deepEqual(await store.drafts.get(key,draft.taskId),draft)
  assert.deepEqual(await store.drafts.get(key,proposal.taskId),{...proposal,version:'current',changes:proposal.changes.slice(1)})
  assert.deepEqual(await store.drafts.get(key,'expired'),{taskId:'expired',closed:true})
  assert.deepEqual(await store.drafts.list({...key,owner:'tenant:t_beta'}),[])
  // Reopen the imported project through the actual HTTP authorization layer.
  const secret = () => createHash('sha256').update(randomUUID()).digest('hex')
  const options = { NODE_ENV: 'test', YX_DATA_DIR: dir, TENANT_AUTH_MODE: 'optional',
    TENANT_TOKEN_SECRET: secret(), YX_BROWSER_PROOF_KEY: secret(), YX_LOCAL_TRUST_BROWSER: '0',
    AUTH_REQUIRED: 'true', DATABASE_URL: '' }
  for (const [key, value] of Object.entries(options)) {
    const original = process.env[key]
    t.after(() => {
      if (original === undefined) delete process.env[key]
      else process.env[key] = original
    })
    process.env[key] = value
  }
  const { signTenantToken } = await import('../../../services/spawner/src/tenant-token.ts')
  const { signBrowser } = await import('../../../services/spawner/src/proxy/browser-proof.ts')
  const { buildApp } = await import('../src/app.ts')
  const { PostgresProjectStore } = await import('../src/projects/store.ts')
  const { MemoryAuthStore } = await import('../src/auth/store.ts')
  const { LocalStorageDriver } = await import('../src/storage/index.ts')
  const { LogSmsSender } = await import('../src/auth/sms.ts')
  const { PostgresWorkspaceStore } = await import('../src/workspaces/store.ts')
  const authStore = new MemoryAuthStore()
  const owner = TRUSTED_USERS.find(u => u.id === 'u_imp_owner')
  const ownerToken = secret()
  await authStore.createUser(owner)
  await authStore.createSession({ token: ownerToken, userId: owner.id, expiresAt: now + 60000 })
  const member = TRUSTED_USERS.find(u => u.id === 'u_imp_member')
  const memberToken = secret()
  await authStore.createUser(member)
  await authStore.createSession({ token: memberToken, userId: member.id, expiresAt: now + 60000 })
  const app = buildApp({ workspaceStore: new PostgresWorkspaceStore(pool),
    projectStore: new PostgresProjectStore(pool), planningStore: new PostgresPlanningStore(pool),
    storage: new LocalStorageDriver(), authStore, smsSender: new LogSmsSender(), learningWorker: false,
    drivers: { storage: 'local', authStore: 'memory' } })
  const request = async (tenantId, suffix = '', id = projectId, session = memberToken) => {
    const url = '/api/projects/' + id + '/planning/course-drafts' + suffix
    const instanceId = 'inst_fixture'
    const token = tenantId ? signTenantToken({ tenantId, instanceId, config: {
      tenantTokenSecret: process.env.TENANT_TOKEN_SECRET, tenantTokenTtlSeconds: 600,
      tenantTokenIssuer: 'yanxue-spawner', tenantTokenAudience: 'yanxue-study-backend' } }).token : session
    const headers = { authorization: 'Bearer ' + token }
    if (tenantId) headers['x-yx-browser-proof'] = signBrowser(process.env.YX_BROWSER_PROOF_KEY,
      tenantId, instanceId, 'GET', url, '', Buffer.alloc(0))
    return app.inject({ method: 'GET', url, headers })
  }
  try {
    for (const [suffix, field] of [['', 'drafts'], ['/suggestions', 'suggestions']]) {
      const created = await request(null, suffix, teamId, ownerToken)
      assert.equal(created.statusCode, 200, created.body)
      assert.equal(created.json()[field].length, 1)
      const editor = await request(null, suffix, teamId)
      assert.equal(editor.statusCode, 200, editor.body)
      assert.deepEqual(editor.json()[field], [])
      assert.doesNotMatch(editor.body, /观鸟|观察|course-1|course-2/)
    }
    assert.equal((await request(null, '/shared/team-course-1', teamId)).statusCode, 404)
    const own = await request('t_alpha')
    assert.equal(own.statusCode, 200, own.body)
    assert.deepEqual(own.json().drafts, [draft])
    const suggestions = await request('t_alpha', '/suggestions')
    assert.equal(suggestions.statusCode, 200, suggestions.body)
    const pending = suggestions.json().suggestions
    assert.equal(pending.length, 1)
    // This historical fixture has no itinerary. Retain the evidence and never offer to apply it.
    assert.deepEqual(pending[0].changes.map(c => [c.id, c.unavailable, c.conflict]), [['two', true, true]])
    for (const actor of [null, 't_beta']) {
      for (const suffix of ['', '/suggestions', '/shared/course-1']) {
        const denied = await request(actor, suffix)
        assert.equal(denied.statusCode, 404, denied.body)
        assert.doesNotMatch(denied.body, /观鸟|观察|course-1|course-2/)
      }
    }
  } finally {
    await app.close()
  }
  writeFileSync(side,JSON.stringify([{...key,projectId:'orphan',draft}]))
  await assert.rejects(run(), /草稿/)
})
