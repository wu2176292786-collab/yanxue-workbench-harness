/**
 * JSONL → PostgreSQL 离线导入器的编排层：读源、预检、写库、出报告。
 * CLI（import-jsonl-to-pg.mjs）和测试共用这一层；它本身不碰 process.argv/env。
 *
 * 批次一范围（权威依据：批次一后端评审与复审意见）：
 * - 只做首轮导入与同一快照重跑；不做跨快照同步、不做增量、不做生产切换；
 * - 源目录只读：清单与逐字节哈希在业务事务提交前复核——源中途被改必须走回滚路径，
 *   绝不能出现「已提交却报告已回滚」；
 * - 目标库写入在一个事务里，任何失败整体回滚，不留半批；
 * - 迁移先行（各自提交）；回滚承诺只覆盖业务写入；
 * - 显式目标 schema 与连接串参数矛盾时拒绝启动，连接后验证 current_schema() 与目标一致；
 * - 埋点、认证数据、文件二进制不在导入范围；
 * - 错误输出只有文件/行号/真实表名/错误类别/计数：连接串、手机号、用户 id、
 *   邀请凭证、键名、业务原文一律不外泄。
 */
import { fileURLToPath } from 'node:url';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { createPool, runMigrations } from '../src/db/pool.ts';
import {
  DOMAIN_FILES,
  OUT_OF_SCOPE,
  REPLAYERS,
  MONEY_SCAN_FILES,
  ImportDataError, replayCourseData,
  readJsonlLines,
} from './import-jsonl-replay.mjs';
import {
  TARGET_TABLES,
  newTableStats,
  sanitizePgError,
  verifyKeysInTransaction,
  writeProjects,
  writeTemplates,
  writeAssets,
  writeWorkspaces,
  writePlanning,
  writeContext,
  writeVisual,
} from './import-jsonl-pgwrite.mjs';

export { DOMAIN_FILES, OUT_OF_SCOPE, TARGET_TABLES, ImportDataError };

export class ImportConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ImportConfigError';
  }
}

/**
 * 迁移文件的独立必需清单（评审要求：不依赖编号连续推断——仓库本来有编号空档）。
 * 新迁移入库时同步维护此清单；缺失任何一个文件都拒绝启动。
 */
export const REQUIRED_MIGRATIONS = [
  '001_initial.sql',
  '003_wechat.sql',
  '004_projects.sql',
  '008_templates.sql',
  '009_assets.sql',
  '010_workspaces.sql',
  '011_tenants.sql',
  '012_template_reference_images.sql',
  '013_material_assets.sql',
  '014_project_planning.sql',
  '015_context_hub.sql',
  '016_project_visual.sql',
  '017_planning_history.sql',
  '018_course_receipts.sql',
  '019_course_drafts.sql',
];

