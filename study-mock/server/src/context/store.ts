/**
 * 企业业务上下文中心的存储，和策划存储同样的双驱动：
 *   JsonlContextStore     — data/context.jsonl，每次写入追加一行，启动时回放（最后一行为准）
 *   PostgresContextStore  — context_entities 表（迁移 015），record 存 JSONB
 *
 * 一张泛型表：(scope, kind, id) 唯一，rev 是行版本，用于「比较并写入」。
 * 业务上的 revision（供应商版本、报价版本）由调用方放在 record 里，和 rev 分开。
 * scope 只由服务端决定（见 routes.ts scopeOf），跨作用域读写在这一层就天然隔离。
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { PgPool } from '../db/pool.ts';

export type ContextKind = 'supplier' | 'service' | 'quote' | 'import' | 'reference' | 'chunks' | 'profile';

export interface Stored<T> { record: T; rev: number; updatedAt: number }

export interface ContextStore {
  list<T>(scope: string, kind: ContextKind): Promise<Stored<T>[]>;
  get<T>(scope: string, kind: ContextKind, id: string): Promise<Stored<T> | null>;
  /**
   * 比较并写入：expectedRev = 0 表示只能新建；否则库里的行版本必须等于 expectedRev。
   * 成功返回新的行版本，冲突返回 null（调用方回 409）。
   */
  put<T>(scope: string, kind: ContextKind, id: string, record: T, expectedRev: number): Promise<number | null>;
  delete(scope: string, kind: ContextKind, id: string): Promise<void>;
}

interface Line { op: 'put' | 'del'; scope: string; kind: ContextKind; id: string; rev?: number; at?: number; record?: unknown }
const keyOf = (scope: string, kind: string, id: string) => `${scope}\u0000${kind}\u0000${id}`;

export class JsonlContextStore implements ContextStore {
  private readonly filePath: string;
  private rows = new Map<string, { scope: string; kind: ContextKind; id: string; rev: number; at: number; record: unknown }>();
  private lines = 0;

  constructor(filePath: string) {
    this.filePath = filePath;
    mkdirSync(dirname(filePath), { recursive: true });
    if (existsSync(filePath)) {
      for (const raw of readFileSync(filePath, 'utf8').split('\n')) {
        if (!raw.trim()) continue;
        let line: Line;
        try { line = JSON.parse(raw) as Line; } catch { continue; } // 进程被杀时最后一行可能只写了一半
        this.lines += 1;
        const key = keyOf(line.scope, line.kind, line.id);
        if (line.op === 'del') this.rows.delete(key);
        else this.rows.set(key, { scope: line.scope, kind: line.kind, id: line.id, rev: line.rev ?? 1, at: line.at ?? 0, record: line.record });
      }
      this.compactIfNeeded();
    }
  }

  private compactIfNeeded(): void {
    if (this.lines <= Math.max(500, this.rows.size * 10)) return;
    const tmp = `${this.filePath}.tmp`;
    writeFileSync(tmp, [...this.rows.values()].map((row) => JSON.stringify({ op: 'put', scope: row.scope, kind: row.kind, id: row.id, rev: row.rev, at: row.at, record: row.record })).join('\n') + (this.rows.size ? '\n' : ''));
    renameSync(tmp, this.filePath);
    this.lines = this.rows.size;
  }

  private append(line: Line): void {
    appendFileSync(this.filePath, `${JSON.stringify(line)}\n`);
    this.lines += 1;
    this.compactIfNeeded();
  }

  async list<T>(scope: string, kind: ContextKind): Promise<Stored<T>[]> {
    const out: Stored<T>[] = [];
    for (const row of this.rows.values()) if (row.scope === scope && row.kind === kind) out.push({ record: structuredClone(row.record) as T, rev: row.rev, updatedAt: row.at });
    return out;
  }

  async get<T>(scope: string, kind: ContextKind, id: string): Promise<Stored<T> | null> {
    const row = this.rows.get(keyOf(scope, kind, id));
    return row ? { record: structuredClone(row.record) as T, rev: row.rev, updatedAt: row.at } : null;
  }

  async put<T>(scope: string, kind: ContextKind, id: string, record: T, expectedRev: number): Promise<number | null> {
    const key = keyOf(scope, kind, id);
    const current = this.rows.get(key)?.rev ?? 0;
    if (current !== expectedRev) return null;
    const rev = current + 1;
    const at = Date.now();
    const copy = structuredClone(record);
    this.append({ op: 'put', scope, kind, id, rev, at, record: copy });
    this.rows.set(key, { scope, kind, id, rev, at, record: copy });
    return rev;
  }

  async delete(scope: string, kind: ContextKind, id: string): Promise<void> {
    const key = keyOf(scope, kind, id);
    if (!this.rows.has(key)) return;
    this.rows.delete(key);
    this.append({ op: 'del', scope, kind, id });
  }
}

export class PostgresContextStore implements ContextStore {
  private readonly pool: PgPool;

  constructor(pool: PgPool) {
    this.pool = pool;
  }

  async list<T>(scope: string, kind: ContextKind): Promise<Stored<T>[]> {
    const { rows } = await this.pool.query<{ record: T; rev: number; updated_at: Date }>(
      'SELECT record, rev, updated_at FROM context_entities WHERE scope = $1 AND kind = $2', [scope, kind],
    );
    return rows.map((row) => ({ record: row.record, rev: row.rev, updatedAt: new Date(row.updated_at).getTime() }));
  }

  async get<T>(scope: string, kind: ContextKind, id: string): Promise<Stored<T> | null> {
    const { rows } = await this.pool.query<{ record: T; rev: number; updated_at: Date }>(
      'SELECT record, rev, updated_at FROM context_entities WHERE scope = $1 AND kind = $2 AND id = $3', [scope, kind, id],
    );
    const row = rows[0];
    return row ? { record: row.record, rev: row.rev, updatedAt: new Date(row.updated_at).getTime() } : null;
  }

  async put<T>(scope: string, kind: ContextKind, id: string, record: T, expectedRev: number): Promise<number | null> {
    const json = JSON.stringify(record);
    if (expectedRev === 0) {
      const result = await this.pool.query(
        `INSERT INTO context_entities (scope, kind, id, rev, record, updated_at) VALUES ($1, $2, $3, 1, $4::jsonb, now())
         ON CONFLICT (scope, kind, id) DO NOTHING`,
        [scope, kind, id, json],
      );
      return result.rowCount === 1 ? 1 : null;
    }
    const result = await this.pool.query(
      `UPDATE context_entities SET rev = rev + 1, record = $4::jsonb, updated_at = now() WHERE scope = $1 AND kind = $2 AND id = $3 AND rev = $5`,
      [scope, kind, id, json, expectedRev],
    );
    return result.rowCount === 1 ? expectedRev + 1 : null;
  }

  async delete(scope: string, kind: ContextKind, id: string): Promise<void> {
    await this.pool.query('DELETE FROM context_entities WHERE scope = $1 AND kind = $2 AND id = $3', [scope, kind, id]);
  }
}
