/**
 * Project persistence — same dual-driver split as tasks/suites:
 *   JsonlProjectStore     — append-only data/projects.jsonl, dev/small deploys
 *   PostgresProjectStore  — projects/project_materials tables (migration 004)
 *
 * Material rows live inside the project record in JSONL mode (small data);
 * in PG mode they use their own table but the store assembles the same
 * record-with-materials shape so route logic is driver-agnostic.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import type { PgPool } from '../db/pool.ts';

export type ProjectStatus = 'active' | 'archived';
export type MaterialRowStatus = 'pending' | 'generating' | 'done' | 'failed';

export interface MaterialRow {
  id: string;
  materialId: string;
  quantity: number;
  specs: Record<string, unknown>;
  /** Stored authoring status; the API derives live state from the task — see projects/index.ts. */
  status: MaterialRowStatus;
  taskId: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface ProjectRecord {
  projectId: string;
  userId: string | null;
  /** Owning workspace; null = personal/legacy data (visibility stays by userId). */
  workspaceId: string | null;
  /** Anonymous browser key captured at create time; used once for login adoption. */
  anonKey?: string | null;
  name: string;
  school: string | null;
  theme: string | null;
  activityDate: string | null;
  location: string | null;
  audience: string | null;
  headcount: number | null;
  courses: string[];
  logoUploadId: string | null;
  brandColor: string | null;
  extra: Record<string, unknown>;
  status: ProjectStatus;
  createdAt: number;
  updatedAt: number;
}

export function newProjectId(): string {
  return `p_${randomUUID().replace(/-/g, '').slice(0, 20)}`;
}

export function newMaterialRowId(): string {
  return `pm_${randomUUID().replace(/-/g, '').slice(0, 18)}`;
}

export interface ProjectStore {
  init?(): Promise<void>;
  /** Create a project; optional rows make duplicate/import atomic on stores that can transact. */
  createProject(record: ProjectRecord, materials?: MaterialRow[]): Promise<void>;
  patchProject(projectId: string, patch: Partial<ProjectRecord>): Promise<void>;
  /**
   * Atomically claim an ownerless project for `userId`. Returns false when the
   * project no longer exists or already has an owner (lost race / not eligible).
   */
  adoptProject(projectId: string, userId: string): Promise<boolean>;
  getProject(projectId: string): Promise<ProjectRecord | null>;
  listProjects(opts?: {
    limit?: number;
    offset?: number;
    userId?: string | null;
    status?: ProjectStatus;
    /** Workspaces the viewer belongs to: their projects are visible too. */
    workspaceIds?: string[];
  }): Promise<{ projects: ProjectRecord[]; total: number }>;
  /** Move the user's legacy (workspaceId=null) rows into a workspace. Returns rows moved. */
  assignWorkspaceForUser(userId: string, workspaceId: string): Promise<number>;
  /** Claim anonymous rows created with this anonKey. Returns rows claimed. */
  adoptAnonymous(anonKey: string, userId: string, workspaceId: string): Promise<number>;
  /** Count projects owned by a workspace. */
  countWorkspace(workspaceId: string): Promise<number>;
  addMaterials(projectId: string, rows: MaterialRow[]): Promise<void>;
  patchMaterial(projectId: string, rowId: string, patch: Partial<Pick<MaterialRow, 'quantity' | 'specs' | 'status' | 'taskId'>>): Promise<void>;
  deleteMaterial(projectId: string, rowId: string): Promise<void>;
  listMaterials(projectId: string): Promise<MaterialRow[]>;
  /**
   * Delete a project and all of its material rows. Linked generation tasks are
   * ordinary tasks and deliberately survive — only the project-layer bookkeeping
   * goes away. Deleting a missing id is a no-op at the store level; the route
   * turns that into a 404 via its ownership-scoped lookup.
   */
  deleteProject(projectId: string): Promise<void>;
}

function normalizeProject(p: ProjectRecord): ProjectRecord {
  return structuredClone(p);
}

// ---------------------------------------------------------------- jsonl