function sha256File(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

/** 源目录清单快照：域名文件名 → sha256。复核时文件数、文件名、哈希都必须一致。 */
function snapshotSource(sourceDir) {
  const entries = {};
  for (const file of readdirSync(sourceDir).sort()) {
    const path = join(sourceDir, file);
    try {
      entries[file] = sha256File(path);
    } catch {
      entries[file] = '<unreadable>';
    }
  }
  return entries;
}

function sameSourceSnapshot(before, after) {
  const a = Object.keys(before);
  const b = Object.keys(after);
  if (a.length !== b.length) return false;
  for (const key of a) {
    if (!(key in after) || before[key] !== after[key]) return false;
  }
  return true;
}

/**
 * 解析目标连接。评审发现 1：pg 的连接串参数会覆盖 options——
 * URL 里带 options（-c search_path=…）时显式 --schema 静默失效，数据写进错误 schema。
 * 规则：
 * - 显式 schema 与 URL 里任何形式的 options 参数同时出现 → 拒绝（矛盾输入，不猜）；
 * - 连接后立即验证 current_schema() 与显式目标完全一致（在迁移之前）。
 */
function resolveConnection(databaseUrl, schema) {
  let url;
  try {
    url = new URL(databaseUrl);
  } catch {
    // 非 URL 形式（key=value 串）无法静态检查：显式 schema 在场时拒绝猜测。
    if (schema) throw new ImportConfigError('连接串不是 URL 形式，无法确认与 --schema 不矛盾——请用 postgres:// 形式或去掉 URL 内的 options 参数');
    return { connectionString: databaseUrl, options: null };
  }
  const hasOptions = url.searchParams.has('options');
  if (schema && hasOptions) {
    throw new ImportConfigError('连接串已带 options 参数，与显式 --schema 矛盾（pg 会让连接串覆盖 options）——二选一，不要混用');
  }
  return { connectionString: databaseUrl, options: schema ? `-c search_path=${schema}` : null };
}

/**
 * @param {object} opts
 * @param {string} opts.sourceDir 只读 JSONL 快照目录
 * @param {string} opts.databaseUrl 目标 PostgreSQL 连接串
 * @param {string} [opts.schema] 目标 schema（不设则跟随连接串默认 search_path）
 * @param {string} [opts.migrationsDir] 迁移目录（默认服务器自带 migrations/）
 * @param {boolean} [opts.allowPartialDomains] 允许跳过缺失的可选域文件（逐文件报告）。默认 false：缺任何业务文件都失败。
 * @param {(line: string) => void} [opts.log] 报告输出，默认 console.log
 * @param {() => void} [opts.beforeCommitCheck] 测试接缝：提交前（源复核之前）调用，用于制造中途改源的反例
 */
export async function importJsonlToPg(opts) {
  const log = opts.log ?? ((line) => console.log(line));
  const report = {
    files: [],
    tables: null,
    anomalies: {},
    noopCounts: {},
    outOfScope: OUT_OF_SCOPE,
    usersChecked: null,
    ok: false,
    committed: false,
    rolledBack: false,
  };
  const anomalyCount = (what) => {
    report.anomalies[what] = (report.anomalies[what] ?? 0) + 1;
  };

  // ---- 0. 配置校验（缺必要配置 → 非零退出，不碰数据库）
  const { sourceDir, databaseUrl } = opts;
  if (!sourceDir) throw new ImportConfigError('缺少源目录（--source 或 YX_IMPORT_SOURCE_DIR）');
  if (!databaseUrl) throw new ImportConfigError('缺少目标连接（--database-url 或 YX_IMPORT_DATABASE_URL）');
  if (!existsSync(sourceDir)) throw new ImportConfigError(`源目录不存在：${sourceDir}`);
  const migrationsDir = opts.migrationsDir ?? fileURLToPath(new URL('../migrations', import.meta.url));
  if (!existsSync(migrationsDir)) throw new ImportConfigError(`迁移目录不存在：${migrationsDir}`);
  if (opts.schema !== undefined && !/^[a-z_][a-z0-9_]{0,62}$/.test(opts.schema)) {
    throw new ImportConfigError('schema 名必须是合法的小写标识符');
  }

  // 迁移文件完整性：对照独立必需清单，缺一即拒（不碰数据库）。
  const missingMigrations = REQUIRED_MIGRATIONS.filter((file) => !existsSync(join(migrationsDir, file)));
  if (missingMigrations.length) {
    throw new ImportConfigError(`迁移目录不完整：缺少 ${missingMigrations.length} 份必需迁移文件（迁移不全等于结构不可信，拒绝启动）`);
  }

  // 连接解析：显式 schema 与连接串参数矛盾在迁移前拒绝。
  const conn = resolveConnection(databaseUrl, opts.schema);

  // ---- 1. 读源（纯文件操作；坏行/坏操作在这里就失败，数据库还没被碰过）
  const sourceSnapshotBefore = snapshotSource(sourceDir);
  const presentFiles = [];
  const missingFiles = [];
  const parseFailures = [];
  const domainData = {};

  for (const file of DOMAIN_FILES) {
    const path = join(sourceDir, file);
    if (!existsSync(path)) {
      missingFiles.push(file);
      report.files.push({ file, missing: true });
      continue;
    }
    presentFiles.push(file);
    const parsed = readJsonlLines(path, file, { moneyScan: MONEY_SCAN_FILES.has(file) });
    report.files.push({
      file,
      missing: false,
      lines: parsed.lines.length,
      blankLines: parsed.blankLines,
      parseErrors: parsed.parseErrors.length,
    });
    for (const err of parsed.parseErrors) parseFailures.push({ file, line: err.line });
    // 严格回放：无法解析的操作/坏记录/形状错误在此抛 ImportDataError。
    // 金额/数量的原始文本校验已在逐行解析时完成（有损转换之前）。
    const replayed = REPLAYERS[file](parsed);
    domainData[file] = replayed;
    if (replayed.noopCounts) {
      for (const [what, count] of replayed.noopCounts) {
        report.noopCounts[`${file}:${what}`] = (report.noopCounts[`${file}:${what}`] ?? 0) + count;
      }
    }
  }

  if (!presentFiles.length) {
    throw new ImportConfigError('源目录里没有任何业务 JSONL 文件');
  }
  if (missingFiles.length && !opts.allowPartialDomains) {
    throw new ImportConfigError(`源目录缺少业务文件：${missingFiles.join('、')}（可选域缺失可用 --allow-partial-domains 逐项跳过）`);
  }
  if (parseFailures.length) {
    const first = parseFailures[0];
    throw new ImportDataError('bad_line', `${first.file} 第 ${first.line} 行不是合法 JSON（共 ${parseFailures.length} 行）`, {
      file: first.file,
      line: first.line,
    });
  }
  log('── 逐文件读取 ──────────────────────────────');
  for (const f of report.files) {
    if (f.missing) log(`${f.file}：缺失${opts.allowPartialDomains ? '（按可选项跳过）' : ''}`);
    else log(`${f.file}：读取 ${f.lines} 行，空行 ${f.blankLines}，异常 ${f.parseErrors}`);
  }

  // ---- 2. 跨实体租户一致性：显式非空租户声明必须一致，矛盾即整批拒绝。
  // null/缺失视为「无声明」（legacy 数据合法），不参与比较；tenantId 值本身不外泄。
  // 策划历史版本的显式租户同样纳入：JSONL 日志里不存在任何「换绑租户」事件，
  // 历史版本与当前/项目归属不同意味着数据在不可解释的路径上被改过——
  // 「当时的原值」只在没有矛盾时才有资格保留，矛盾本身就是损坏证据。
  const projectsData = domainData['projects.jsonl'] ?? { projects: [] };
  const planningData = domainData['planning.jsonl'] ?? { plannings: [] };
  const course = replayCourseData(sourceDir, projectsData.projects, planningData);
  const visualData = domainData['visual.jsonl'] ?? { visuals: [] };
  const projectTenantById = new Map(projectsData.projects.map((p) => [p.record.projectId, typeof p.record.tenantId === 'string' ? p.record.tenantId : null]));
  {
    const claimsOf = (projectId) => {
      const claims = new Set();
      const t = projectTenantById.get(projectId);
      if (t) claims.add(t);
      const planning = planningData.plannings.find((p) => p.projectId === projectId);
      if (planning) {
        if (typeof planning.doc.tenantId === 'string' && planning.doc.tenantId) claims.add(planning.doc.tenantId);
        for (const version of planning.history) {
          const t = version.doc?.tenantId;
          if (typeof t === 'string' && t) claims.add(t);
        }
      }
      const visual = visualData.visuals.find((v) => v.projectId === projectId);
      if (visual?.spec && typeof visual.spec.tenantId === 'string' && visual.spec.tenantId) claims.add(visual.spec.tenantId);
      return claims;
    };
    const projectIds = new Set([
      ...projectsData.projects.map((p) => p.record.projectId),
      ...planningData.plannings.map((p) => p.projectId),
      ...visualData.visuals.map((v) => v.projectId),
    ]);
    let contradictions = 0;
    for (const projectId of projectIds) {
      if (claimsOf(projectId).size > 1) contradictions += 1;
    }
    if (contradictions) {
      throw new ImportDataError('tenant_mismatch', `发现 ${contradictions} 个项目的显式租户声明互相矛盾（项目/策划/视觉不一致）——归属不可信，拒绝导入`, {});
    }
  }

  // ---- 3. 连接、迁移、目标表校验
  const pool = createPool(databaseUrl, {
    max: 2,
    ...(conn.options ? { options: conn.options } : {}),
  });
  try {
    if (opts.schema) {
      const { rows } = await pool.query('SELECT current_schema() AS s');
      if (rows[0]?.s !== opts.schema) {
        throw new ImportConfigError('连接后的实际 schema 与显式目标不一致——检查连接串与 --schema 是否矛盾（未做任何写入）');
      }
    }
    let migrationResult;
    try {
      migrationResult = await runMigrations(pool, migrationsDir);
    } catch (err) {
      // 迁移失败：只报迁移文件名与错误类别，底层 message 可能含环境信息，不透传。
      throw new ImportDataError('migration_failed', `迁移执行失败（${err?.message?.startsWith('migration ') ? err.message.split(':')[0] : '结构更新'}）——未写入任何业务数据`, {});
    }
    log(`迁移：本次应用 ${migrationResult.applied.length} 个，此前已应用 ${migrationResult.alreadyApplied} 个`);
    const tableCheck = await pool.query(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = current_schema() AND table_name = ANY($1::text[])`,
      [TARGET_TABLES],
    );
    const found = new Set(tableCheck.rows.map((r) => r.table_name));
    const absent = TARGET_TABLES.filter((t) => !found.has(t));
    if (absent.length) {
      throw new ImportConfigError(`迁移不完整：目标库缺少业务表 ${absent.join('、')}——检查迁移目录与 search_path`);
    }

    // ---- 4. 工作区用户预检：owner/member 引用的用户必须已在目标库存在（不可凭空造用户）
    const ws = domainData['workspaces.jsonl'] ?? { workspaces: [], members: [], invites: [] };
    const referencedUsers = new Set();
    for (const w of ws.workspaces) if (typeof w.ownerUserId === 'string' && w.ownerUserId) referencedUsers.add(w.ownerUserId);
    for (const m of ws.members) if (typeof m.userId === 'string' && m.userId) referencedUsers.add(m.userId);
    let missingUserCount = 0;
    if (referencedUsers.size) {
      const { rows } = await pool.query('SELECT id FROM users WHERE id = ANY($1::text[])', [[...referencedUsers]]);
      const present = new Set(rows.map((r) => r.id));
      for (const id of referencedUsers) if (!present.has(id)) missingUserCount += 1;
    }
    report.usersChecked = { referenced: referencedUsers.size, missing: missingUserCount };
    if (missingUserCount) {
      // 用户 id 可能携带手机号等敏感形态，一律不回显，只报计数。
      throw new ImportDataError('missing_referenced_users', `工作区引用了 ${missingUserCount} 个目标库不存在的用户——认证数据没有 JSONL 来源，请先在目标库恢复可信用户`, {});
    }

    // ---- 5. 写库：单一 client 一个事务；任何失败整体回滚
    const stats = newTableStats();
    const client = await pool.connect();
    let failure = null;
    try {
      await client.query('BEGIN');

      const templatesData = domainData['templates.jsonl'] ?? { templates: [] };
      const assetsData = domainData['assets.jsonl'] ?? { folders: [], assets: [] };
      const contextData = domainData['context.jsonl'] ?? { rows: [] };

      // 预期键集按最终数据库主键计算（不是文件行数）：重复最终主键在回放层已拒绝。
      stats.get('projects').expected = projectsData.projects.length;
      stats.get('project_materials').expected = projectsData.projects.reduce((n, p) => n + p.materials.length, 0);
      stats.get('templates').expected = templatesData.templates.length;
      stats.get('asset_folders').expected = assetsData.folders.length;
      stats.get('assets').expected = assetsData.assets.length;
      stats.get('workspaces').expected = ws.workspaces.length;
      stats.get('workspace_members').expected = ws.members.length;
      stats.get('workspace_invites').expected = ws.invites.length;
      stats.get('planning_course_receipts').expected = course.receipts.length;
      stats.get('course_drafts').expected = course.drafts.length;
      stats.get('project_planning').expected = planningData.plannings.length;
      stats.get('project_planning_history').expected = planningData.plannings.reduce((n, p) => n + p.history.length, 0);
      stats.get('context_entities').expected = contextData.rows.length;
      stats.get('project_visual').expected = visualData.visuals.length;

      const pgWrite = async (domainTable, fn) => {
        try {
          await fn();
        } catch (err) {
          if (err?.code) {
            const safe = sanitizePgError(err, domainTable);
            throw new ImportDataError(safe.category, `${safe.table} 写入失败（${safe.category}${safe.constraint ? ` · 约束 ${safe.constraint}` : ''}）`, {
              table: safe.table,
              detail: safe.constraint ?? undefined,
            });
          }
          throw err;
        }
      };

      await pgWrite('projects', () => writeProjects(client, projectsData.projects, stats));
      await pgWrite('templates', () => writeTemplates(client, templatesData.templates, stats));
      await pgWrite('assets', () => writeAssets(client, assetsData.folders, assetsData.assets, stats));
      await pgWrite('workspaces', () => writeWorkspaces(client, ws.workspaces, ws.members, ws.invites, stats));
      await pgWrite('project_planning', () => writePlanning(client, planningData.plannings, stats, course));
      await pgWrite('context_entities', () => writeContext(client, contextData.rows, stats));
      await pgWrite('project_visual', () => writeVisual(client, visualData.visuals, projectTenantById, stats, anomalyCount));

      const totalConflicts = [...stats.values()].reduce((n, s) => n + s.conflicts, 0);
      if (totalConflicts > 0) {
        throw new ImportDataError('conflict', `发现 ${totalConflicts} 处同键不同内容的记录——不做覆盖，整批回滚。冲突的表：${[...stats.entries()].filter(([, s]) => s.conflicts).map(([t]) => t).join('、')}`, {});
      }

      // 提交前最后两道闸，都在事务内：
      // a) 源复核：目录清单与逐字节哈希必须与读取时一致。源中途被改 → 同一回滚路径，
      //    绝不出现「已提交却声称回滚」。
      if (typeof opts.beforeCommitCheck === 'function') opts.beforeCommitCheck();
      const afterSnapshot = snapshotSource(sourceDir);
      if (!sameSourceSnapshot(sourceSnapshotBefore, afterSnapshot)) {
        throw new ImportDataError('source_modified', '源目录在导入过程中被修改——源目录必须只读，本批整体回滚', {});
      }

      // b) 键集核对：本次快照的完整主键集合必须在目标表中全部落位；
      //    实际行数如实记录（同表可能有快照之外的既有行，不算错误）。
      const expectedKeys = new Map();
      expectedKeys.set('projects', projectsData.projects.map((p) => [p.record.projectId]));
      expectedKeys.set('project_materials', projectsData.projects.flatMap((p) => p.materials.map((m) => [m.id])));
      expectedKeys.set('templates', templatesData.templates.map((t) => [t.id]));
      expectedKeys.set('asset_folders', assetsData.folders.map((f) => [f.id]));
      expectedKeys.set('assets', assetsData.assets.map((a) => [a.id]));
      expectedKeys.set('workspaces', ws.workspaces.map((w) => [w.id]));
      expectedKeys.set('workspace_members', ws.members.map((m) => [m.workspaceId, m.userId]));
      expectedKeys.set('workspace_invites', ws.invites.map((i) => [i.id]));
      expectedKeys.set('planning_course_receipts', course.receipts.map(r => [r.projectId,r.receipt.batch]));
      expectedKeys.set('course_drafts', course.drafts.map(r => [r.draft.taskId]));
      expectedKeys.set('project_planning', planningData.plannings.map((p) => [p.projectId]));
      expectedKeys.set('project_planning_history', planningData.plannings.flatMap((p) => p.history.map((h) => [p.projectId, String(h.revision)])));
      expectedKeys.set('context_entities', contextData.rows.map((r) => [r.scope, r.kind, r.id]));
      expectedKeys.set('project_visual', visualData.visuals.map((v) => [v.projectId]));
      await verifyKeysInTransaction(client, expectedKeys, stats);
      const keyMismatches = [...stats.entries()].filter(([, s]) => (s.matchedKeys ?? 0) !== s.expected);
      if (keyMismatches.length) {
        throw new ImportDataError('key_verification_failed', `键集核对不一致：${keyMismatches.length} 张表的本批键未全部落位——整批回滚`, {});
      }

      await client.query('COMMIT');
      report.ok = true;
      report.committed = true;
    } catch (err) {
      failure = err;
      // 事务内发生的错误打标记：CLI 据此区分「数据库从未执行写入」与「写了一半回滚」。
      if (err && typeof err === 'object') err.inTransaction = true;
      try {
        await client.query('ROLLBACK');
        report.rolledBack = true;
        // 把回滚结果挂在错误对象上：CLI 只在确认回滚后才承诺「目标未变」。
        if (err && typeof err === 'object') err.rolledBack = true;
      } catch {
        // 回滚失败本身如实反映在 report.rolledBack=false；CLI 据此不承诺目标未变。
      }
    } finally {
      client.release();
    }

    // ---- 6. 报告（尝试计数与实际行数分开；失败时尝试计数不是承诺）
    report.tables = [...stats.entries()].map(([table, s]) => ({ table, ...s }));
    log('── 逐表写入 ──────────────────────────────');
    for (const { table, expected, inserted, identical, conflicts, triggered, actual } of report.tables) {
      const triggerPart = triggered ? `，其中触发器新增 ${triggered}` : '';
      const actualPart = actual === null ? '' : `，目标实际行数 ${actual}`;
      const attemptNote = failure ? '（尝试计数，未提交）' : '';
      log(`${table}：预期 ${expected}，新增 ${inserted}，相同跳过 ${identical}，冲突 ${conflicts}${triggerPart}${actualPart}${attemptNote}`);
    }
    const anomalies = Object.entries(report.anomalies);
    if (anomalies.length) {
      log('── 按原值保留的数据异常（计数）─────────────');
      for (const [what, count] of anomalies) log(`${what} × ${count}`);
    }
    const noops = Object.entries(report.noopCounts);
    if (noops.length) {
      log('── 业务幂等空操作（计数，非错误）─────────────');
      for (const [what, count] of noops) log(`${what} × ${count}`);
    }
    if (failure) {
      if (report.rolledBack) log('── 写入未提交：全部业务写入已回滚，目标库保持原样 ──');
      else log('── 写入失败且回滚未能确认：目标库状态不确定，请人工核查 ──');
    }
    log('── 不在导入范围 ──────────────────────────────');
    for (const line of OUT_OF_SCOPE) log(`· ${line}`);

    if (failure) throw failure;
    return report;
  } finally {
    await pool.end();
  }
}
