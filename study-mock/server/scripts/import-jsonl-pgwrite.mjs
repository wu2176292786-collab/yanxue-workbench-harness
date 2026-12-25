/**
 * JSONL 回放结果的 PostgreSQL 写入半边。
 *
 * 写入契约（批次一技术路线）：
 * - 只面向空表或同一份快照重跑：同键同值跳过，同键异值报错并整体回滚；
 * - 从不 UPDATE/DELETE 既有行业务行——同步覆盖是后续批次的事；
 * - 保留原时间、版本、归属与空值，不走业务写 API（不写 NOW()、不推进 rev）；
 * - 策划历史：先插当前行（017 触发器自动产生当前版本历史，单独记「触发器新增」），
 *   再补此前各版；已存在的历史逐版校验，绝不 UPDATE revision（会再次触发插历史撞主键）；
 * - 全部比较在 SQL 内做（JSONB 语义相等 + IS NOT DISTINCT FROM），避免 JS 浮点/键序失真；
 * - 底层 PG 错误一律脱敏：只保留真实表名、约束名与错误类别；
 *   行内容、连接信息、业务原文绝不外泄。
 */

/** 毫秒时间戳 → timestamptz 的精确 SQL 表达式（整数毫秒加法，不经过浮点除法）。 */
const msTs = (param) => `(TIMESTAMP WITH TIME ZONE 'epoch' + ${param}::bigint * INTERVAL '1 millisecond')`;

/**
 * 尝试插入；被主键冲突挡下后，用 verifySql 校验既有行是否与要写入的完全等价。
 * PG 错误抛出前打上真实表名标签（err.pgTable），报告层据此脱敏。
 * @returns {'inserted' | 'identical' | 'conflict'}
 */
async function insertOrCompare(client, table, insertSql, insertArgs, verifySql, verifyArgs, conflictTarget) {
  // 必须点名判重键：裸 ON CONFLICT DO NOTHING 会把其他唯一约束冲突（如邀请的
  // token_hash 撞车）也吞成「同键异值」，掩盖真正的唯一性错误。
  try {
    const result = await client.query(`${insertSql} ON CONFLICT (${conflictTarget}) DO NOTHING`, insertArgs);
    if ((result.rowCount ?? 0) === 1) return 'inserted';
    const check = await client.query(verifySql, verifyArgs);
    if ((check.rows[0]?.match) === true) return 'identical';
    return 'conflict';
  } catch (err) {
    if (err && typeof err === 'object' && !err.pgTable) err.pgTable = table;
    throw err;
  }
}

/** 通用插入助手：列值二元组 → INSERT 语句 + 参数。 */
function buildInsert(table, entries) {
  const cols = entries.map(([col]) => col).join(', ');
  const params = entries.map((_, i) => `$${i + 1}`).join(', ');
  return {
    sql: `INSERT INTO ${table} (${cols}) VALUES (${params})`,
    args: entries.map(([, value]) => value),
  };
}

// ---------------------------------------------------------------- projects

async function writeProject(client, record) {
  const args = [
    record.projectId,
    record.userId ?? null,
    record.tenantId ?? null,
    record.workspaceId ?? null,
    record.anonKey ?? null,
    record.name,
    record.school ?? null,
    record.theme ?? null,
    record.activityDate ?? null,
    record.location ?? null,
    record.audience ?? null,
    record.headcount ?? null,
    JSON.stringify(record.courses ?? []),
    record.logoUploadId ?? null,
    record.brandColor ?? null,
    JSON.stringify(record.extra ?? {}),
    record.status ?? 'active',
    record.createdAt,
    record.updatedAt ?? record.createdAt,
  ];
  const insert = `INSERT INTO projects (id, user_id, tenant_id, workspace_id, anon_key, name, school, theme,
      activity_date, location, audience, headcount, courses, logo_upload_id, brand_color, extra, status, created_at, updated_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,$14,$15,$16::jsonb,$17,${msTs('$18')},${msTs('$19')})`;
  const verify = `SELECT (user_id IS NOT DISTINCT FROM $2
      AND tenant_id IS NOT DISTINCT FROM $3 AND workspace_id IS NOT DISTINCT FROM $4
      AND anon_key IS NOT DISTINCT FROM $5 AND name IS NOT DISTINCT FROM $6
      AND school IS NOT DISTINCT FROM $7 AND theme IS NOT DISTINCT FROM $8
      AND activity_date IS NOT DISTINCT FROM $9 AND location IS NOT DISTINCT FROM $10
      AND audience IS NOT DISTINCT FROM $11 AND headcount IS NOT DISTINCT FROM $12
      AND courses = $13::jsonb AND logo_upload_id IS NOT DISTINCT FROM $14
      AND brand_color IS NOT DISTINCT FROM $15 AND extra = $16::jsonb AND status IS NOT DISTINCT FROM $17
      AND created_at IS NOT DISTINCT FROM ${msTs('$18')} AND updated_at IS NOT DISTINCT FROM ${msTs('$19')}) AS match
    FROM projects WHERE id = $1`;
  return insertOrCompare(client, 'projects', insert, args, verify, args, 'id');
}

