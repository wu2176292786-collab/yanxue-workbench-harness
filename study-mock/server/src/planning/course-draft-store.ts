import { existsSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import type { PgPool } from '../db/pool.ts';

import type { CourseSuggestion } from './course-suggestions.ts';

export type CourseDraft = EditableCourse | CourseSuggestion;
export interface DraftRecipient { userId: string; updatedAt: number }
export interface EditableCourse {
  shares?: DraftRecipient[];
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
interface Deadline { projectId: string; scope: string; taskId: string; expiresAt: number; kind: 'course' | 'suggestion' }
export interface CourseDraftStore {
  due(owner: string, now: number, until: number): Promise<Deadline[]>;
  purgeExpired(now: number): Promise<void>;
  deleteProject(projectId: string): Promise<void>;
  shared(key: DraftScope, recipient: DraftRecipient): Promise<EditableCourse[]>;
  list(key: DraftScope): Promise<CourseDraft[]>;
  replace(key: DraftScope, before: CourseDraft | null, after: CourseDraft | null, onMatch?: () => void): Promise<boolean>;
}

export interface AcceptedSuggestion { version: string; next?: string; ids: string[] }

// 和 JSONL 项目一样用于单进程。同步比较后原子替换，避免把旧正文留在追加日志中。
export function fileDrafts(path: string,
  accepted: (projectId: string, version: string) => AcceptedSuggestion | undefined): CourseDraftStore {
  const filename = (key: Pick<DraftScope, 'projectId'>) => path + '.' + createHash('sha256').update(key.projectId).digest('hex') + '.drafts';
  type Row = DraftScope & { draft: CourseDraft };
  const read = (file: string): Row[] => existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : [];
  // 项目追加成功后可能来不及替换草稿。读取和比较版本时均回放已确认的采纳。
  function pending(file: string) {
    return read(file).filter(row => {
      if (!('changes' in row.draft)) return true;
      const draft = row.draft;
      for (;;) {
        const receipt = accepted(row.projectId, draft.version);
        if (!receipt) return true;
        if (!receipt.next) return false;
        draft.version = receipt.next;
        draft.changes = draft.changes.filter(c => !receipt.ids.includes(c.id));
      }
    });
  }
  function write(file: string, rows: Row[]) {
    if (!rows.length) return unlinkSync(file);
    const tmp = file + '.' + randomUUID();
    try {
      writeFileSync(tmp, JSON.stringify(rows), { mode: 0o600, flag: 'wx' });
      renameSync(tmp, file);
    } finally {
      if (existsSync(tmp)) unlinkSync(tmp);
    }
  }
  const matches = (row: Row, key: DraftScope) =>
    row.projectId === key.projectId && row.owner === key.owner && row.scope === key.scope;
  return {
    async due(owner, now, until) {
      const rows: Deadline[] = [];
      const prefix = basename(path) + '.';
      for (const entry of readdirSync(dirname(path), { withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.startsWith(prefix) || !/^[a-f0-9]{64}\.drafts$/.test(entry.name.slice(prefix.length))) continue;
        for (const row of pending(join(dirname(path), entry.name))) {
          const { taskId, expiresAt } = row.draft;
          if (row.owner === owner && expiresAt > now && expiresAt <= until)
            rows.push({ projectId: row.projectId, scope: row.scope, taskId, expiresAt, kind: 'changes' in row.draft ? 'suggestion' : 'course' });
        }
      }
      return rows;
    },
    async purgeExpired(now) {
      const dir = dirname(path);
      const prefix = basename(path) + '.';
      let failed = false;
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.startsWith(prefix)) continue;
        const suffix = entry.name.slice(prefix.length);
        if (!/^[a-f0-9]{64}\.drafts(?:\.[a-f0-9-]{36})?$/.test(suffix)) continue;
        const file = join(dir, entry.name);
        try {
          // 单进程同步写入，遗留的临时文件来自中断的替换，不用于恢复。
          if (!suffix.endsWith('.drafts')) { unlinkSync(file); continue; }
          const rows = read(file);
          const live = rows.filter(row => row.draft.expiresAt > now);
          if (live.length !== rows.length) write(file, live);
        } catch { failed = true; }
      }
      if (failed) throw new Error('部分课程草稿未能清理');
    },
    async deleteProject(projectId) {
      const file = filename({ projectId });
      if (existsSync(file)) unlinkSync(file);
    },
    async shared(key, recipient) {
      return read(filename(key)).filter(row => row.projectId === key.projectId && row.scope === key.scope)
        .map(row => row.draft).filter((d): d is EditableCourse => !('changes' in d) &&
          !!d.shares?.some(m => m.userId === recipient.userId && m.updatedAt === recipient.updatedAt));
    },
    async list(key) { return pending(filename(key)).filter(row => matches(row, key)).map(row => row.draft); },
    async replace(key, before, after, onMatch?: () => void) {
      const rows = pending(filename(key));
      if (before) {
        const i = rows.findIndex(row => matches(row, key) && row.draft.taskId === before.taskId && row.draft.version === before.version);
        if (i < 0) return false;
        rows.splice(i, 1);
      }
      if (after && rows.some(row => row.draft.taskId === after.taskId)) return false;
      if (after) rows.push({ ...key, draft: after });
      onMatch?.();
      write(filename(key), rows);
      return true;
    },
  };
}

export function postgresDrafts(pool: PgPool): CourseDraftStore {
  const where = 'project_id=$1 AND scope=$2 AND owner_id=$3';
  const args = (key: DraftScope) => [key.projectId, key.scope, key.owner];
  return {
    async due(owner, now, until) {
      const { rows } = await pool.query<Deadline>(
        `SELECT project_id AS "projectId", scope, task_id AS "taskId", (draft->>'expiresAt')::float8 AS "expiresAt",
           CASE WHEN draft ? 'changes' THEN 'suggestion' ELSE 'course' END AS kind FROM course_drafts
         WHERE owner_id=$1 AND (draft->>'expiresAt')::bigint > $2 AND (draft->>'expiresAt')::bigint <= $3`,
        [owner, now, until]);
      return rows;
    },
    async purgeExpired(now) {
      // 在同一条 DELETE 中按当前版本的期限判断，并发续编后 PostgreSQL 会重查条件。
      await pool.query("DELETE FROM course_drafts WHERE (draft->>'expiresAt')::bigint <= $1", [now]);
    },
    async deleteProject(projectId) {
      await pool.query('DELETE FROM course_drafts WHERE project_id=$1', [projectId]);
    },
    async shared(key, recipient) {
      const { rows } = await pool.query<{ draft: EditableCourse }>(
        "SELECT draft FROM course_drafts WHERE project_id=$1 AND scope=$2 AND NOT (draft ? 'changes') AND draft @> $3::jsonb",
        [key.projectId, key.scope, JSON.stringify({ shares: [recipient] })]);
      return rows.map(row => row.draft);
    },
    async list(key) {
      const { rows } = await pool.query<{ draft: CourseDraft }>('SELECT draft FROM course_drafts WHERE ' + where, args(key));
      return rows.map(row => row.draft);
    },
    async replace(key, before, after) {
      if (!before && after) {
        const result = await pool.query('INSERT INTO course_drafts(project_id,scope,owner_id,task_id,draft) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING',
          [...args(key), after.taskId, JSON.stringify(after)]);
        return result.rowCount === 1;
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
