import { existsSync, lstatSync, realpathSync } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { createRequire } from 'node:module';
import type { DatabaseSync } from 'node:sqlite';
import { HttpError } from '../../errors.ts';

interface Snapshot {
  revision: number;
  updatedAt: number | null;
  state: Record<string, unknown>;
}

export function conflict(): never {
  throw new HttpError(409, 'revision_conflict', '此项目已有新版本，请刷新并比对本地修改');
}

export function assertPrivateDesk(path: string, files: string) {
  const info = lstatSync(path, {throwIfNoEntry:false});
  const target = join(realpathSync(dirname(path)), basename(path));
  const served = existsSync(files) ? realpathSync(files) : resolve(files);
  if ((info && (!info.isFile() || info.nlink !== 1)) || target === served || target.startsWith(served + sep)) {
    throw new Error('YX_DESK_TENANT_MODE 需要独立私有数据库，不能放在公开文件目录中');
  }
}

export function tenantDeskKey(tenant: string, project: string) {
  if (!/^t_[a-f0-9]{16}$/.test(tenant) || !/^p_[A-Za-z0-9]{1,40}$/.test(project)) {
    throw new Error('无效的租户或项目编号');
  }
  return tenant + ':' + project;
}

const deskSchema = `CREATE TABLE IF NOT EXISTS desks (
      project TEXT PRIMARY KEY, revision INTEGER NOT NULL, updatedAt INTEGER NOT NULL, state TEXT NOT NULL
    ) STRICT`;
export const paidSchema = `CREATE TABLE IF NOT EXISTS desk_paid (
    id TEXT PRIMARY KEY,project TEXT NOT NULL,task TEXT NOT NULL,topic TEXT NOT NULL,
    receipt TEXT UNIQUE,ref TEXT,output BLOB) STRICT;
    CREATE TABLE IF NOT EXISTS desk_reviews (
    seq INTEGER PRIMARY KEY, task TEXT NOT NULL,actor TEXT NOT NULL,at INTEGER NOT NULL,
    action TEXT NOT NULL,ticket TEXT NOT NULL,reason TEXT NOT NULL,record TEXT NOT NULL) STRICT;
    CREATE TRIGGER IF NOT EXISTS desk_reviews_immutable BEFORE UPDATE ON desk_reviews BEGIN SELECT RAISE(ABORT,'immutable'); END;
    CREATE TRIGGER IF NOT EXISTS desk_reviews_retain BEFORE DELETE ON desk_reviews BEGIN SELECT RAISE(ABORT,'immutable'); END;`;

// No partial ledgers, unexpected tables, writable reviews or extra triggers.
// Compare the stored DDL with the DDL SQLite produces for this exact release.
export function inspectDesk(db: DatabaseSync) {
  const schema = (source: DatabaseSync) => source.prepare(
    'SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY type,name'
  ).all().map(row=>JSON.stringify({...row,sql:String(row.sql).replace(/\s+/g,' ')}));
  const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');
  const expected = new DatabaseSync(':memory:');
  const paid = !!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='desk_paid'").get();
  try {
    expected.exec(deskSchema);
    if (paid) expected.exec(paidSchema);
    if (JSON.stringify(schema(expected)) !== JSON.stringify(schema(db))) throw new Error('设计台表结构不符');
    return paid;
  } finally { expected.close(); }
}

export function assertPilotLedger(db: DatabaseSync, tenant: string, scoped: boolean) {
  const projects = new Set(db.prepare('SELECT project FROM desks').all().map(row=>row.project));
  const records = db.prepare('SELECT id,project,task,receipt FROM desk_paid');
  for (const row of records.iterate()) {
    const task = JSON.parse(String(row.task));
    const key = tenantDeskKey(tenant, task.project);
    if (!projects.has(row.project) || row.project !== (scoped ? key : task.project) ||
        row.id !== task.id || row.receipt !== (task.receipt ?? null) ||
        (task.approvedBy !== undefined && task.approvedBy !== tenant) ||
        (task.sent && task.approvedBy !== tenant)) throw new Error('付费任务归属或回执不符');
  }
  if (db.prepare('SELECT 1 FROM desk_reviews r LEFT JOIN desk_paid p ON p.id=r.task WHERE p.id IS NULL LIMIT 1').get())
    throw new Error('复核记录缺失关联任务');
}

// Check the migrated file before opening it for writes, including a missing or empty database.
export function assertMigratedPilot(path: string, tenant: string) {
  const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');
  try {
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      const paid = inspectDesk(db);
      const projects = db.prepare('SELECT project FROM desks').all();
      if (paid) assertPilotLedger(db, tenant, true);
      if (projects.length && projects.every(row => row.project === tenantDeskKey(tenant,
          String(row.project).slice(tenant.length + 1)))) return paid;
    } finally { db.close(); }
  } catch { /* Missing files and invalid schemas must leave the pilot closed. */ }
  throw new Error('YX_DESK_TENANT_MODE 试点库为空、不可用或租户不符');
}

export function openDesk(path: string, tenantMode = false, paidPilot = false) {
  const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');
  const db = new DatabaseSync(path);
  if (tenantMode && !paidPilot && db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name <> 'desks' LIMIT 1").get()) {
    db.close();
    throw new Error('YX_DESK_TENANT_MODE 不能使用其他业务数据库');
  }
  db.exec('PRAGMA busy_timeout = 3000');
  if (!paidPilot) db.exec(deskSchema);
  // Pilot files contain unscoped project IDs. Never attribute them to the first reader.
  if (db.prepare("SELECT 1 FROM desks WHERE (project GLOB 't_*:p_*') <> ? LIMIT 1").get(Number(tenantMode))) {
    db.close();
    throw new Error('设计台数据归属格式不匹配，请核对 YX_DESK_TENANT_MODE 与独立数据库路径');
  }
  const read = db.prepare('SELECT revision, updatedAt, state FROM desks WHERE project=?');
  const stamp = db.prepare('SELECT updatedAt FROM desks WHERE project=?');
  const insert = db.prepare('INSERT INTO desks VALUES (?,1,?,?) ON CONFLICT(project) DO NOTHING');
  const update = db.prepare('UPDATE desks SET revision=revision+1, updatedAt=?, state=? WHERE project=? AND revision=?');
  const active = db.prepare(`SELECT project FROM desks WHERE EXISTS (
    SELECT 1 FROM json_each(state,'$.jobs') WHERE json_extract(value,'$.status') IN ('queued','dispatched','processing')
  )`);
  return {
    paidDb: () => db,
    activeProjects: () => active.all().map(row=>String(row.project)),
    close: () => db.close(),
    transaction<T>(work: () => T): T {
      db.exec('BEGIN IMMEDIATE');
      try {
        const result=work();
        db.exec('COMMIT');
        return result;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    updatedAt: (id: string) => (stamp.get(id)?.updatedAt as number | undefined) ?? null,
    load(id: string): Snapshot {
      const row = read.get(id);
      if (!row) return { revision: 0, updatedAt: null, state: {} };
      return { revision: Number(row.revision), updatedAt: Number(row.updatedAt), state: JSON.parse(String(row.state)) };
    },
    save(id: string, previous: Snapshot, now: number): Snapshot {
      const encoded = JSON.stringify(previous.state);
      const result = previous.revision === 0
        ? insert.run(id, now, encoded)
        : update.run(now, encoded, id, previous.revision);
      if (!result.changes) conflict();
      return { revision: previous.revision + 1, updatedAt: now, state: previous.state };
    },
  };
}
