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

export function openDesk(path: string) {
  const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');
  const db = new DatabaseSync(path);
  db.exec(`PRAGMA busy_timeout = 3000;
    CREATE TABLE IF NOT EXISTS desks (
      project TEXT PRIMARY KEY, revision INTEGER NOT NULL, updatedAt INTEGER NOT NULL, state TEXT NOT NULL
    ) STRICT`);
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
