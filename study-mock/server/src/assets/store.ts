import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { HttpError } from '../errors.ts';
import type { PgPool } from '../db/pool.ts';
import type { PoolClient } from 'pg';

export type Scope = string | null | undefined;
export interface Folder {
  id: string;
  name: string;
  parentId: string | null;
  ownerUserId: string | null;
  /** 租户归属（JWT sub）；legacy 数据为 null/缺省。 */
  tenantId?: string | null;
  createdAt: string;
}
/** Media types the asset center can store. Documents are first-class: the
 *  Agent registers generated handbooks (PDF/DOCX) next to posters (images). */
export type AssetContentType =
  | 'image/png'
  | 'image/jpeg'
  | 'application/pdf'
  | 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
export type AssetMediaKind = 'image' | 'document';

export interface Asset {
  /** Only set by the print service. Not writable via upload or asset metadata patches. */
  printRecipe?: import('../studio/print-proof.ts').PrintRecipe;
  id: string;
  kind: 'upload';
  filename: string;
  contentType: AssetContentType;
  /** Derived view field; older JSONL rows lack it and fall back to contentType. */
  mediaKind?: AssetMediaKind;
  size: number;
  /** Image pixel size; 0×0 for documents. */
  width: number;
  height: number;
  folderId: string | null;
  tags: string[];
  ownerUserId: string | null;
  /** Provenance when the asset was registered from an Agent generation. */
  projectId?: string | null;
  materialId?: string | null;
  materialRowId?: string | null;
  /** dsh attachment id for images, when known. */
  attachmentId?: string | null;
  /** `agent` for registered generations, `upload` for browser uploads. */
  source?: string | null;
  /** 租户归属（JWT sub）；legacy 数据为 null/缺省。 */
  tenantId?: string | null;
  /** Team library owners; null = personal asset (visibility by ownerUserId). */
  workspaceId: string | null;
  /** Anonymous browser key captured at upload; consumed once at login adoption. */
  anonKey?: string | null;
  createdAt: string;
  updatedAt: string;
  trashedAt: string | null;
}
export type StoredAsset = Asset & { purging?: boolean };
export interface Filters {
  folderId?: string | null;
  tag?: string;
  q?: string;
  trashed?: boolean;
  /** Restrict to assets registered into one study project. */
  projectId?: string;
  /** Restrict to one workspace's shared library. */
  workspaceId?: string;
  /** Workspaces the viewer belongs to (shared assets become visible). */
  workspaceIds?: string[];
  /** 租户凭据范围；设置时只按 tenantId 过滤。 */
  tenantId?: string | null;
}
interface Catalog {
  asset(id: string): Promise<StoredAsset | undefined>;
  folder(id: string): Promise<Folder | undefined>;
  occupied(id: string): Promise<boolean>;
  saveAsset(asset: StoredAsset): Promise<void>;
  saveFolder(folder: Folder): Promise<void>;
  removeAsset(id: string): Promise<void>;
  removeFolder(id: string): Promise<void>;
}

/**
 * Personal rows follow the existing scope rule (undefined = unscoped dev).
 * Workspace rows are never unscoped: a team asset is visible only to active
 * members, even when the server runs with AUTH_REQUIRED=false.
 */
