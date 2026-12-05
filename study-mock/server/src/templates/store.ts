/**
 * Template persistence — same dual-driver split as tasks/suites/projects:
 *   JsonlTemplateStore     — append-only data/templates.jsonl, dev/small deploys
 *   PostgresTemplateStore  — templates table (migration 008)
 *
 * The store is deliberately dumb: validation, prompt assembly and the fill
 * fanout live in model.ts / routes.ts. Its only domain awareness is seed
 * upsertion (`init`) and read visibility (seeds + the viewer's own rows).
 *
 * JSONL line shapes:
 *   {kind:'put', id, at, record}  — create or full replace (seed refresh included)
 *   {kind:'delete', id, at}       — remove a user template
 *
 * Reads normalise every record through `normalizeTemplateRecord`, so a record
 * written by an older schema version is upgraded lazily without a data rewrite.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { PgPool } from '../db/pool.ts';
import {
  normalizeTemplateRecord,
  type TemplateListFilter,
  type TemplateListResult,
  type TemplateOrigin,
  type TemplateRecord,
} from './model.ts';
import { SEED_TEMPLATES } from './seed.ts';

export type {
  TemplateListFilter,
  TemplateListResult,
  TemplateOrigin,
  TemplateRecord,
  TemplateTextSlot,
} from './model.ts';

export interface TemplateStore {
  readonly driver: string;
  /** Create tables / replay log / inject seeds. Idempotent. */
  init?(): Promise<void>;
  close?(): Promise<void>;
  /** Insert or fully replace a record (server-allocated id). */
  put(record: TemplateRecord): Promise<void>;
  get(id: string): Promise<TemplateRecord | null>;
  list(filter?: TemplateListFilter): Promise<TemplateListResult>;
  /** Returns true when a row was removed. */
  delete(id: string): Promise<boolean>;
  /** Move the user's legacy (workspaceId=null) templates into a workspace; returns rows moved. */
  assignWorkspaceForUser(userId: string, workspaceId: string): Promise<number>;
  /** Claim anonymous templates created with this anonKey; returns rows claimed. */
  adoptAnonymous(anonKey: string, userId: string, workspaceId: string): Promise<number>;
  /** Count templates owned by a workspace. */
  countWorkspace(workspaceId: string): Promise<number>;
}

/**
 * Whether `viewer` may read `record`. Seed rows are public. Workspace templates
 * are readable by active members only (workspaceIds is that member's list);
 * legacy personal rows keep the userId rule.
 */
export function visibleTo(
  record: TemplateRecord,
  viewerUserId: string | null | undefined,
  workspaceIds: string[] = [],
  tenantId?: string | null,
): boolean {
  if (record.origin === 'seed') return true;
  // 租户凭据：只按 tenant_id 判断，legacy userId/workspace 规则不参与。
  if (tenantId !== undefined && tenantId !== null) return (record.tenantId ?? null) === tenantId;
  if (record.workspaceId) return workspaceIds.includes(record.workspaceId);
  if (viewerUserId === undefined) return true;
  return (record.userId ?? null) === (viewerUserId ?? null);
}

function matchesFilter(record: TemplateRecord, filter: TemplateListFilter): boolean {
  if (filter.material && record.materialId !== filter.material) return false;
  if (filter.theme && record.theme !== filter.theme) return false;
  if (filter.origin && record.origin !== filter.origin) return false;
  return visibleTo(record, filter.viewerUserId, filter.workspaceIds, filter.tenantId);
}

function clampLimit(limit: number | undefined): number {
  if (typeof limit !== 'number' || !Number.isFinite(limit) || limit <= 0) return 50;
  return Math.min(Math.floor(limit), 100);
}

function clampOffset(offset: number | undefined): number {
  if (typeof offset !== 'number' || !Number.isFinite(offset) || offset < 0) return 0;
  return Math.floor(offset);
}

