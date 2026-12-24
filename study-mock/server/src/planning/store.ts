import type { SuggestionDecision } from './course-suggestions.ts';
import { fileDrafts, postgresDrafts, type CourseDraftStore, type AcceptedSuggestion, type DraftScope, type EditableCourse } from './course-draft-store.ts';
/**
 * 策划文档存储，和项目存储同样的双驱动：
 *   JsonlPlanningStore     — data/planning.jsonl，每次写入追加一行完整文档，启动时回放（最后一行为准）
 *   PostgresPlanningStore  — project_planning 表（迁移 014），doc 存 JSONB
 *
 * save 是「比较并写入」：只有库里的版本等于 expectedRevision 时才写，否则返回 false。
 */
import { appendFileSync, existsSync, mkdirSync, openSync, closeSync, readSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import type { PgPool } from '../db/pool.ts';
import type { PlanningDoc } from './model.ts';

type Revision = Pick<PlanningDoc, 'revision' | 'updatedBy' | 'updatedAt'>;

export interface CourseReceipt {
  batch: string;
  scope: string;
  owner: string;
  actor: 'agent';
  digest: string;
  expectedRevision: number;
  savedRevision: number;
  savedAt: number;
}

export type DraftDecision = SuggestionDecision | { key: DraftScope; before: EditableCourse; after: null };

export interface PlanningStore {
  readonly drafts: CourseDraftStore;
  courseReceipt(projectId: string, batch: string): Promise<CourseReceipt | null>;
  history(projectId: string): Promise<Revision[]>;
  snapshot(projectId: string, revision: number): Promise<PlanningDoc | null>;
  get(projectId: string): Promise<PlanningDoc | null>;
  /** 写入成功返回 true；版本已被别人推进返回 false（调用方回 409）。 */
  save(doc: PlanningDoc, expectedRevision: number, receipt?: CourseReceipt, decision?: DraftDecision): Promise<boolean>;
  delete(projectId: string): Promise<void>;
  /** 某个租户的全部策划文档；tenantId = null 取非租户模式下的文档（调用方再按项目可见性过滤）。 */
  listByTenant(tenantId: string | null): Promise<PlanningDoc[]>;
}

interface Line { kind: 'put' | 'delete'; projectId: string; doc?: PlanningDoc; receipt?: CourseReceipt; accepted?: AcceptedSuggestion }

export class JsonlPlanningStore implements PlanningStore {
  readonly drafts: CourseDraftStore;
  private readonly filePath: string;
  private docs = new Map<string, PlanningDoc>();
  private accepted = new Map<string, Map<string, AcceptedSuggestion>>();
  private receipts = new Map<string, Map<string, CourseReceipt>>();

  async courseReceipt(projectId: string, batch: string) {
    return this.receipts.get(projectId)?.get(batch) ?? null;
  }

  private positions = new Map<string, Map<number, Revision & { offset: number; length: number }>>();

  constructor(filePath: string) {
    this.filePath = filePath;
    this.drafts = fileDrafts(filePath, (projectId, version) => this.accepted.get(projectId)?.get(version));
    mkdirSync(dirname(filePath), { recursive: true });
    if (!existsSync(filePath)) return;
    // Index byte offsets rather than retaining every document in memory.
    const fd = openSync(filePath, 'r');
    const chunk = Buffer.alloc(256 * 1024);
    let tail = Buffer.alloc(0), offset = 0;
    const accept = (bytes: Buffer) => {
      if (!bytes.length) return;
      let line: Line;
      try { line = JSON.parse(bytes.toString('utf8')); } catch { return; }
      this.index(line, offset, bytes.length);
    };
    try {
      for (;;) {
        const n = readSync(fd, chunk, 0, chunk.length, null);
        if (!n) break;
        const data = Buffer.concat([tail, chunk.subarray(0, n)]);
        let start = 0;
        for (let end = data.indexOf(10); end !== -1; end = data.indexOf(10, start)) {
          accept(data.subarray(start, end));
          offset += end - start + 1;
          start = end + 1;
        }
        tail = Buffer.from(data.subarray(start));
      }
      if (tail.length) {
        // Keep an interrupted tail separate from the next append.
        accept(tail);
        appendFileSync(filePath, '\n');
      }
    } finally { closeSync(fd); }
  }

  private index(line: Line, offset: number, length: number) {
    if (line.kind === 'delete') {
      this.docs.delete(line.projectId);
      this.positions.delete(line.projectId);
      this.receipts.delete(line.projectId);
      this.accepted.delete(line.projectId);
    } else if (line.doc) {
      this.docs.set(line.projectId, line.doc);
      if (line.accepted) {
        const index = this.accepted.get(line.projectId) ?? new Map<string, AcceptedSuggestion>();
        index.set(line.accepted.version, line.accepted);
        this.accepted.set(line.projectId, index);
      }
      if (line.receipt?.savedRevision === line.doc.revision && line.receipt) {
        const receipts = this.receipts.get(line.projectId) ?? new Map<string, CourseReceipt>();
        receipts.set(line.receipt.batch, line.receipt);
        this.receipts.set(line.projectId, receipts);
      }
      const { revision, updatedBy, updatedAt } = line.doc;
      const index = this.positions.get(line.projectId) ?? new Map();
      index.set(revision, { revision, updatedBy, updatedAt, offset, length });
      this.positions.set(line.projectId, index);
    }
  }

  private append(line: Line): void {
    const offset = existsSync(this.filePath) ? statSync(this.filePath).size : 0;
    const data = JSON.stringify(line);
    appendFileSync(this.filePath, data + '\n');
    this.index(line, offset, Buffer.byteLength(data));
  }

  async history(projectId: string) {
    return [...(this.positions.get(projectId)?.values() ?? [])].reverse()
      .map(({ revision, updatedAt, updatedBy }) => ({ revision, updatedAt, updatedBy }));
  }

  async snapshot(projectId: string, revision: number) {
    const entry = this.positions.get(projectId)?.get(revision);
    if (!entry) return null;
    const fd = openSync(this.filePath, 'r');
    try {
      const data = Buffer.alloc(entry.length);
      if (readSync(fd, data, 0, data.length, entry.offset) !== data.length) throw Error('Incomplete planning snapshot');
      const line: Line = JSON.parse(data.toString('utf8'));
      return line.doc?.revision === revision && line.doc.projectId === projectId ? line.doc : null;
    } finally { closeSync(fd); }
  }

  async get(projectId: string): Promise<PlanningDoc | null> {
    const doc = this.docs.get(projectId);
    return doc ? structuredClone(doc) : null;
  }

  async save(doc: PlanningDoc, expectedRevision: number, receipt?: CourseReceipt, decision?: DraftDecision): Promise<boolean> {
    const current = this.docs.get(doc.projectId)?.revision ?? 0;
    if (current !== expectedRevision) return false;
    const copy = structuredClone(doc);
    // 同一日志行只保留已采纳项的随机编号，避免把剩余草稿写入历史。
    const accepted = decision && { version: decision.before.version, next: decision.after?.version,
      ids: 'changes' in decision.before
        ? decision.before.changes.filter(c => !decision.after?.changes.some(d => d.id === c.id)).map(c => c.id)
        : [] };
    const append = () => this.append({ kind: 'put', projectId: doc.projectId, doc: copy, receipt, accepted });
    if (decision) return this.drafts.replace(decision.key, decision.before, decision.after, append);
    append();
    return true;
  }

  async listByTenant(tenantId: string | null): Promise<PlanningDoc[]> {
    return [...this.docs.values()].filter((doc) => (doc.tenantId ?? null) === tenantId).map((doc) => structuredClone(doc));
  }

  async delete(projectId: string): Promise<void> {
    await this.drafts.deleteProject(projectId);
    if (!this.docs.has(projectId)) return;
    this.append({ kind: 'delete', projectId });
  }
}

export class PostgresPlanningStore implements PlanningStore {
  readonly drafts: CourseDraftStore;
  private readonly pool: PgPool;

  async courseReceipt(projectId: string, batch: string) {
    const { rows } = await this.pool.query<{ receipt: CourseReceipt }>(
      'SELECT receipt FROM planning_course_receipts WHERE project_id = $1 AND batch = $2', [projectId, batch]);
    return rows[0]?.receipt ?? null;
  }

  constructor(pool: PgPool) {
    this.pool = pool;
    this.drafts = postgresDrafts(pool);
  }

  async history(projectId: string) {
    const { rows } = await this.pool.query<Revision>(
      `SELECT revision, (doc->>'updatedAt')::double precision AS "updatedAt", doc->>'updatedBy' AS "updatedBy"
       FROM project_planning_history WHERE project_id = $1 ORDER BY revision DESC`, [projectId]);
    return rows;
  }

  async snapshot(projectId: string, revision: number) {
    const { rows } = await this.pool.query<{ doc: PlanningDoc }>(
      'SELECT doc FROM project_planning_history WHERE project_id = $1 AND revision = $2', [projectId, revision]);
    return rows[0]?.doc ?? null;
  }

  async get(projectId: string): Promise<PlanningDoc | null> {
    const { rows } = await this.pool.query<{ doc: PlanningDoc }>('SELECT doc FROM project_planning WHERE project_id = $1', [projectId]);
    return rows[0]?.doc ?? null;
  }

  async save(doc: PlanningDoc, expectedRevision: number, receipt?: CourseReceipt, decision?: DraftDecision): Promise<boolean> {
    const values = [doc.projectId, doc.tenantId, doc.revision, JSON.stringify(doc)];
    const guard = decision ? ' WHERE EXISTS (SELECT 1 FROM pending)' : '';
    const write = expectedRevision === 0
      ? `INSERT INTO project_planning (project_id, tenant_id, revision, doc, updated_at) SELECT $1, $2, $3, $4::jsonb, now()${guard}
         ON CONFLICT (project_id) DO NOTHING`
      : `UPDATE project_planning SET revision = $3, doc = $4::jsonb, tenant_id = $2, updated_at = now() WHERE project_id = $1 AND revision = $5${decision ? ' AND EXISTS (SELECT 1 FROM pending)' : ''}`;
    if (expectedRevision !== 0) values.push(expectedRevision);
    if (decision) {
      const { key, before, after } = decision;
      const scope = values.push(key.scope), owner = values.push(key.owner);
      const task = values.push(before.taskId), version = values.push(before.version);
      const next = after ?? ('changes' in before ? { taskId: before.taskId, closed: true } : null);
      const finish = next ? `UPDATE course_drafts SET draft=$${values.push(JSON.stringify(next))}::jsonb` : 'DELETE FROM course_drafts';
      const result = await this.pool.query(
        `WITH locked AS (SELECT task_id, (draft->>'expiresAt')::bigint AS deadline FROM course_drafts WHERE project_id=$1 AND scope=$${scope} AND owner_id=$${owner}
          AND task_id=$${task} AND draft->>'version'=$${version} FOR UPDATE),
          pending AS (SELECT task_id FROM locked WHERE deadline > EXTRACT(EPOCH FROM clock_timestamp()) * 1000),
          saved AS (${write} RETURNING project_id)
          ${finish} WHERE task_id IN (SELECT task_id FROM pending) AND EXISTS (SELECT 1 FROM saved)`, values);
      return result.rowCount === 1;
    }
    // 同一个 SQL 语句，版本竞争失败时没有 RETURNING 行，回执也不落库。
    if (!receipt) return (await this.pool.query(write, values)).rowCount === 1;
    const batch = values.push(receipt.batch);
    const data = values.push(JSON.stringify(receipt));
    const result = await this.pool.query(
      `WITH saved AS (${write} RETURNING project_id)
       INSERT INTO planning_course_receipts(project_id, batch, receipt)
       SELECT project_id, $${batch}, $${data}::jsonb FROM saved`, values);
    return result.rowCount === 1;
  }

  async listByTenant(tenantId: string | null): Promise<PlanningDoc[]> {
    const { rows } = await this.pool.query<{ doc: PlanningDoc }>('SELECT doc FROM project_planning WHERE tenant_id IS NOT DISTINCT FROM $1', [tenantId]);
    return rows.map((row) => row.doc);
  }

  async delete(projectId: string): Promise<void> {
    await this.drafts.deleteProject(projectId);
    await this.pool.query('DELETE FROM project_planning WHERE project_id = $1', [projectId]);
  }
}