interface ProjectEvent {
  kind: 'create' | 'patch' | 'delete';
  projectId: string;
  at: number;
  record?: ProjectRecord;
  materials?: MaterialRow[];
  patch?: Partial<ProjectRecord>;
  materialPatch?: { rowId: string; patch: Partial<MaterialRow> };
  materialDelete?: { rowId: string };
}

export class JsonlProjectStore implements ProjectStore {
  private readonly filePath: string;
  private projects = new Map<string, ProjectRecord>();
  private materials = new Map<string, MaterialRow[]>();
  private order: string[] = [];

  constructor(filePath: string) {
    this.filePath = filePath;
    mkdirSync(filePath.slice(0, filePath.lastIndexOf('/')) || '.', { recursive: true });
    this.replay();
  }

  private replay(): void {
    if (!existsSync(this.filePath)) return;
    for (const line of readFileSync(this.filePath, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try {
        this.apply(JSON.parse(line) as ProjectEvent);
      } catch {
        /* tolerate a torn tail line */
      }
    }
  }

  private apply(event: ProjectEvent): void {
    if (event.kind === 'delete') {
      // Old events for this project may still exist earlier in the log; drop
      // the derived state and let a later create (same id) rebuild it.
      this.projects.delete(event.projectId);
      this.materials.delete(event.projectId);
      this.order = this.order.filter((id) => id !== event.projectId);
      return;
    }
    if (event.kind === 'create' && event.record) {
      if (!this.projects.has(event.projectId)) this.order.push(event.projectId);
      this.projects.set(event.projectId, structuredClone(event.record));
      this.materials.set(event.projectId, structuredClone(event.materials ?? []));
      return;
    }
    if (event.kind === 'patch') {
      const rec = this.projects.get(event.projectId);
      if (!rec) return;
      if (event.patch) Object.assign(rec, structuredClone(event.patch));
      if (event.materials) {
        const rows = this.materials.get(event.projectId) ?? [];
        rows.push(...structuredClone(event.materials));
        this.materials.set(event.projectId, rows);
      }
      if (event.materialPatch) {
        const rows = this.materials.get(event.projectId) ?? [];
        const row = rows.find((r) => r.id === event.materialPatch!.rowId);
        if (row) Object.assign(row, structuredClone(event.materialPatch.patch));
      }
      if (event.materialDelete) {
        const rows = this.materials.get(event.projectId) ?? [];
        this.materials.set(
          event.projectId,
          rows.filter((r) => r.id !== event.materialDelete!.rowId),
        );
      }
    }
  }

  private append(event: ProjectEvent): void {
    appendFileSync(this.filePath, JSON.stringify(event) + '\n');
    this.apply(event);
  }

  async createProject(record: ProjectRecord, materials: MaterialRow[] = []): Promise<void> {
    this.append({ kind: 'create', projectId: record.projectId, at: record.createdAt, record, materials });
  }

  async patchProject(projectId: string, patch: Partial<ProjectRecord>): Promise<void> {
    this.append({ kind: 'patch', projectId, at: Date.now(), patch });
  }

  async adoptProject(projectId: string, userId: string): Promise<boolean> {
    // Check + append are synchronous, so two in-process callers cannot both
    // observe `userId === null` before either write lands.
    const rec = this.projects.get(projectId);
    if (!rec || rec.userId !== null) return false;
    const now = Date.now();
    this.append({ kind: 'patch', projectId, at: now, patch: { userId, updatedAt: now } });
    return true;
  }

  async getProject(projectId: string): Promise<ProjectRecord | null> {
    const rec = this.projects.get(projectId);
    return rec ? normalizeProject(rec) : null;
  }

  async listProjects(
    opts: {
      limit?: number;
      offset?: number;
      userId?: string | null;
      status?: ProjectStatus;
      workspaceIds?: string[];
    } = {},
  ): Promise<{ projects: ProjectRecord[]; total: number }> {
    const limit = Math.min(opts.limit ?? 50, 100);
    const offset = opts.offset ?? 0;
    let ids = [...this.order].reverse();
    if (opts.userId !== undefined && opts.userId !== null) {
      const userId = opts.userId;
      const workspaceIds = new Set(opts.workspaceIds ?? []);
      ids = ids.filter((id) => {
        const rec = this.projects.get(id);
        return !!rec && (rec.userId === userId || (!!rec.workspaceId && workspaceIds.has(rec.workspaceId)));
      });
    }
    if (opts.status) {
      ids = ids.filter((id) => this.projects.get(id)?.status === opts.status);
    }
    return {
      projects: ids.slice(offset, offset + limit).map((id) => normalizeProject(this.projects.get(id)!)),
      total: ids.length,
    };
  }

  async addMaterials(projectId: string, rows: MaterialRow[]): Promise<void> {
    this.append({ kind: 'patch', projectId, at: Date.now(), materials: rows });
  }

  async patchMaterial(
    projectId: string,
    rowId: string,
    patch: Partial<Pick<MaterialRow, 'quantity' | 'specs' | 'status' | 'taskId'>>,
  ): Promise<void> {
    this.append({ kind: 'patch', projectId, at: Date.now(), materialPatch: { rowId, patch: patch as Partial<MaterialRow> } });
  }

  async deleteMaterial(projectId: string, rowId: string): Promise<void> {
    this.append({ kind: 'patch', projectId, at: Date.now(), materialDelete: { rowId } });
  }

  async listMaterials(projectId: string): Promise<MaterialRow[]> {
    return structuredClone(this.materials.get(projectId) ?? []);
  }

  async assignWorkspaceForUser(userId: string, workspaceId: string): Promise<number> {
    const now = Date.now();
    let moved = 0;
    for (const [id, rec] of this.projects) {
      if (rec.userId === userId && !rec.workspaceId) {
        this.append({ kind: 'patch', projectId: id, at: now, patch: { workspaceId, updatedAt: now } });
        moved += 1;
      }
    }
    return moved;
  }

  async adoptAnonymous(anonKey: string, userId: string, workspaceId: string): Promise<number> {
    const now = Date.now();
    let moved = 0;
    for (const [id, rec] of this.projects) {
      if (!rec.userId && rec.anonKey === anonKey) {
        this.append({ kind: 'patch', projectId: id, at: now, patch: { userId, workspaceId, updatedAt: now } });
        moved += 1;
      }
    }
    return moved;
  }

  async countWorkspace(workspaceId: string): Promise<number> {
    let count = 0;
    for (const rec of this.projects.values()) if (rec.workspaceId === workspaceId) count += 1;
    return count;
  }

  async deleteProject(projectId: string): Promise<void> {
    this.append({ kind: 'delete', projectId, at: Date.now() });
  }
}

// ---------------------------------------------------------------- postgres

interface PgProjectRow {
  id: string;
  user_id: string | null;
  workspace_id: string | null;
  anon_key: string | null;
  name: string;
  school: string | null;
  theme: string | null;
  activity_date: string | null;
  location: string | null;
  audience: string | null;
  headcount: number | null;
  courses: string[];
  logo_upload_id: string | null;
  brand_color: string | null;
  extra: Record<string, unknown>;
  status: ProjectStatus;
  created_at: Date;
  updated_at: Date;
}

function rowToProject(r: PgProjectRow): ProjectRecord {
  return {
    projectId: r.id,
    userId: r.user_id,
    workspaceId: r.workspace_id ?? null,
    anonKey: r.anon_key ?? null,
    name: r.name,
    school: r.school,
    theme: r.theme,
    activityDate: r.activity_date,
    location: r.location,
    audience: r.audience,
    headcount: r.headcount,
    courses: Array.isArray(r.courses) ? r.courses : [],
    logoUploadId: r.logo_upload_id,
    brandColor: r.brand_color,
    extra: r.extra ?? {},
    status: r.status,
    createdAt: new Date(r.created_at).getTime(),
    updatedAt: new Date(r.updated_at).getTime(),
  };
}

interface PgMaterialRow {
  id: string;
  project_id: string;
  material_id: string;
  quantity: number;
  specs: Record<string, unknown>;
  status: MaterialRowStatus;
  task_id: string | null;
  created_at: Date;
  updated_at: Date;
}

function rowToMaterial(r: PgMaterialRow): MaterialRow {
  return {
    id: r.id,
    materialId: r.material_id,
    quantity: r.quantity,
    specs: r.specs ?? {},
    status: r.status,
    taskId: r.task_id,
    createdAt: new Date(r.created_at).getTime(),
    updatedAt: new Date(r.updated_at).getTime(),
  };
}

export class PostgresProjectStore implements ProjectStore {
  private readonly pool: PgPool;