async function writeMaterialRow(client, projectId, row) {
  const args = [
    row.id, projectId, row.materialId, row.quantity ?? 1,
    JSON.stringify(row.specs ?? {}), row.status ?? 'pending',
    row.taskId ?? null, row.assetId ?? null,
    row.createdAt, row.updatedAt ?? row.createdAt,
  ];
  const insert = `INSERT INTO project_materials (id, project_id, material_id, quantity, specs, status, task_id, asset_id, created_at, updated_at)
    VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,$8,${msTs('$9')},${msTs('$10')})`;
  const verify = `SELECT (project_id IS NOT DISTINCT FROM $2 AND material_id IS NOT DISTINCT FROM $3
      AND quantity IS NOT DISTINCT FROM $4 AND specs = $5::jsonb AND status IS NOT DISTINCT FROM $6
      AND task_id IS NOT DISTINCT FROM $7 AND asset_id IS NOT DISTINCT FROM $8
      AND created_at IS NOT DISTINCT FROM ${msTs('$9')} AND updated_at IS NOT DISTINCT FROM ${msTs('$10')}) AS match
    FROM project_materials WHERE id = $1`;
  return insertOrCompare(client, 'project_materials', insert, args, verify, args, 'id');
}

export async function writeProjects(client, projects, stats) {
  for (const { record, materials } of projects) {
    const outcome = await writeProject(client, record);
    tally(stats, 'projects', outcome);
    if (outcome === 'conflict') continue; // 冲突不级联：物料行的归属已不可信
    for (const row of materials) {
      tally(stats, 'project_materials', await writeMaterialRow(client, record.projectId, row));
    }
  }
}

function tally(stats, table, outcome) {
  const entry = stats.get(table);
  if (!entry) return;
  if (outcome === 'inserted') entry.inserted += 1;
  else if (outcome === 'identical') entry.identical += 1;
  else entry.conflicts += 1;
}

// ---------------------------------------------------------------- templates

async function writeTemplate(client, record) {
  const args = [
    record.id, record.title, record.materialId, record.theme ?? '', record.style ?? '',
    record.compositionNotes ?? '', JSON.stringify(record.textSlots ?? []),
    record.origin ?? 'user', record.schemaVersion ?? 1, record.previewTaskId ?? null,
    record.userId ?? null, record.tenantId ?? null, record.workspaceId ?? null, record.anonKey ?? null,
    record.createdAt, record.updatedAt ?? record.createdAt, JSON.stringify(record.referenceImages ?? []),
  ];
  const insert = `INSERT INTO templates (id, title, material_id, theme, style, composition_notes, text_slots,
      origin, schema_version, preview_task_id, user_id, tenant_id, workspace_id, anon_key, created_at, updated_at, reference_images)
    VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10,$11,$12,$13,$14,${msTs('$15')},${msTs('$16')},$17::jsonb)`;
  const verify = `SELECT (title IS NOT DISTINCT FROM $2 AND material_id IS NOT DISTINCT FROM $3
      AND theme IS NOT DISTINCT FROM $4 AND style IS NOT DISTINCT FROM $5
      AND composition_notes IS NOT DISTINCT FROM $6 AND text_slots = $7::jsonb
      AND origin IS NOT DISTINCT FROM $8 AND schema_version IS NOT DISTINCT FROM $9
      AND preview_task_id IS NOT DISTINCT FROM $10 AND user_id IS NOT DISTINCT FROM $11
      AND tenant_id IS NOT DISTINCT FROM $12 AND workspace_id IS NOT DISTINCT FROM $13
      AND anon_key IS NOT DISTINCT FROM $14
      AND created_at IS NOT DISTINCT FROM ${msTs('$15')} AND updated_at IS NOT DISTINCT FROM ${msTs('$16')}
      AND reference_images = $17::jsonb) AS match
    FROM templates WHERE id = $1`;
  return insertOrCompare(client, 'templates', insert, args, verify, args, 'id');
}

