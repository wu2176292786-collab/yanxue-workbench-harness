/**
 * 策划文档存储，和项目存储同样的双驱动：
 *   JsonlPlanningStore     — data/planning.jsonl，每次写入追加一行完整文档，启动时回放（最后一行为准）
 *   PostgresPlanningStore  — project_planning 表（迁移 014），doc 存 JSONB
 *
 * save 是「比较并写入」：只有库里的版本等于 expectedRevision 时才写，否则返回 false。
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { PgPool } from '../db/pool.ts';
import type { PlanningDoc } from './model.ts';

export interface PlanningStore {
  get(projectId: string): Promise<PlanningDoc | null>;
  /** 写入成功返回 true；版本已被别人推进返回 false（调用方回 409）。 */
  save(doc: PlanningDoc, expectedRevision: number): Promise<boolean>;
  delete(projectId: string): Promise<void>;
  /** 某个租户的全部策划文档；tenantId = null 取非租户模式下的文档（调用方再按项目可见性过滤）。 */
  listByTenant(tenantId: string | null): Promise<PlanningDoc[]>;
}

interface Line { kind: 'put' | 'delete'; projectId: string; doc?: PlanningDoc }

export class JsonlPlanningStore implements PlanningStore {
  private readonly filePath: string;
  private docs = new Map<string, PlanningDoc>();
  private lines = 0;

  constructor(filePath: string) {
    this.filePath = filePath;
    mkdirSync(dirname(filePath), { recursive: true });
    if (existsSync(filePath)) {
      for (const raw of readFileSync(filePath, 'utf8').split('\n')) {
        if (!raw.trim()) continue;
        let line: Line;
        try { line = JSON.parse(raw) as Line; } catch { continue; } // 进程被杀时最后一行可能只写了一半，跳过它，前面的版本仍然有效。
        this.lines += 1;
        if (line.kind === 'delete') this.docs.delete(line.projectId);
        else if (line.doc) this.docs.set(line.projectId, line.doc);
      }
      this.compactIfNeeded();
    }
  }

  /** 每次编辑都追加整份文档，文件会变长；行数远多于文档数时重写成每个项目一行。 */
  private compactIfNeeded(): void {
    if (this.lines <= Math.max(200, this.docs.size * 20)) return;
    const tmp = `${this.filePath}.tmp`;
    writeFileSync(tmp, [...this.docs.values()].map((doc) => JSON.stringify({ kind: 'put', projectId: doc.projectId, doc })).join('\n') + (this.docs.size ? '\n' : ''));
    renameSync(tmp, this.filePath);
    this.lines = this.docs.size;
  }

  private append(line: Line): void {
    appendFileSync(this.filePath, `${JSON.stringify(line)}\n`);
    this.lines += 1;
    this.compactIfNeeded();
  }

  async get(projectId: string): Promise<PlanningDoc | null> {
    const doc = this.docs.get(projectId);
    return doc ? structuredClone(doc) : null;
  }

  async save(doc: PlanningDoc, expectedRevision: number): Promise<boolean> {
    const current = this.docs.get(doc.projectId)?.revision ?? 0;
    if (current !== expectedRevision) return false;
    const copy = structuredClone(doc);
    this.append({ kind: 'put', projectId: doc.projectId, doc: copy });
    this.docs.set(doc.projectId, copy);
    return true;
  }

  async listByTenant(tenantId: string | null): Promise<PlanningDoc[]> {
    return [...this.docs.values()].filter((doc) => (doc.tenantId ?? null) === tenantId).map((doc) => structuredClone(doc));
  }

  async delete(projectId: string): Promise<void> {
    if (!this.docs.has(projectId)) return;
    this.docs.delete(projectId);
    this.append({ kind: 'delete', projectId });
  }
}

export class PostgresPlanningStore implements PlanningStore {
  private readonly pool: PgPool;

  constructor(pool: PgPool) {
    this.pool = pool;
  }

  async get(projectId: string): Promise<PlanningDoc | null> {
    const { rows } = await this.pool.query<{ doc: PlanningDoc }>('SELECT doc FROM project_planning WHERE project_id = $1', [projectId]);
    return rows[0]?.doc ?? null;
  }

  async save(doc: PlanningDoc, expectedRevision: number): Promise<boolean> {
    const json = JSON.stringify(doc);
    if (expectedRevision === 0) {
      const result = await this.pool.query(
        `INSERT INTO project_planning (project_id, tenant_id, revision, doc, updated_at) VALUES ($1, $2, $3, $4::jsonb, now())
         ON CONFLICT (project_id) DO NOTHING`,
        [doc.projectId, doc.tenantId, doc.revision, json],
      );
      return result.rowCount === 1;
    }
    const result = await this.pool.query(
      `UPDATE project_planning SET revision = $3, doc = $4::jsonb, tenant_id = $2, updated_at = now() WHERE project_id = $1 AND revision = $5`,
      [doc.projectId, doc.tenantId, doc.revision, json, expectedRevision],
    );
    return result.rowCount === 1;
  }

  async listByTenant(tenantId: string | null): Promise<PlanningDoc[]> {
    const { rows } = await this.pool.query<{ doc: PlanningDoc }>('SELECT doc FROM project_planning WHERE tenant_id IS NOT DISTINCT FROM $1', [tenantId]);
    return rows.map((row) => row.doc);
  }

  async delete(projectId: string): Promise<void> {
    await this.pool.query('DELETE FROM project_planning WHERE project_id = $1', [projectId]);
  }
}