  constructor(pool: PgPool) {
    this.pool = pool;
  }

  async createProject(record: ProjectRecord, materials: MaterialRow[] = []): Promise<void> {
    const projectSql = `INSERT INTO projects (id, user_id, workspace_id, anon_key, name, school, theme, activity_date, location, audience, headcount, courses, logo_upload_id, brand_color, extra, status, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16, NOW(), NOW())`;
    const projectArgs: unknown[] = [
      record.projectId,
      record.userId,
      record.workspaceId ?? null,
      record.anonKey ?? null,
      record.name,
      record.school,
      record.theme,
      record.activityDate,
      record.location,
      record.audience,
      record.headcount,
      JSON.stringify(record.courses),
      record.logoUploadId,
      record.brandColor,
      JSON.stringify(record.extra),
      record.status,
    ];
    if (!materials.length) {
      await this.pool.query(projectSql, projectArgs);
      return;
    }
    // Project + its rows commit together: a duplicate never leaves a shell project behind.
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(projectSql, projectArgs);
      for (const row of materials) {
        await client.query(
          `INSERT INTO project_materials (id, project_id, material_id, quantity, specs, status, task_id, created_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7, NOW(), NOW())`,
          [row.id, record.projectId, row.materialId, row.quantity, JSON.stringify(row.specs), row.status, row.taskId],
        );
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async adoptProject(projectId: string, userId: string): Promise<boolean> {
    // The WHERE clause re-checks ownerlessness atomically — two racing accounts
    // can never both claim the same project.
    const result = await this.pool.query(
      'UPDATE projects SET user_id = $1, updated_at = NOW() WHERE id = $2 AND user_id IS NULL',
      [userId, projectId],
    );
    return (result.rowCount ?? 0) > 0;
  }

  async patchProject(projectId: string, patch: Partial<ProjectRecord>): Promise<void> {
    const colMap: Record<string, string> = {
      name: 'name',
      school: 'school',
      theme: 'theme',
      activityDate: 'activity_date',
      location: 'location',
      audience: 'audience',
      headcount: 'headcount',
      courses: 'courses',
      logoUploadId: 'logo_upload_id',
      brandColor: 'brand_color',
      extra: 'extra',
      status: 'status',
      userId: 'user_id',
      workspaceId: 'workspace_id',
      anonKey: 'anon_key',
    };
    const sets: string[] = [];
    const args: unknown[] = [];
    let i = 1;
    for (const [key, col] of Object.entries(colMap)) {
      if (!(key in patch)) continue;
      const v = (patch as Record<string, unknown>)[key];
      sets.push(`${col} = $${i}`);
      args.push(key === 'courses' || key === 'extra' ? JSON.stringify(v ?? (key === 'courses' ? [] : {})) : v);
      i++;
    }
    if (!sets.length) return;
    args.push(projectId);
    await this.pool.query(`UPDATE projects SET ${sets.join(', ')}, updated_at = NOW() WHERE id = $${i}`, args);
  }

  async getProject(projectId: string): Promise<ProjectRecord | null> {
    const { rows } = await this.pool.query<PgProjectRow>('SELECT * FROM projects WHERE id = $1', [projectId]);
    return rows[0] ? rowToProject(rows[0]) : null;
  }

  async listProjects(
    opts: {
      limit?: number;
      offset?: number;
      userId?: string | null;
      status?: ProjectStatus;
      workspaceIds?: string[];
    } = {},
  ): Promise<{ projects: ProjectRecord[]; total: number }> {
    const limit = Math.min(opts.limit ?? 50, 100);
    const offset = opts.offset ?? 0;
    const conds: string[] = [];
    const args: unknown[] = [];
    let i = 1;
    if (opts.userId !== undefined && opts.userId !== null) {
      const workspaceIds = opts.workspaceIds ?? [];
      args.push(opts.userId);
      const ownerClause = `user_id = $${i}`;
      i++;
      if (workspaceIds.length) {
        args.push(workspaceIds);
        conds.push(`(${ownerClause} OR workspace_id = ANY($${i}::text[]))`);
        i++;
      } else {
        conds.push(ownerClause);
      }
    }
    if (opts.status) {
      conds.push(`status = $${i}`);
      args.push(opts.status);
      i++;
    }
    const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
    const countResult = await this.pool.query<{ count: string }>(`SELECT COUNT(*) AS count FROM projects ${where}`, args);
    const { rows } = await this.pool.query<PgProjectRow>(
      `SELECT * FROM projects ${where} ORDER BY created_at DESC LIMIT $${i} OFFSET $${i + 1}`,
      [...args, limit, offset],
    );
    return { projects: rows.map(rowToProject), total: Number(countResult.rows[0]?.count ?? 0) };
  }

  async addMaterials(projectId: string, rows: MaterialRow[]): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      for (const row of rows) {
        await client.query(
          `INSERT INTO project_materials (id, project_id, material_id, quantity, specs, status, task_id, created_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7, NOW(), NOW())`,
          [row.id, projectId, row.materialId, row.quantity, JSON.stringify(row.specs), row.status, row.taskId],
        );
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async patchMaterial(
    projectId: string,
    rowId: string,
    patch: Partial<Pick<MaterialRow, 'quantity' | 'specs' | 'status' | 'taskId'>>,
  ): Promise<void> {
    const colMap: Record<string, string> = { quantity: 'quantity', specs: 'specs', status: 'status', taskId: 'task_id' };
    const sets: string[] = [];
    const args: unknown[] = [];
    let i = 1;
    for (const [key, col] of Object.entries(colMap)) {
      if (!(key in patch)) continue;
      const v = (patch as Record<string, unknown>)[key];
      sets.push(`${col} = $${i}`);
      args.push(key === 'specs' ? JSON.stringify(v ?? {}) : v);
      i++;
    }
    if (!sets.length) return;
    args.push(rowId, projectId);
    await this.pool.query(
      `UPDATE project_materials SET ${sets.join(', ')}, updated_at = NOW() WHERE id = $${i} AND project_id = $${i + 1}`,
      args,
    );
  }

  async deleteMaterial(projectId: string, rowId: string): Promise<void> {
    await this.pool.query('DELETE FROM project_materials WHERE id = $1 AND project_id = $2', [rowId, projectId]);
  }

  async listMaterials(projectId: string): Promise<MaterialRow[]> {
    const { rows } = await this.pool.query<PgMaterialRow>(
      'SELECT * FROM project_materials WHERE project_id = $1 ORDER BY created_at ASC, id ASC',
      [projectId],
    );
    return rows.map(rowToMaterial);
  }

  async deleteProject(projectId: string): Promise<void> {
    // project_materials has ON DELETE CASCADE (migration 004), so the rows go too.
    await this.pool.query('DELETE FROM projects WHERE id = $1', [projectId]);
  }

  async assignWorkspaceForUser(userId: string, workspaceId: string): Promise<number> {
    const result = await this.pool.query(
      'UPDATE projects SET workspace_id = $2, updated_at = NOW() WHERE user_id = $1 AND workspace_id IS NULL',
      [userId, workspaceId],
    );
    return result.rowCount ?? 0;
  }

  async adoptAnonymous(anonKey: string, userId: string, workspaceId: string): Promise<number> {
    const result = await this.pool.query(
      `UPDATE projects SET user_id = $2, workspace_id = $3, updated_at = NOW()
        WHERE user_id IS NULL AND workspace_id IS NULL AND anon_key = $1`,
      [anonKey, userId, workspaceId],
    );
    return result.rowCount ?? 0;
  }

  async countWorkspace(workspaceId: string): Promise<number> {
    const { rows } = await this.pool.query<{ count: string }>(
      'SELECT COUNT(*) AS count FROM projects WHERE workspace_id = $1',
      [workspaceId],
    );
    return Number(rows[0]?.count ?? 0);
  }
}