export async function writeTemplates(client, templates, stats) {
  for (const record of templates) {
    tally(stats, 'templates', await writeTemplate(client, record));
  }
}

// ---------------------------------------------------------------- assets

async function writeFolder(client, folder) {
  const insert = buildInsert('asset_folders', [['record', JSON.stringify(folder)]]);
  const verify = 'SELECT (record = $2::jsonb) AS match FROM asset_folders WHERE id = $1';
  return insertOrCompare(client, 'asset_folders', insert.sql, insert.args, verify, [folder.id, insert.args[0]], 'id');
}

async function writeAsset(client, asset) {
  const insert = buildInsert('assets', [['record', JSON.stringify(asset)]]);
  const verify = 'SELECT (record = $2::jsonb) AS match FROM assets WHERE id = $1';
  return insertOrCompare(client, 'assets', insert.sql, insert.args, verify, [asset.id, insert.args[0]], 'id');
}

export async function writeAssets(client, folders, assets, stats) {
  for (const folder of folders) tally(stats, 'asset_folders', await writeFolder(client, folder));
  for (const asset of assets) tally(stats, 'assets', await writeAsset(client, asset));
}

// ---------------------------------------------------------------- workspaces

async function writeWorkspace(client, ws) {
  const args = [
    ws.id, ws.name, ws.ownerUserId, ws.kind ?? 'team',
    ws.brandColor ?? null, ws.logoAssetId ?? null, ws.plan ?? 'free',
    ws.createdAt, ws.updatedAt ?? ws.createdAt,
  ];
  const insert = `INSERT INTO workspaces (id, name, owner_user_id, kind, brand_color, logo_asset_id, plan, created_at, updated_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,${msTs('$8')},${msTs('$9')})`;
  const verify = `SELECT (name IS NOT DISTINCT FROM $2 AND owner_user_id IS NOT DISTINCT FROM $3
      AND kind IS NOT DISTINCT FROM $4 AND brand_color IS NOT DISTINCT FROM $5
      AND logo_asset_id IS NOT DISTINCT FROM $6 AND plan IS NOT DISTINCT FROM $7
      AND created_at IS NOT DISTINCT FROM ${msTs('$8')} AND updated_at IS NOT DISTINCT FROM ${msTs('$9')}) AS match
    FROM workspaces WHERE id = $1`;
  return insertOrCompare(client, 'workspaces', insert, args, verify, args, 'id');
}

async function writeMember(client, m) {
  const args = [
    m.workspaceId, m.userId, m.role, m.status ?? 'active', m.invitedBy ?? null,
    m.joinedAt ?? null, m.createdAt, m.updatedAt ?? m.createdAt,
  ];
  const insert = `INSERT INTO workspace_members (workspace_id, user_id, role, status, invited_by, joined_at, created_at, updated_at)
    VALUES ($1,$2,$3,$4,$5,${msTs('$6')},${msTs('$7')},${msTs('$8')})`;
  const verify = `SELECT (role IS NOT DISTINCT FROM $3 AND status IS NOT DISTINCT FROM $4
      AND invited_by IS NOT DISTINCT FROM $5 AND joined_at IS NOT DISTINCT FROM ${msTs('$6')}
      AND created_at IS NOT DISTINCT FROM ${msTs('$7')} AND updated_at IS NOT DISTINCT FROM ${msTs('$8')}) AS match
    FROM workspace_members WHERE workspace_id = $1 AND user_id = $2`;
  return insertOrCompare(client, 'workspace_members', insert, args, verify, args, 'workspace_id, user_id');
}