function visible(
  row: { ownerUserId: string | null; workspaceId?: string | null; tenantId?: string | null } | undefined,
  scope: Scope,
  workspaceIds: string[] = [],
  tenantId?: string | null,
) {
  if (!row) return false;
  // 租户凭据：唯一隔离依据；legacy/NULL 行对租户不可见。
  if (tenantId !== undefined && tenantId !== null) return (row.tenantId ?? null) === tenantId;
  if (row.workspaceId) return workspaceIds.includes(row.workspaceId);
  return scope === undefined || row.ownerUserId === scope;
}
async function getFolder(c: Catalog, id: string, scope: Scope, tenantId?: string | null) {
  const folder = await c.folder(id);
  if (!folder || !visible(folder, scope, [], tenantId)) throw new HttpError(404, 'folder_not_found', '找不到文件夹');
  return folder;
}
function checkAsset(
  asset: StoredAsset | undefined,
  scope: Scope,
  allowPurging = false,
  workspaceIds: string[] = [],
  tenantId?: string | null,
) {
  if (!asset || !visible(asset, scope, workspaceIds, tenantId) || (asset.purging && !allowPurging)) {
    throw new HttpError(404, 'asset_not_found', '找不到素材');
  }
  return asset;
}
export abstract class AssetStore {
  abstract readonly driver: string;
  init?(): Promise<void>;
  close?(): Promise<void>;
  protected abstract catalog: Catalog;
  protected abstract write<T>(fn: (c: Catalog) => Promise<T>): Promise<T>;
  abstract list(scope: Scope, filters: Filters): Promise<Asset[]>;
  abstract folders(scope: Scope, tenantId?: string | null): Promise<Folder[]>;
  /** Count the assets shared into one workspace. */
  abstract countWorkspace(workspaceId: string): Promise<number>;
  /** Move the uploader's legacy personal assets into a workspace; returns rows moved. */
  abstract assignWorkspaceForUser(ownerUserId: string, workspaceId: string): Promise<number>;
  /** Claim anonymous uploads created with this anonKey; returns rows claimed. */
  abstract adoptAnonymous(anonKey: string, userId: string, workspaceId: string): Promise<number>;

  async read(id: string, scope: Scope, workspaceIds: string[] = [], tenantId?: string | null) {
    return checkAsset(await this.catalog.asset(id), scope, false, workspaceIds, tenantId);
  }
  create(asset: Asset) {
    return this.write(async (c) => {
      if (asset.folderId) await getFolder(c, asset.folderId, asset.ownerUserId, asset.tenantId);
      await c.saveAsset(asset);
      return asset;
    });
  }
  patch(
    id: string,
    scope: Scope,
    patch: Partial<
      Pick<
        Asset,
        'filename' | 'folderId' | 'tags' | 'projectId' | 'materialId' | 'materialRowId' | 'attachmentId' | 'source'
      >
    >,
    workspaceIds: string[] = [],
    tenantId?: string | null,
  ) {
    return this.write(async (c) => {
      const asset = checkAsset(await c.asset(id), scope, false, workspaceIds, tenantId);
      if (patch.folderId) await getFolder(c, patch.folderId, asset.ownerUserId, asset.tenantId);
      const changed = { ...asset, ...patch, updatedAt: new Date().toISOString() };
      await c.saveAsset(changed);
      return changed;
    });
  }
  trash(id: string, scope: Scope, trashed: boolean, workspaceIds: string[] = [], tenantId?: string | null) {
    return this.write(async (c) => {
      const asset = checkAsset(await c.asset(id), scope, false, workspaceIds, tenantId);
      if (Boolean(asset.trashedAt) === trashed) return asset;
      const now = new Date().toISOString();
      const changed = { ...asset, trashedAt: trashed ? now : null, updatedAt: now };
      await c.saveAsset(changed);
      return changed;
    });
  }
  /** Move an asset between personal (null) and a team library. */
  setWorkspace(
    id: string,
    scope: Scope,
    workspaceId: string | null,
    workspaceIds: string[] = [],
    tenantId?: string | null,
  ) {
    return this.write(async (c) => {
      const asset = checkAsset(await c.asset(id), scope, false, workspaceIds, tenantId);
      if ((asset.workspaceId ?? null) === workspaceId) return asset;
      const changed: StoredAsset = {
        ...asset,
        workspaceId,
        // Folders are personal containers; a shared asset must not dangle in
        // someone else's folder tree.
        folderId: workspaceId ? null : asset.folderId,
        updatedAt: new Date().toISOString(),
      };
      await c.saveAsset(changed);
      return changed;
    });
  }
  async purge(
    id: string,
    scope: Scope,
    unlink: (a: Asset) => Promise<void>,
    workspaceIds: string[] = [],
    tenantId?: string | null,
  ) {
    // Durable intent prevents a concurrent restore or process restart from exposing missing bytes.
    const asset = await this.write(async (c) => {
      const row = checkAsset(await c.asset(id), scope, true, workspaceIds, tenantId);
      if (!row.trashedAt) throw new HttpError(409, 'asset_not_trashed', '请先将素材移入回收站');
      if (!row.purging) await c.saveAsset({ ...row, purging: true });
      return row;
    });
    await unlink(asset);
    await this.write((c) => c.removeAsset(id));
  }
  createFolder(folder: Folder) {
    return this.write(async (c) => {
      if (folder.parentId) await getFolder(c, folder.parentId, folder.ownerUserId, folder.tenantId);
      await c.saveFolder(folder);
      return folder;
    });
  }
  patchFolder(
    id: string,
    scope: Scope,
    patch: Partial<Pick<Folder, 'name' | 'parentId'>>,
    tenantId?: string | null,
  ) {
    return this.write(async (c) => {
      const folder = await getFolder(c, id, scope, tenantId);
      let parent = patch.parentId;
      while (parent) {
        if (parent === id) throw new HttpError(409, 'folder_cycle', '不能移入自身或子文件夹');
        parent = (await getFolder(c, parent, folder.ownerUserId, folder.tenantId)).parentId;
      }
      const changed = { ...folder, ...patch };
      await c.saveFolder(changed);
      return changed;
    });
  }
  deleteFolder(id: string, scope: Scope, tenantId?: string | null) {
    return this.write(async (c) => {
      await getFolder(c, id, scope, tenantId);
      if (await c.occupied(id)) throw new HttpError(409, 'folder_not_empty', '文件夹中仍有素材或子文件夹');
      await c.removeFolder(id);
    });
  }
}

