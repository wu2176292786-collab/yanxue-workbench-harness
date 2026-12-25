import { existsSync, lstatSync, realpathSync } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { createRequire } from 'node:module';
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

// Check the migrated file before opening it for writes, including a missing or empty database.
export function assertMigratedPilot(path: string, tenant: string) {
  const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');
  try {
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      if (db.prepare('SELECT 1 FROM desks LIMIT 1').get() &&
          !db.prepare("SELECT 1 FROM desks WHERE project NOT GLOB ? LIMIT 1").get(tenant + ':p_*')) return;
    } finally { db.close(); }
  } catch { /* Missing files and invalid schemas must leave the pilot closed. */ }
  throw new Error('YX_DESK_TENANT_MODE 试点库为空、不可用或租户不符');
}

export function openDesk(path: string, tenantMode = false) {
  const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');
  const db = new DatabaseSync(path);
  if (tenantMode && db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name <> 'desks' LIMIT 1").get()) {
    db.close();
    throw new Error('YX_DESK_TENANT_MODE 不能使用其他业务数据库');
  }
  db.exec(`PRAGMA busy_timeout = 3000;
    CREATE TABLE IF NOT EXISTS desks (
      project TEXT PRIMARY KEY, revision INTEGER NOT NULL, updatedAt INTEGER NOT NULL, state TEXT NOT NULL
    ) STRICT`);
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