async function writeInvite(client, inv) {
  const args = [
    inv.id, inv.workspaceId, inv.phone, inv.role, inv.tokenHash, inv.invitedBy,
    inv.expiresAt, inv.acceptedAt ?? null, inv.acceptedBy ?? null, inv.createdAt,
  ];
  const insert = `INSERT INTO workspace_invites (id, workspace_id, phone, role, token_hash, invited_by, expires_at, accepted_at, accepted_by, created_at)
    VALUES ($1,$2,$3,$4,$5,$6,${msTs('$7')},${msTs('$8')},$9,${msTs('$10')})`;
  const verify = `SELECT (workspace_id IS NOT DISTINCT FROM $2 AND phone IS NOT DISTINCT FROM $3
      AND role IS NOT DISTINCT FROM $4 AND token_hash IS NOT DISTINCT FROM $5 AND invited_by IS NOT DISTINCT FROM $6
      AND expires_at IS NOT DISTINCT FROM ${msTs('$7')} AND accepted_at IS NOT DISTINCT FROM ${msTs('$8')}
      AND accepted_by IS NOT DISTINCT FROM $9 AND created_at IS NOT DISTINCT FROM ${msTs('$10')}) AS match
    FROM workspace_invites WHERE id = $1`;
  return insertOrCompare(client, 'workspace_invites', insert, args, verify, args, 'id');
}

export async function writeWorkspaces(client, workspaces, members, invites, stats) {
  for (const ws of workspaces) tally(stats, 'workspaces', await writeWorkspace(client, ws));
  for (const m of members) tally(stats, 'workspace_members', await writeMember(client, m));
  for (const inv of invites) tally(stats, 'workspace_invites', await writeInvite(client, inv));
}

// ---------------------------------------------------------------- planning

/**
 * 先插当前行：触发器自动把当前版本写进历史。行已存在时只校验等价——
 * 绝不 UPDATE revision（哪怕值相同，触发器也会再插一次历史并撞主键）。
 */
async function writePlanningCurrent(client, projectId, doc, updatedAtMs) {
  const json = JSON.stringify(doc);
  const args = [projectId, doc.tenantId ?? null, doc.revision, json, updatedAtMs];
  const insert = `INSERT INTO project_planning (project_id, tenant_id, revision, doc, updated_at)
    VALUES ($1,$2,$3,$4::jsonb,${msTs('$5')})`;
  const verify = `SELECT (tenant_id IS NOT DISTINCT FROM $2 AND revision IS NOT DISTINCT FROM $3
      AND doc = $4::jsonb AND updated_at IS NOT DISTINCT FROM ${msTs('$5')}) AS match
    FROM project_planning WHERE project_id = $1`;
  return insertOrCompare(client, 'project_planning', insert, args, verify, args, 'project_id');
}

async function writePlanningHistoryRow(client, projectId, revision, doc) {
  const json = JSON.stringify(doc);
  const insert = `INSERT INTO project_planning_history (project_id, revision, doc) VALUES ($1,$2,$3::jsonb)`;
  const verify = 'SELECT (doc = $3::jsonb) AS match FROM project_planning_history WHERE project_id = $1 AND revision = $2';
  return insertOrCompare(client, 'project_planning_history', insert, [projectId, revision, json], verify, [projectId, revision, json], 'project_id, revision');
}

export async function writePlanning(client, plannings, stats, course) {
  for (const { projectId, doc, history } of plannings) {
    // 回放层已保证每个版本 revision/updatedAt 都是整数毫秒；这里是双保险。
    const outcome = await writePlanningCurrent(client, projectId, doc, doc.updatedAt);
    tally(stats, 'project_planning', outcome);
    if (outcome === 'inserted') {
      // 017 触发器在插入当前行时自动写了一条当前版本历史——这行不是本次逐版补写的成果，
      // 单独记「触发器新增」，与显式补写区分开。
      stats.get('project_planning_history').triggered += 1;
    }
    // 历史逐版补齐。当前版本已在插入时由触发器产生；重复运行时它只是「已存在且相同」。
    for (const version of history) {
      tally(stats, 'project_planning_history', await writePlanningHistoryRow(client, projectId, version.revision, version.doc));
    }
  }
  for (const {projectId,receipt} of course.receipts) {
    const args = [projectId,receipt.batch,JSON.stringify(receipt)];
    tally(stats,'planning_course_receipts',await insertOrCompare(client,'planning_course_receipts',
      'INSERT INTO planning_course_receipts (project_id,batch,receipt) VALUES ($1,$2,$3::jsonb)',args,
      'SELECT receipt=$3::jsonb AS match FROM planning_course_receipts WHERE project_id=$1 AND batch=$2',args,'project_id,batch'));
  }
  for (const {projectId,scope,owner,draft} of course.drafts) {
    const args = [projectId,scope,owner,draft.taskId,JSON.stringify(draft)];
    tally(stats,'course_drafts',await insertOrCompare(client,'course_drafts',
      'INSERT INTO course_drafts (project_id,scope,owner_id,task_id,draft) VALUES ($1,$2,$3,$4,$5::jsonb)',args,
      'SELECT project_id=$1 AND scope=$2 AND owner_id=$3 AND draft=$5::jsonb AS match FROM course_drafts WHERE task_id=$4',args,'task_id'));
  }
}

