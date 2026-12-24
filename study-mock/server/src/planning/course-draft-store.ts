import { existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import type { PgPool } from '../db/pool.ts';

export interface CourseDraft {
  taskId: string;
  version: string;
  baseRevision: number;
  day: number;
  itemId: string | null;
  original: Record<string, string>;
  values: Record<string, string>;
  editedAt: number;
  expiresAt: number;
}
export interface DraftScope { projectId: string; scope: string; owner: string }
export interface CourseDraftStore {
  deleteProject(projectId: string): Promise<void>;
  list(key: DraftScope): Promise<CourseDraft[]>;
  replace(key: DraftScope, before: CourseDraft | null, after: CourseDraft | null): Promise<boolean>;
}

// 和 JSONL 项目一样用于单进程。同步比较后原子替换，避免把旧正文留在追加日志中。
export function fileDrafts(path: string): CourseDraftStore {
  const filename = (key: Pick<DraftScope, 'projectId'>) => path + '.' + createHash('sha256').update(key.projectId).digest('hex') + '.drafts';
  type Row = DraftScope & { draft: CourseDraft };
  const read = (key: DraftScope): Row[] => existsSync(filename(key)) ? JSON.parse(readFileSync(filename(key), 'utf8')) : [];
  const matches = (row: Row, key: DraftScope) =>
    row.projectId === key.projectId && row.owner === key.owner && row.scope === key.scope;
  return {
    async deleteProject(projectId) {
      const file = filename({ projectId });
      if (existsSync(file)) unlinkSync(file);
    },
    async list(key) { return read(key).filter(row => matches(row, key)).map(row => row.draft); },
    async replace(key, before, after) {
      const rows = read(key);
      if (before) {
        const i = rows.findIndex(row => matches(row, key) && row.draft.taskId === before.taskId && row.draft.version === before.version);
        if (i < 0) return false;
        rows.splice(i, 1);
      }
      if (after) rows.push({ ...key, draft: after });
      const file = filename(key);
      if (rows.length) {
        const tmp = file + '.' + randomUUID();
        writeFileSync(tmp, JSON.stringify(rows), { mode: 0o600 });
        renameSync(tmp, file);
      } else unlinkSync(file);
      return true;
    },
  };
}

export function postgresDrafts(pool: PgPool): CourseDraftStore {
  const where = 'project_id=$1 AND scope=$2 AND owner_id=$3';
  const args = (key: DraftScope) => [key.projectId, key.scope, key.owner];
  return {
    async deleteProject(projectId) {
      await pool.query('DELETE FROM course_drafts WHERE project_id=$1', [projectId]);
    },
    async list(key) {
      const { rows } = await pool.query<{ draft: CourseDraft }>('SELECT draft FROM course_drafts WHERE ' + where, args(key));
      return rows.map(row => row.draft);
    },
    async replace(key, before, after) {
      if (!before && after) {
        await pool.query('INSERT INTO course_drafts(project_id,scope,owner_id,task_id,draft) VALUES ($1,$2,$3,$4,$5)',
          [...args(key), after.taskId, JSON.stringify(after)]);
        return true;
      }
      if (!before) return false;
      const condition = where + " AND task_id=$4 AND draft->>'version'=$5";
      const params = [...args(key), before.taskId, before.version];
      const result = after
        ? await pool.query('UPDATE course_drafts SET draft=$6 WHERE ' + condition, [...params, JSON.stringify(after)])
        : await pool.query('DELETE FROM course_drafts WHERE ' + condition, params);
      return result.rowCount === 1;
    },
  };
}
