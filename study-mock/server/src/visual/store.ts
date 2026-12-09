/**
 * 项目视觉规范与项目主视觉的存储，和策划文档同样的双驱动：
 *   JsonlVisualStore     — data/visual.jsonl，每次写入追加一行，启动时回放（最后一行为准）
 *   PostgresVisualStore  — project_visual 表（迁移 016），spec / hero 各存一列 JSONB
 *
 * 规范是版本化的：saveSpec 是「比较并写入」，只有库里的版本等于 expectedRevision 才写，
 * 否则返回 false（调用方回 409），旧结果不会覆盖新编辑。
 * 主视觉不参与规范的版本号：换主视觉不会让别的物料变成「按旧规范生成」。
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { PgPool } from '../db/pool.ts';
import type { VisualDoc, VisualHero, VisualSpec } from './model.ts';

export interface VisualStore {
  get(projectId: string): Promise<VisualDoc>;
  /** 写入成功返回 true；版本已被别人推进返回 false（调用方回 409）。 */
  saveSpec(spec: VisualSpec, expectedRevision: number): Promise<boolean>;
  saveHero(projectId: string, tenantId: string | null, hero: VisualHero | null): Promise<void>;
  delete(projectId: string): Promise<void>;
}

interface Line {
  /** put = 压缩重写时的一行完整快照；spec / hero = 增量写入。 */
  kind: 'put' | 'spec' | 'hero' | 'delete';
  projectId: string;
  spec?: VisualSpec | null;
  hero?: VisualHero | null;
}

export class JsonlVisualStore implements VisualStore {
  private readonly filePath: string;
  private docs = new Map<string, VisualDoc>();
  private lines = 0;

  constructor(filePath: string) {
    this.filePath = filePath;
    mkdirSync(dirname(filePath), { recursive: true });
    if (existsSync(filePath)) {
      for (const raw of readFileSync(filePath, 'utf8').split('\n')) {
        if (!raw.trim()) continue;
        let line: Line;
        try { line = JSON.parse(raw) as Line; } catch { continue; } // 进程被杀时最后一行可能只写了一半，跳过它。
        this.lines += 1;
        const doc = this.docs.get(line.projectId) ?? { spec: null, hero: null };
        if (line.kind === 'delete') this.docs.delete(line.projectId);
        else {
          if (line.kind === 'put' || line.kind === 'spec') doc.spec = line.spec ?? null;
          if (line.kind === 'put' || line.kind === 'hero') doc.hero = line.hero ?? null;
          this.docs.set(line.projectId, doc);
        }
      }
      this.compactIfNeeded();
    }
  }

  /** 每次编辑都追加一行，文件会变长；行数远多于项目数时重写成每个项目一行。 */
  private compactIfNeeded(): void {
    if (this.lines <= Math.max(200, this.docs.size * 20)) return;
    const tmp = `${this.filePath}.tmp`;
    writeFileSync(tmp, [...this.docs.entries()].map(([projectId, doc]) => JSON.stringify({ kind: 'put', projectId, spec: doc.spec, hero: doc.hero })).join('\n') + (this.docs.size ? '\n' : ''));
    renameSync(tmp, this.filePath);
    this.lines = this.docs.size;
  }

  private append(line: Line): void {
    appendFileSync(this.filePath, `${JSON.stringify(line)}\n`);
    this.lines += 1;
    this.compactIfNeeded();
  }

  async get(projectId: string): Promise<VisualDoc> {
    const doc = this.docs.get(projectId);
    return doc ? structuredClone(doc) : { spec: null, hero: null };
  }

  async saveSpec(spec: VisualSpec, expectedRevision: number): Promise<boolean> {
    const current = this.docs.get(spec.projectId)?.spec?.revision ?? 0;
    if (current !== expectedRevision) return false;
    const doc = this.docs.get(spec.projectId) ?? { spec: null, hero: null };
    doc.spec = structuredClone(spec);
    this.docs.set(spec.projectId, doc);
    this.append({ kind: 'spec', projectId: spec.projectId, spec: doc.spec });
    return true;
  }

  async saveHero(projectId: string, _tenantId: string | null, hero: VisualHero | null): Promise<void> {
    const doc = this.docs.get(projectId) ?? { spec: null, hero: null };
    doc.hero = hero ? structuredClone(hero) : null;
    this.docs.set(projectId, doc);
    this.append({ kind: 'hero', projectId, hero: doc.hero });
  }

  async delete(projectId: string): Promise<void> {
    if (!this.docs.has(projectId)) return;
    this.docs.delete(projectId);
    this.append({ kind: 'delete', projectId });
  }
}

export class PostgresVisualStore implements VisualStore {
  private readonly pool: PgPool;

  constructor(pool: PgPool) {
    this.pool = pool;
  }

  async get(projectId: string): Promise<VisualDoc> {
    const { rows } = await this.pool.query<{ spec: VisualSpec | null; hero: VisualHero | null }>(
      'SELECT spec, hero FROM project_visual WHERE project_id = $1',
      [projectId],
    );
    return { spec: rows[0]?.spec ?? null, hero: rows[0]?.hero ?? null };
  }

  async saveSpec(spec: VisualSpec, expectedRevision: number): Promise<boolean> {
    const json = JSON.stringify(spec);
    if (expectedRevision === 0) {
      const result = await this.pool.query(
        `INSERT INTO project_visual (project_id, tenant_id, spec_revision, spec, updated_at) VALUES ($1, $2, $3, $4::jsonb, now())
         ON CONFLICT (project_id) DO NOTHING`,
        [spec.projectId, spec.tenantId, spec.revision, json],
      );
      return result.rowCount === 1;
    }
    const result = await this.pool.query(
      `UPDATE project_visual SET tenant_id = $2, spec_revision = $3, spec = $4::jsonb, updated_at = now()
       WHERE project_id = $1 AND spec_revision = $5`,
      [spec.projectId, spec.tenantId, spec.revision, json, expectedRevision],
    );
    return result.rowCount === 1;
  }

  async saveHero(projectId: string, tenantId: string | null, hero: VisualHero | null): Promise<void> {
    await this.pool.query(
      `INSERT INTO project_visual (project_id, tenant_id, spec_revision, spec, hero, updated_at) VALUES ($1, $2, 0, NULL, $3::jsonb, now())
       ON CONFLICT (project_id) DO UPDATE SET tenant_id = EXCLUDED.tenant_id, hero = EXCLUDED.hero, updated_at = now()`,
      [projectId, tenantId, hero ? JSON.stringify(hero) : null],
    );
  }

  async delete(projectId: string): Promise<void> {
    await this.pool.query('DELETE FROM project_visual WHERE project_id = $1', [projectId]);
  }
}