// ---------------------------------------------------------------- context

async function writeContextRow(client, row) {
  const json = JSON.stringify(row.record);
  const args = [row.scope, row.kind, row.id, row.rev, json, row.at];
  const insert = `INSERT INTO context_entities (scope, kind, id, rev, record, updated_at)
    VALUES ($1,$2,$3,$4,$5::jsonb,${msTs('$6')})`;
  const verify = `SELECT (rev IS NOT DISTINCT FROM $4 AND record = $5::jsonb
      AND updated_at IS NOT DISTINCT FROM ${msTs('$6')}) AS match
    FROM context_entities WHERE scope = $1 AND kind = $2 AND id = $3`;
  return insertOrCompare(client, 'context_entities', insert, args, verify, args, 'scope, kind, id');
}

export async function writeContext(client, rows, stats) {
  for (const row of rows) {
    tally(stats, 'context_entities', await writeContextRow(client, row));
  }
}

// ---------------------------------------------------------------- visual

async function writeVisualRow(client, row) {
  const args = [
    row.projectId, row.tenantId, row.specRevision,
    row.spec ? JSON.stringify(row.spec) : null,
    row.hero ? JSON.stringify(row.hero) : null,
    row.updatedAtMs,
  ];
  const insert = `INSERT INTO project_visual (project_id, tenant_id, spec_revision, spec, hero, updated_at)
    VALUES ($1,$2,$3,$4::jsonb,$5::jsonb,${msTs('$6')})`;
  const verify = `SELECT (tenant_id IS NOT DISTINCT FROM $2 AND spec_revision IS NOT DISTINCT FROM $3
      AND spec IS NOT DISTINCT FROM $4::jsonb AND hero IS NOT DISTINCT FROM $5::jsonb
      AND updated_at IS NOT DISTINCT FROM ${msTs('$6')}) AS match
    FROM project_visual WHERE project_id = $1`;
  return insertOrCompare(client, 'project_visual', insert, args, verify, args, 'project_id');
}

/**
 * 视觉行的租户归属：spec 自己的 tenantId 为准；没有 spec（hero-only 事件不携带租户）
 * 时按关联项目核对补齐；两者都没有时落空值并计数。
 * 跨实体的显式租户矛盾在编排层已整批拒绝，这里不会再遇到不一致的非空租户。
 */
export function resolveVisualRow({ projectId, spec, hero }, projectTenantById, anomalyCount) {
  const projectTenant = projectTenantById.get(projectId) ?? null;
  let tenantId;
  if (spec && typeof spec.tenantId === 'string' && spec.tenantId) {
    tenantId = spec.tenantId;
  } else if (projectTenant) {
    tenantId = projectTenant;
    anomalyCount('visual_tenant_from_project');
  } else {
    tenantId = null;
    if (!spec) anomalyCount('visual_no_tenant');
  }
  const specUpdatedAt = spec && typeof spec.updatedAt === 'number' && Number.isFinite(spec.updatedAt) ? spec.updatedAt : null;
  const heroSetAt = hero && typeof hero.setAt === 'number' && Number.isFinite(hero.setAt) ? hero.setAt : null;
  let updatedAtMs = Math.max(specUpdatedAt ?? 0, heroSetAt ?? 0);
  if (!updatedAtMs) {
    // 两者都缺：固定纪元，不取导入时间（保证重跑无时间漂移）。
    updatedAtMs = 0;
    anomalyCount('visual_epoch_updated_at');
  }
  return {
    projectId,
    tenantId,
    specRevision: spec && typeof spec.revision === 'number' ? spec.revision : 0,
    spec: spec ?? null,
    hero: hero ?? null,
    updatedAtMs,
  };
}

export async function writeVisual(client, visuals, projectTenantById, stats, anomalyCount) {
  for (const entry of visuals) {
    const row = resolveVisualRow(entry, projectTenantById, anomalyCount);
    tally(stats, 'project_visual', await writeVisualRow(client, row));
  }
}

// ---------------------------------------------------------------- table registry

