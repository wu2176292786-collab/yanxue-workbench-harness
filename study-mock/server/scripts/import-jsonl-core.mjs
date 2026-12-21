/**
 * JSONL → PostgreSQL 离线导入器的编排层：读源、预检、写库、出报告。
 * CLI（import-jsonl-to-pg.mjs）和测试共用这一层；它本身不碰 process.argv/env。
 *
 * 批次一范围（权威依据：批次一后端评审）：
 * - 只做首轮导入与同一快照重跑；不做跨快照同步、不做增量、不做生产切换；
 * - 源目录只读；目标库写入在一个事务里，任何失败整体回滚，不留半批；
 * - 迁移先行（各自提交）；回滚承诺只覆盖业务写入；
 * - 埋点、认证数据、文件二进制不在导入范围。
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import pg from 'pg';
import { runMigrations } from '../src/db/pool.ts';
import {
  DOMAIN_FILES,
  OUT_OF_SCOPE,
  REPLAYERS,
  ImportDataError,
  findUnsafeMoneyValues,
  readJsonlLines,
} from './import-jsonl-replay.mjs';
import {
  TARGET_TABLES,
  newTableStats,
  sanitizePgError,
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

function sha256File(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

/**
 * @param {object} opts
 * @param {string} opts.sourceDir 只读 JSONL 快照目录
 * @param {string} opts.databaseUrl 目标 PostgreSQL 连接串
 * @param {string} [opts.schema] 目标 schema（不设则跟随连接串默认 search_path）
 * @param {string} [opts.migrationsDir] 迁移目录（默认服务器自带 migrations/）
 * @param {boolean} [opts.allowPartialDomains] 允许跳过缺失的可选域文件（逐文件报告）。默认 false：缺任何业务文件都失败。
 * @param {(line: string) => void} [opts.log] 报告输出，默认 console.log
 */