type Entry = { asset: StoredAsset } | { folder: Folder } | { deleteAsset: string } | { deleteFolder: string };
export class JsonlAssetStore extends AssetStore {
  readonly driver = 'jsonl';
  private assets = new Map<string, StoredAsset>();
  private directories = new Map<string, Folder>();
  private pending: Promise<unknown> = Promise.resolve();
  readonly path: string;
  constructor(path: string) {
    super();
    this.path = path;
    mkdirSync(dirname(path), { recursive: true });
    if (existsSync(path))
      for (const line of readFileSync(path, 'utf8').split('\n')) {
        if (line.trim()) this.apply(JSON.parse(line));
      }
  }
  private apply(entry: Entry) {
    if ('asset' in entry) this.assets.set(entry.asset.id, entry.asset);
    else if ('folder' in entry) this.directories.set(entry.folder.id, entry.folder);
    else if ('deleteAsset' in entry) this.assets.delete(entry.deleteAsset);
    else this.directories.delete(entry.deleteFolder);
  }
  private append(entry: Entry) {
    appendFileSync(this.path, JSON.stringify(entry) + '\n');
    this.apply(entry);
  }
  protected catalog: Catalog = {
    asset: async (id) => this.assets.get(id),
    folder: async (id) => this.directories.get(id),
    occupied: async (id) =>
      [...this.assets.values()].some((a) => a.folderId === id) ||
      [...this.directories.values()].some((f) => f.parentId === id),
    saveAsset: async (asset) => this.append({ asset }),
    saveFolder: async (folder) => this.append({ folder }),
    removeAsset: async (deleteAsset) => this.append({ deleteAsset }),
    removeFolder: async (deleteFolder) => this.append({ deleteFolder }),
  };
  protected write<T>(fn: (c: Catalog) => Promise<T>) {
    const result = this.pending.then(() => fn(this.catalog));
    this.pending = result.catch(() => {});
    return result;
  }
  async list(scope: Scope, f: Filters) {
    return [...this.assets.values()]
      .filter(
        (a) =>
          visible(a, scope, f.workspaceIds, f.tenantId) &&
          !a.purging &&
          Boolean(a.trashedAt) === Boolean(f.trashed) &&
          (f.workspaceId === undefined || a.workspaceId === f.workspaceId) &&
          (f.projectId === undefined || a.projectId === f.projectId) &&
          (f.folderId === undefined || a.folderId === f.folderId) &&
          (!f.tag || a.tags.includes(f.tag)) &&
          (!f.q || [a.filename, ...a.tags].some((s) => s.toLowerCase().includes(f.q!))),
      )
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
  }
  async folders(scope: Scope, tenantId?: string | null) {
    return [...this.directories.values()]
      .filter((f) => visible(f, scope, [], tenantId))
      .sort((a, b) => a.id.localeCompare(b.id));
  }
  async countWorkspace(workspaceId: string): Promise<number> {
    let count = 0;
    for (const a of this.assets.values()) if (a.workspaceId === workspaceId && !a.purging) count += 1;
    return count;
  }
  async assignWorkspaceForUser(ownerUserId: string, workspaceId: string): Promise<number> {
    let moved = 0;
    for (const a of [...this.assets.values()]) {
      if (a.ownerUserId === ownerUserId && !a.workspaceId) {
        this.append({ asset: { ...a, workspaceId, updatedAt: new Date().toISOString() } });
        moved += 1;
      }
    }
    return moved;
  }
  async adoptAnonymous(anonKey: string, userId: string, workspaceId: string): Promise<number> {
    let moved = 0;
    for (const a of [...this.assets.values()]) {
      if (!a.ownerUserId && a.anonKey === anonKey) {
        this.append({
          asset: {
            ...a,
            ownerUserId: userId,
            workspaceId,
            anonKey: null,
            updatedAt: new Date().toISOString(),
          },
        });
        moved += 1;
      }
    }
    return moved;
  }
}