/** Seeds first, then most recently updated, then id — deterministic in both drivers. */
function compareTemplates(a: TemplateRecord, b: TemplateRecord): number {
  if (a.origin !== b.origin) return a.origin === 'seed' ? -1 : 1;
  if (a.updatedAt !== b.updatedAt) return b.updatedAt - a.updatedAt;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

// ---------------------------------------------------------------- jsonl

interface TemplateEvent {
  kind: 'put' | 'delete';
  id: string;
  at: number;
  record?: TemplateRecord;
}

export class JsonlTemplateStore implements TemplateStore {
  readonly driver = 'jsonl';
  private readonly filePath: string;
  private readonly records = new Map<string, TemplateRecord>();
  private order: string[] = [];

  constructor(filePath: string) {
    this.filePath = filePath;
    mkdirSync(dirname(filePath), { recursive: true });
    this.replay();
  }

  private replay(): void {
    if (!existsSync(this.filePath)) return;
    for (const line of readFileSync(this.filePath, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try {
        this.apply(JSON.parse(line) as TemplateEvent);
      } catch {
        /* tolerate a torn tail line */
      }
    }
  }

  private apply(event: TemplateEvent): void {
    if (!event || typeof event.id !== 'string') return;
    if (event.kind === 'put') {
      const record = normalizeTemplateRecord(event.record);
      if (!record) return;
      if (!this.records.has(record.id)) this.order.push(record.id);
      this.records.set(record.id, record);
      return;
    }
    if (event.kind === 'delete') {
      this.records.delete(event.id);
      this.order = this.order.filter((id) => id !== event.id);
    }
  }

  private append(event: TemplateEvent): void {
    appendFileSync(this.filePath, JSON.stringify(event) + '\n');
    this.apply(event);
  }

  async init(): Promise<void> {
    // Idempotent seed injection: append only when the stored seed differs from
    // the code. User rows that collide with a seed id are never overwritten.
    for (const seed of SEED_TEMPLATES) {
      const existing = this.records.get(seed.id);
      if (existing) {
        if (existing.origin !== 'seed') continue;
        if (JSON.stringify(existing) === JSON.stringify(normalizeTemplateRecord(seed))) continue;
      }
      this.append({ kind: 'put', id: seed.id, at: Date.now(), record: seed });
    }
  }

  async put(record: TemplateRecord): Promise<void> {
    this.append({ kind: 'put', id: record.id, at: Date.now(), record });
  }

  async get(id: string): Promise<TemplateRecord | null> {
    const record = this.records.get(id);
    return record ? normalizeTemplateRecord(record) : null;
  }

  async list(filter: TemplateListFilter = {}): Promise<TemplateListResult> {
    const all = [...this.records.values()]
      .map((record) => normalizeTemplateRecord(record))
      .filter((record): record is TemplateRecord => record !== null)
      .filter((record) => matchesFilter(record, filter))
      .sort(compareTemplates);
    const offset = clampOffset(filter.offset);
    const limit = clampLimit(filter.limit);
    return { templates: all.slice(offset, offset + limit), total: all.length };
  }

  async delete(id: string): Promise<boolean> {
    if (!this.records.has(id)) return false;
    this.append({ kind: 'delete', id, at: Date.now() });
    return true;
  }

  async assignWorkspaceForUser(userId: string, workspaceId: string): Promise<number> {
    let moved = 0;
    for (const record of [...this.records.values()]) {
      if (record.userId === userId && !record.workspaceId && record.origin !== 'seed') {
        this.append({
          kind: 'put',
          id: record.id,
          at: Date.now(),
          record: { ...record, workspaceId, updatedAt: Date.now() },
        });
        moved += 1;
      }
    }
    return moved;
  }

  async adoptAnonymous(anonKey: string, userId: string, workspaceId: string): Promise<number> {
    let moved = 0;
    for (const record of [...this.records.values()]) {
      if (!record.userId && record.anonKey === anonKey && record.origin !== 'seed') {
        this.append({
          kind: 'put',
          id: record.id,
          at: Date.now(),
          record: { ...record, userId, workspaceId, anonKey: null, updatedAt: Date.now() },
        });
        moved += 1;
      }
    }
    return moved;
  }

  async countWorkspace(workspaceId: string): Promise<number> {
    let count = 0;
    for (const record of this.records.values()) if (record.workspaceId === workspaceId) count += 1;
    return count;
  }
}

// ---------------------------------------------------------------- postgres

interface PgTemplateRow {
  id: string;
  title: string;
  material_id: string;
  theme: string;
  style: string;
  composition_notes: string;
  text_slots: unknown;
  reference_images: unknown;
  origin: TemplateOrigin;
  schema_version: number;
  preview_task_id: string | null;
  user_id: string | null;
  tenant_id: string | null;
  workspace_id: string | null;
  anon_key: string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

function rowToTemplate(row: PgTemplateRow): TemplateRecord | null {
  return normalizeTemplateRecord({
    id: row.id,
    title: row.title,
    materialId: row.material_id,
    theme: row.theme,
    style: row.style,
    compositionNotes: row.composition_notes,
    textSlots: row.text_slots,
    referenceImages: row.reference_images,
    origin: row.origin,
    schemaVersion: row.schema_version,
    previewTaskId: row.preview_task_id,
    userId: row.user_id,
    tenantId: row.tenant_id ?? null,
    workspaceId: row.workspace_id ?? null,
    anonKey: row.anon_key ?? null,
    createdAt: new Date(row.created_at).getTime(),
    updatedAt: new Date(row.updated_at).getTime(),
  });
}

export class PostgresTemplateStore implements TemplateStore {
  readonly driver = 'postgres';
  private readonly pool: PgPool;

  constructor(pool: PgPool) {
    this.pool = pool;
  }

  async init(): Promise<void> {
    // Seeds are code-owned: refresh on every boot, but never touch a user row
    // that happens to hold the id.
    for (const seed of SEED_TEMPLATES) {
      await this.pool.query(
        `INSERT INTO templates
           (id, title, material_id, theme, style, composition_notes, text_slots, origin, schema_version,
            preview_task_id, user_id, tenant_id, workspace_id, anon_key, created_at, updated_at, reference_images)
         VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10,$11,$12,$13,$14,to_timestamp($15 / 1000.0),to_timestamp($16 / 1000.0),$17::jsonb)
         ON CONFLICT (id) DO UPDATE SET
           title = EXCLUDED.title,
           material_id = EXCLUDED.material_id,
           theme = EXCLUDED.theme,
           style = EXCLUDED.style,
           composition_notes = EXCLUDED.composition_notes,
           text_slots = EXCLUDED.text_slots,
           reference_images = EXCLUDED.reference_images,
           schema_version = EXCLUDED.schema_version,
           preview_task_id = EXCLUDED.preview_task_id,
           updated_at = EXCLUDED.updated_at
         WHERE templates.origin = 'seed'`,
        [
          seed.id,
          seed.title,
          seed.materialId,
          seed.theme,
          seed.style,
          seed.compositionNotes,
          JSON.stringify(seed.textSlots),
          seed.origin,
          seed.schemaVersion,
          seed.previewTaskId ?? null,
          seed.userId,
          seed.tenantId ?? null,
          seed.workspaceId ?? null,
          seed.anonKey ?? null,
          seed.createdAt,
          seed.updatedAt,
          JSON.stringify(seed.referenceImages),
        ],
      );
    }
  }

  async put(record: TemplateRecord): Promise<void> {
    await this.pool.query(
      `INSERT INTO templates
         (id, title, material_id, theme, style, composition_notes, text_slots, origin, schema_version,
          preview_task_id, user_id, tenant_id, workspace_id, anon_key, created_at, updated_at, reference_images)
       VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10,$11,$12,$13,$14,to_timestamp($15 / 1000.0),to_timestamp($16 / 1000.0),$17::jsonb)
       ON CONFLICT (id) DO UPDATE SET
         title = EXCLUDED.title,
         material_id = EXCLUDED.material_id,
         theme = EXCLUDED.theme,
         style = EXCLUDED.style,
         composition_notes = EXCLUDED.composition_notes,
         text_slots = EXCLUDED.text_slots,
         reference_images = EXCLUDED.reference_images,
         schema_version = EXCLUDED.schema_version,
         preview_task_id = EXCLUDED.preview_task_id,
         updated_at = EXCLUDED.updated_at`,
      [
        record.id,
        record.title,
        record.materialId,
        record.theme,
        record.style,
        record.compositionNotes,
        JSON.stringify(record.textSlots),
        record.origin,
        record.schemaVersion,
        record.previewTaskId ?? null,
        record.userId,
        record.tenantId ?? null,
        record.workspaceId ?? null,
        record.anonKey ?? null,
        record.createdAt,
        record.updatedAt,
        JSON.stringify(record.referenceImages),
      ],
    );
  }

  async get(id: string): Promise<TemplateRecord | null> {
    const { rows } = await this.pool.query<PgTemplateRow>('SELECT * FROM templates WHERE id = $1', [id]);
    return rows[0] ? rowToTemplate(rows[0]) : null;
  }

  async list(filter: TemplateListFilter = {}): Promise<TemplateListResult> {
    const conds: string[] = [];
    const args: unknown[] = [];
    if (filter.material) {
      args.push(filter.material);
      conds.push(`material_id = $${args.length}`);
    }
    if (filter.theme) {
      args.push(filter.theme);
      conds.push(`theme = $${args.length}`);
    }
    if (filter.origin) {
      args.push(filter.origin);
      conds.push(`origin = $${args.length}`);
    }
    if (filter.tenantId !== undefined && filter.tenantId !== null) {
      // 租户凭据：种子公开，其余只按 tenant_id 过滤。
      args.push(filter.tenantId);
      conds.push(`(origin = 'seed' OR tenant_id = $${args.length})`);
    } else {
      // Visibility: seeds are public; workspace rows need membership; personal
      // rows follow the legacy userId rule (omitted when unscoped dev).
      args.push(filter.workspaceIds ?? []);
      const wsArg = `$${args.length}::text[]`;
      if (filter.viewerUserId !== undefined) {
        args.push(filter.viewerUserId);
        conds.push(
          `(origin = 'seed' OR (workspace_id IS NOT NULL AND workspace_id = ANY(${wsArg})) OR (workspace_id IS NULL AND user_id IS NOT DISTINCT FROM $${args.length}::text))`,
        );
      } else {
        conds.push(`(origin = 'seed' OR (workspace_id IS NOT NULL AND workspace_id = ANY(${wsArg})))`);
      }
    }
    const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
    const countResult = await this.pool.query<{ count: string }>(
      `SELECT COUNT(*) AS count FROM templates ${where}`,
      args,
    );
    const limit = clampLimit(filter.limit);
    const offset = clampOffset(filter.offset);
    const { rows } = await this.pool.query<PgTemplateRow>(
      `SELECT * FROM templates ${where}
       ORDER BY CASE WHEN origin = 'seed' THEN 0 ELSE 1 END, updated_at DESC, id ASC
       LIMIT $${args.length + 1} OFFSET $${args.length + 2}`,
      [...args, limit, offset],
    );
    return {
      templates: rows.map((row) => rowToTemplate(row)).filter((r): r is TemplateRecord => r !== null),
      total: Number(countResult.rows[0]?.count ?? 0),
    };
  }

  async delete(id: string): Promise<boolean> {
    const result = await this.pool.query('DELETE FROM templates WHERE id = $1', [id]);
    return (result.rowCount ?? 0) > 0;
  }

  async assignWorkspaceForUser(userId: string, workspaceId: string): Promise<number> {
    const result = await this.pool.query(
      "UPDATE templates SET workspace_id = $2, updated_at = NOW() WHERE user_id = $1 AND workspace_id IS NULL AND origin = 'user'",
      [userId, workspaceId],
    );
    return result.rowCount ?? 0;
  }

  async adoptAnonymous(anonKey: string, userId: string, workspaceId: string): Promise<number> {
    const result = await this.pool.query(
      `UPDATE templates SET user_id = $2, workspace_id = $3, anon_key = NULL, updated_at = NOW()
        WHERE user_id IS NULL AND workspace_id IS NULL AND anon_key = $1 AND origin = 'user'`,
      [anonKey, userId, workspaceId],
    );
    return result.rowCount ?? 0;
  }

  async countWorkspace(workspaceId: string): Promise<number> {
    const { rows } = await this.pool.query<{ count: string }>(
      'SELECT COUNT(*) AS count FROM templates WHERE workspace_id = $1',
      [workspaceId],
    );
    return Number(rows[0]?.count ?? 0);
  }
}
