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
  createdAt: string;
}
export interface Asset {
  id: string;
  kind: 'upload';
  filename: string;
  contentType: 'image/png' | 'image/jpeg';
  size: number;
  width: number;
  height: number;
  folderId: string | null;
  tags: string[];
  ownerUserId: string | null;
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

function visible(row: { ownerUserId: string | null } | undefined, scope: Scope) {
  return row && (scope === undefined || row.ownerUserId === scope);
}
async function getFolder(c: Catalog, id: string, scope: Scope) {
  const folder = await c.folder(id);
  if (!folder || !visible(folder, scope)) throw new HttpError(404, 'folder_not_found', '找不到文件夹');
  return folder;
}
function checkAsset(asset: StoredAsset | undefined, scope: Scope, allowPurging = false) {
  if (!asset || !visible(asset, scope) || (asset.purging && !allowPurging)) {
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
  abstract folders(scope: Scope): Promise<Folder[]>;
  async read(id: string, scope: Scope) {
    return checkAsset(await this.catalog.asset(id), scope);
  }
  create(asset: Asset) {
    return this.write(async (c) => {
      if (asset.folderId) await getFolder(c, asset.folderId, asset.ownerUserId);
      await c.saveAsset(asset);
      return asset;
    });
  }
  patch(id: string, scope: Scope, patch: Partial<Pick<Asset, 'filename' | 'folderId' | 'tags'>>) {
    return this.write(async (c) => {
      const asset = checkAsset(await c.asset(id), scope);
      if (patch.folderId) await getFolder(c, patch.folderId, asset.ownerUserId);
      const changed = { ...asset, ...patch, updatedAt: new Date().toISOString() };
      await c.saveAsset(changed);
      return changed;
    });
  }
  trash(id: string, scope: Scope, trashed: boolean) {
    return this.write(async (c) => {
      const asset = checkAsset(await c.asset(id), scope);
      if (Boolean(asset.trashedAt) === trashed) return asset;
      const now = new Date().toISOString();
      const changed = { ...asset, trashedAt: trashed ? now : null, updatedAt: now };
      await c.saveAsset(changed);
      return changed;
    });
  }
  async purge(id: string, scope: Scope, unlink: (a: Asset) => Promise<void>) {
    // Durable intent prevents a concurrent restore or process restart from exposing missing bytes.
    const asset = await this.write(async (c) => {
      const row = checkAsset(await c.asset(id), scope, true);
      if (!row.trashedAt) throw new HttpError(409, 'asset_not_trashed', '请先将素材移入回收站');
      if (!row.purging) await c.saveAsset({ ...row, purging: true });
      return row;
    });
    await unlink(asset);
    await this.write((c) => c.removeAsset(id));
  }
  createFolder(folder: Folder) {
    return this.write(async (c) => {
      if (folder.parentId) await getFolder(c, folder.parentId, folder.ownerUserId);
      await c.saveFolder(folder);
      return folder;
    });
  }
  patchFolder(id: string, scope: Scope, patch: Partial<Pick<Folder, 'name' | 'parentId'>>) {
    return this.write(async (c) => {
      const folder = await getFolder(c, id, scope);
      let parent = patch.parentId;
      while (parent) {
        if (parent === id) throw new HttpError(409, 'folder_cycle', '不能移入自身或子文件夹');
        parent = (await getFolder(c, parent, folder.ownerUserId)).parentId;
      }
      const changed = { ...folder, ...patch };
      await c.saveFolder(changed);
      return changed;
    });
  }
  deleteFolder(id: string, scope: Scope) {
    return this.write(async (c) => {
      await getFolder(c, id, scope);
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
          visible(a, scope) &&
          !a.purging &&
          Boolean(a.trashedAt) === Boolean(f.trashed) &&
          (f.folderId === undefined || a.folderId === f.folderId) &&
          (!f.tag || a.tags.includes(f.tag)) &&
          (!f.q || [a.filename, ...a.tags].some((s) => s.toLowerCase().includes(f.q!))),
      )
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
  }
  async folders(scope: Scope) {
    return [...this.directories.values()]
      .filter((f) => visible(f, scope))
      .sort((a, b) => a.id.localeCompare(b.id));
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
    if (scope !== undefined) conditions.push(`owner_user_id IS NOT DISTINCT FROM ${param(scope)}`);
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
  async folders(scope: Scope): Promise<Folder[]> {
    const { rows } = await this.pool.query(
      'SELECT record FROM asset_folders ' +
        (scope === undefined ? '' : 'WHERE owner_user_id IS NOT DISTINCT FROM $1 ') +
        'ORDER BY id',
      scope === undefined ? [] : [scope],
    );
    return rows.map((r) => r.record);
  }
}