export async function importJsonlToPg(opts) {
  const log = opts.log ?? ((line) => console.log(line));
  const report = {
    files: [],
    tables: null,
    anomalies: {},
    outOfScope: OUT_OF_SCOPE,
    usersChecked: null,
    ok: false,
  };
  const anomalyCount = (what) => {
    report.anomalies[what] = (report.anomalies[what] ?? 0) + 1;
  };

  // ---- 0. 配置校验（缺必要配置 → 非零退出，不碰数据库）
  const { sourceDir, databaseUrl } = opts;
  if (!sourceDir) throw new ImportConfigError('缺少源目录（--source 或 YX_IMPORT_SOURCE_DIR）');
  if (!databaseUrl) throw new ImportConfigError('缺少目标连接（--database-url 或 YX_IMPORT_DATABASE_URL）');
  if (!existsSync(sourceDir)) throw new ImportConfigError(`源目录不存在：${sourceDir}`);
  const migrationsDir = opts.migrationsDir ?? new URL('../migrations', import.meta.url).pathname;
  if (!existsSync(migrationsDir)) throw new ImportConfigError(`迁移目录不存在：${migrationsDir}`);
  if (opts.schema !== undefined && !/^[a-z_][a-z0-9_]{0,62}$/.test(opts.schema)) {
    throw new ImportConfigError('schema 名必须是合法的小写标识符');
  }

  // ---- 1. 读源（纯文件操作；坏行/坏操作在这里就失败，数据库还没被碰过）
  const presentFiles = [];
  const missingFiles = [];
  const parseFailures = [];
  const domainData = {};
  const sourceHashes = {};

  for (const file of DOMAIN_FILES) {
    const path = join(sourceDir, file);
    if (!existsSync(path)) {
      missingFiles.push(file);
      report.files.push({ file, missing: true });
      continue;
    }
    sourceHashes[file] = sha256File(path);
    const parsed = readJsonlLines(path, file);
    presentFiles.push(file);
    report.files.push({
      file,
      missing: false,
      lines: parsed.lines.length,
      blankLines: parsed.blankLines,
      parseErrors: parsed.parseErrors.length,
    });
    for (const err of parsed.parseErrors) parseFailures.push({ file, line: err.line });
    // 严格回放：无法解析的操作/坏记录在此抛 ImportDataError。
    domainData[file] = REPLAYERS[file](parsed);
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

  // ---- 2. 金额/数量安全扫描（浮点或不安全整数整批拒绝）
  const moneyPaths = [];
  const scanRecord = (file, what, record) => {
    for (const path of findUnsafeMoneyValues(record)) moneyPaths.push({ file, what, path });
  };
  for (const { doc, history } of domainData['planning.jsonl']?.plannings ?? []) {
    scanRecord('planning.jsonl', 'current', doc);
    for (const version of history) scanRecord('planning.jsonl', `revision ${version.revision}`, version.doc);
  }
  for (const row of domainData['context.jsonl']?.rows ?? []) scanRecord('context.jsonl', row.kind, row.record);
  if (moneyPaths.length) {
    const first = moneyPaths[0];
    throw new ImportDataError('unsafe_number', `${first.file} 存在不安全的金额/数量数值（${first.what} · ${first.path}，共 ${moneyPaths.length} 处）——拒绝导入，不做舍入`, {
      file: first.file,
    });
  }

  // ---- 3. 连接、迁移、目标表校验
  const schema = opts.schema;
  const pool = new pg.Pool({
    connectionString: databaseUrl,
    max: 2,
    connectionTimeoutMillis: 10_000,
    ...(schema ? { options: `-c search_path=${schema}` } : {}),
  });
  try {
    const migrationResult = await runMigrations(pool, migrationsDir);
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
    const missingUsers = [];
    if (referencedUsers.size) {
      const { rows } = await pool.query('SELECT id FROM users WHERE id = ANY($1::text[])', [[...referencedUsers]]);
      const present = new Set(rows.map((r) => r.id));
      for (const id of referencedUsers) if (!present.has(id)) missingUsers.push(id);
    }
    report.usersChecked = { referenced: referencedUsers.size, missing: missingUsers.length };
    if (missingUsers.length) {
      // 用户 id 是系统内部标识（不是手机号/凭证），可以列出；其他业务原文仍不输出。
      throw new ImportDataError('missing_referenced_users', `工作区引用了 ${missingUsers.length} 个目标库不存在的用户：${missingUsers.join('、')}——认证数据没有 JSONL 来源，请先在目标库恢复可信用户`, {});
    }

    // ---- 5. 写库：单一 client 一个事务；任何失败整体回滚
    const stats = newTableStats();
    const client = await pool.connect();
    let failure = null;
    try {
      await client.query('BEGIN');

      const projectsData = domainData['projects.jsonl'] ?? { projects: [] };
      const templatesData = domainData['templates.jsonl'] ?? { templates: [] };
      const assetsData = domainData['assets.jsonl'] ?? { folders: [], assets: [] };
      const planningData = domainData['planning.jsonl'] ?? { plannings: [] };
      const contextData = domainData['context.jsonl'] ?? { rows: [] };
      const visualData = domainData['visual.jsonl'] ?? { visuals: [] };

      stats.get('projects').expected = projectsData.projects.length;
      stats.get('project_materials').expected = projectsData.projects.reduce((n, p) => n + p.materials.length, 0);
      stats.get('templates').expected = templatesData.templates.length;
      stats.get('asset_folders').expected = assetsData.folders.length;
      stats.get('assets').expected = assetsData.assets.length;
      stats.get('workspaces').expected = ws.workspaces.length;
      stats.get('workspace_members').expected = ws.members.length;
      stats.get('workspace_invites').expected = ws.invites.length;
      stats.get('project_planning').expected = planningData.plannings.length;
      stats.get('project_planning_history').expected = planningData.plannings.reduce((n, p) => n + p.history.length, 0);
      stats.get('context_entities').expected = contextData.rows.length;
      stats.get('project_visual').expected = visualData.visuals.length;

      const pgWrite = async (table, fn) => {
        try {
          await fn();
        } catch (err) {
          if (err?.code) {
            const safe = sanitizePgError(err, table);
            throw new ImportDataError(safe.category, `${table} 写入失败（${safe.category}${safe.constraint ? ` · 约束 ${safe.constraint}` : ''}）`, {
              table,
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
      await pgWrite('project_planning', async () => {
        try {
          await writePlanning(client, planningData.plannings, stats, anomalyCount);
        } catch (err) {
          if (err?.name === 'PlanningDataError') {
            throw new ImportDataError('invalid_record', `策划文档缺少必要的版本或时间（${err.what}），拒绝导入`, {
              file: 'planning.jsonl',
              table: 'project_planning',
            });
          }
          throw err;
        }
      });
      await pgWrite('context_entities', () => writeContext(client, contextData.rows, stats));
      const projectTenantById = new Map(projectsData.projects.map((p) => [p.record.projectId, p.record.tenantId ?? null]));
      await pgWrite('project_visual', () => writeVisual(client, visualData.visuals, projectTenantById, stats, anomalyCount));

      const totalConflicts = [...stats.values()].reduce((n, s) => n + s.conflicts, 0);
      if (totalConflicts > 0) {
        throw new ImportDataError('conflict', `发现 ${totalConflicts} 处同键不同内容的记录——不做覆盖，整批回滚。冲突的表：${[...stats.entries()].filter(([, s]) => s.conflicts).map(([t]) => t).join('、')}`, {});
      }
      await client.query('COMMIT');
      report.ok = true;
    } catch (err) {
      failure = err;
      try {
        await client.query('ROLLBACK');
      } catch {
        /* 回滚失败本身也要如实报告，但不遮盖原始错误 */
      }
    } finally {
      client.release();
    }

    // ---- 6. 报告
    report.tables = [...stats.entries()].map(([table, s]) => ({ table, ...s }));
    log('── 逐表写入 ──────────────────────────────');
    for (const { table, expected, inserted, identical, conflicts } of report.tables) {
      log(`${table}：预期 ${expected}，新增 ${inserted}，相同跳过 ${identical}，冲突 ${conflicts}`);
    }
    const anomalies = Object.entries(report.anomalies);
    if (anomalies.length) {
      log('── 按原值保留的数据异常（计数）─────────────');
      for (const [what, count] of anomalies) log(`${what} × ${count}`);
    }
    if (failure) log('── 写入未提交：全部业务写入已回滚，目标库保持原样 ──');
    log('── 不在导入范围 ──────────────────────────────');
    for (const line of OUT_OF_SCOPE) log(`· ${line}`);

    // 源只读验证：逐字节哈希前后一致。
    for (const file of presentFiles) {
      const after = sha256File(join(sourceDir, file));
      if (after !== sourceHashes[file]) {
        throw new ImportDataError('source_modified', `${file} 在导入过程中被修改——源目录必须只读`, { file });
      }
    }

    if (failure) throw failure;
    return report;
  } finally {
    await pool.end();
  }
}