// SQL projections use the same entity representation as JSONL. The generated columns
// in 009 enforce relationships and index ownership independently of driver code.
function sqlCatalog(db: PgPool | PoolClient): Catalog {
  return {
    asset: async (id) => (await db.query('SELECT record FROM assets WHERE id=$1', [id])).rows[0]?.record,
    folder: async (id) =>
      (await db.query('SELECT record FROM asset_folders WHERE id=$1', [id])).rows[0]?.record,
    occupied: async (id) =>
      (
        await db.query(
          `SELECT EXISTS(SELECT FROM assets WHERE folder_id=$1)
      OR EXISTS(SELECT FROM asset_folders WHERE parent_id=$1) AS occupied`,
          [id],
        )
      ).rows[0].occupied,
    saveAsset: async (asset) => {
      await db.query(
        `INSERT INTO assets(record) VALUES ($1) ON CONFLICT(id) DO UPDATE SET record=EXCLUDED.record`,
        [asset],
      );
    },
    saveFolder: async (folder) => {
      await db.query(
        `INSERT INTO asset_folders(record) VALUES ($1) ON CONFLICT(id) DO UPDATE SET record=EXCLUDED.record`,
        [folder],
      );
    },
    removeAsset: async (id) => {
      await db.query('DELETE FROM assets WHERE id=$1', [id]);
    },
    removeFolder: async (id) => {
      await db.query('DELETE FROM asset_folders WHERE id=$1', [id]);
    },
  };
}
export class PostgresAssetStore extends AssetStore {
  readonly driver = 'postgres';
  protected catalog: Catalog;
  readonly pool: PgPool;
  constructor(pool: PgPool) {
    super();
    this.pool = pool;
    this.catalog = sqlCatalog(pool);
  }
  protected async write<T>(fn: (c: Catalog) => Promise<T>) {
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN');
      // Serialize short catalog writes, including ancestry and empty-folder checks across processes.
      await db.query("SELECT pg_advisory_xact_lock(hashtext('yanxue.asset-catalog'))");
      const result = await fn(sqlCatalog(db));
      await db.query('COMMIT');
      return result;
    } catch (err) {
      await db.query('ROLLBACK');
      throw err;
    } finally {
      db.release();
    }
  }
  async list(scope: Scope, f: Filters): Promise<Asset[]> {
    const args: unknown[] = [Boolean(f.trashed)];
    const conditions = [
      "(record->>'trashedAt' IS NOT NULL) = $1",
      "record->>'purging' IS DISTINCT FROM 'true'",
    ];
    const param = (value: unknown) => `$${args.push(value)}`;
    if (f.tenantId !== undefined && f.tenantId !== null) {
      // 租户凭据：唯一隔离依据；legacy/NULL 行不可见。
      conditions.push(`COALESCE(record->>'tenantId', '') = ${param(f.tenantId)}`);
    } else {
      const workspaceIds = f.workspaceIds ?? [];
      const shared = workspaceIds.length ? `workspace_id = ANY(${param(workspaceIds)}::text[])` : 'FALSE';
      if (scope !== undefined) {
        conditions.push(`((workspace_id IS NOT NULL AND ${shared}) OR (workspace_id IS NULL AND owner_user_id IS NOT DISTINCT FROM ${param(scope)}))`);
      } else {
        // Dev/unscoped: legacy personal rows stay visible, team rows never leak.
        conditions.push(`(workspace_id IS NULL OR ${shared})`);
      }
    }
    if (f.workspaceId !== undefined) conditions.push(`workspace_id = ${param(f.workspaceId)}`);
    if (f.projectId !== undefined) conditions.push(`record->>'projectId' = ${param(f.projectId)}`);
    if (f.folderId !== undefined) conditions.push(`folder_id IS NOT DISTINCT FROM ${param(f.folderId)}`);
    if (f.tag) conditions.push(`(record->'tags') ? ${param(f.tag)}`);
    if (f.q) {
      const pattern = param('%' + f.q.replace(/[\\%_]/g, '\\$&') + '%');
      conditions.push(
        `(record->>'filename' ILIKE ${pattern} OR EXISTS (SELECT FROM jsonb_array_elements_text(record->'tags') t WHERE t ILIKE ${pattern}))`,
      );
    }
    const { rows } = await this.pool.query(
      `SELECT record FROM assets WHERE ${conditions.join(' AND ')} ORDER BY record->>'createdAt' DESC, id`,
      args,
    );
    return rows.map((r) => r.record);
  }
  async folders(scope: Scope, tenantId?: string | null): Promise<Folder[]> {
    if (tenantId !== undefined && tenantId !== null) {
      const { rows } = await this.pool.query(
        "SELECT record FROM asset_folders WHERE COALESCE(record->>'tenantId', '') = $1 ORDER BY id",
        [tenantId],
      );
      return rows.map((r) => r.record);
    }
    const { rows } = await this.pool.query(
      'SELECT record FROM asset_folders ' +
        (scope === undefined ? '' : 'WHERE owner_user_id IS NOT DISTINCT FROM $1 ') +
        'ORDER BY id',
      scope === undefined ? [] : [scope],
    );
    return rows.map((r) => r.record);
  }

  async countWorkspace(workspaceId: string): Promise<number> {
    const { rows } = await this.pool.query<{ count: string }>(
      "SELECT COUNT(*) AS count FROM assets WHERE workspace_id = $1 AND record->>'purging' IS DISTINCT FROM 'true'",
      [workspaceId],
    );
    return Number(rows[0]?.count ?? 0);
  }

  async assignWorkspaceForUser(ownerUserId: string, workspaceId: string): Promise<number> {
    const { rows } = await this.pool.query<{ record: Asset }>(
      'SELECT record FROM assets WHERE owner_user_id = $1 AND workspace_id IS NULL',
      [ownerUserId],
    );
    for (const row of rows) {
      await this.pool.query(
        'UPDATE assets SET record = $2::jsonb WHERE id = $1',
        [row.record.id, JSON.stringify({ ...row.record, workspaceId })],
      );
    }
    return rows.length;
  }

  async adoptAnonymous(anonKey: string, userId: string, workspaceId: string): Promise<number> {
    const { rows } = await this.pool.query<{ record: Asset }>(
      'SELECT record FROM assets WHERE anon_key = $1 AND workspace_id IS NULL',
      [anonKey],
    );
    let moved = 0;
    for (const row of rows) {
      if (row.record.ownerUserId) continue;
      await this.pool.query('UPDATE assets SET record = $2::jsonb WHERE id = $1', [
        row.record.id,
        JSON.stringify({ ...row.record, ownerUserId: userId, workspaceId, anonKey: null }),
      ]);
      moved += 1;
    }
    return moved;
  }
}