/** 十二张目标业务表（埋点 telemetry 与认证表不在导入范围）。 */
export const TARGET_TABLES = [
  'projects',
  'project_materials',
  'templates',
  'asset_folders',
  'assets',
  'workspaces',
  'workspace_members',
  'workspace_invites',
  'project_planning',
  'project_planning_history',
  'planning_course_receipts',
  'course_drafts',
  'context_entities',
  'project_visual',
];

export function newTableStats() {
  const stats = new Map();
  for (const table of TARGET_TABLES) {
    stats.set(table, { expected: 0, inserted: 0, identical: 0, conflicts: 0, triggered: 0, actual: null, matchedKeys: null });
  }
  return stats;
}

/** PG 错误消毒：只留下真实表名、约束名与错误类别，绝不带出行内容/连接信息。 */
export function sanitizePgError(err, fallbackTable) {
  const code = typeof err?.code === 'string' ? err.code : 'unknown';
  const constraint = typeof err?.constraint === 'string' ? err.constraint : null;
  // 真实出错表名优先取错误上的标签（insertOrCompare 打的），域回退名只在拿不到时用。
  const table = typeof err?.pgTable === 'string' ? err.pgTable : fallbackTable;
  const categories = {
    '23503': 'foreign_key_violation',
    '23505': 'unique_violation',
    '23502': 'not_null_violation',
    '23514': 'check_violation',
    '22P02': 'invalid_text_representation',
    '22003': 'numeric_value_out_of_range',
  };
  return {
    category: categories[code] ?? `pg_error_${code}`,
    table,
    constraint,
    pgCode: code,
  };
}

// ---------------------------------------------------------------- 事务内核对

/**
 * 在事务内核对：a) 每张表的实际行数；b) 本次键集在目标表中的匹配数。
 * 键集匹配用计数验证——期望键数与命中数一致才说明本次快照的行全部落位。
 * 既有额外行（同快照之外的历史数据）不视为错误，但实际行数会大于本次键数，如实报告。
 *
 * @param client 事务内 client
 * @param expectedKeys Map<table, string[][]> 每张表的完整主键集合（组合键按列序）
 * @param stats newTableStats() 的结果，就地填入 actual / matchedKeys
 */
export async function verifyKeysInTransaction(client, expectedKeys, stats) {
  for (const [table, keyRows] of expectedKeys) {
    const entry = stats.get(table);
    if (!entry) continue;
    const countRow = await client.query(`SELECT COUNT(*)::int AS n FROM ${table}`);
    entry.actual = countRow.rows[0].n;
    if (!keyRows.length) {
      entry.matchedKeys = 0;
      continue;
    }
    const cols = TABLE_KEY_COLUMNS[table];
    if (cols.length === 1) {
      const { rows } = await client.query(
        `SELECT COUNT(*)::int AS n FROM ${table} WHERE ${cols[0]} = ANY($1::text[])`,
        [keyRows.map((k) => k[0])],
      );
      entry.matchedKeys = rows[0].n;
    } else {
      // 组合键：逐列 unnest 后按位置配对（整型列先转 text 比较）。
      const params = cols.map((_, i) => `$${i + 1}::text[]`).join(', ');
      const joinCond = cols.map((c, i) => `k.c${i + 1} = t.${c}::text`).join(' AND ');
      const { rows } = await client.query(
        `SELECT COUNT(*)::int AS n FROM ${table} t JOIN (
           SELECT ${cols.map((_, i) => `u.c${i + 1}`).join(', ')} FROM unnest(${params}) AS u(${cols.map((_, i) => `c${i + 1}`).join(', ')})
         ) k ON ${joinCond}`,
        cols.map((_, i) => keyRows.map((k) => String(k[i]))),
      );
      entry.matchedKeys = rows[0].n;
    }
  }
}

/** 每张表的完整主键列（与迁移一致；生成列来自 JSONB record）。 */
export const TABLE_KEY_COLUMNS = {
  projects: ['id'],
  project_materials: ['id'],
  templates: ['id'],
  asset_folders: ['id'],
  assets: ['id'],
  workspaces: ['id'],
  workspace_members: ['workspace_id', 'user_id'],
  workspace_invites: ['id'],
  project_planning: ['project_id'],
  project_planning_history: ['project_id', 'revision'],
  planning_course_receipts: ['project_id','batch'],
  course_drafts: ['task_id'],
  context_entities: ['scope', 'kind', 'id'],
  project_visual: ['project_id'],
};
