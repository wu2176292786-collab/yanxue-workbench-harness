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
import { AsyncLocalStorage } from 'node:async_hooks';
import type { PoolClient } from 'pg';
import type { PgPool } from '../db/pool.ts';

export type ContextKind = 'supplier' | 'service' | 'quote' | 'import' | 'reference' | 'chunks' | 'profile'
  // 学习引擎（learning/model.ts）。learning_queue 只存在系统作用域 system:learning。
  | 'learning_memory' | 'learning_method' | 'learning_ledger' | 'learning_review' | 'learning_settings' | 'learning_queue';

export interface Stored<T> { record: T; rev: number; updatedAt: number }

export interface ContextStore {
  /** 同一业务作用域的短事务。内部只做存储操作，模型调用必须在事务之外。 */
  transaction<T>(scope: string, run: () => Promise<T>): Promise<T>;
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

  private batch = new AsyncLocalStorage<{ scope: string; changes: Map<string, Line> }>();
  private tail: Promise<void> = Promise.resolve();

  constructor(filePath: string) {
    this.filePath = filePath;
    mkdirSync(dirname(filePath), { recursive: true });
    if (existsSync(filePath)) {
      const contents = readFileSync(filePath, 'utf8');
      for (const raw of contents.split('\n')) {
        if (!raw.trim()) continue;
        let line: Line | { op: 'batch'; changes: Line[] };
        try { line = JSON.parse(raw); } catch { continue; }
        this.lines += 1;
        if (line.op === 'batch') {
          for (const change of line.changes) this.apply(change);
        } else this.apply(line);
      }
      // 进程退出时的半行不能吞掉下一次完整提交。
      if (contents && !contents.endsWith('\n')) appendFileSync(filePath, '\n');
      this.compactIfNeeded();
    }
  }

  private apply(line: Line): void {
    const key = keyOf(line.scope, line.kind, line.id);
    if (line.op === 'del') this.rows.delete(key);
    else this.rows.set(key, { ...line, rev: line.rev ?? 1, at: line.at ?? 0, record: line.record });
  }

  // JSONL 仅支持单进程写。事务内读取自己的暂存值，落盘成功才公布，重启按整行回放。
  async transaction<T>(scope: string, run: () => Promise<T>): Promise<T> {
    const active = this.batch.getStore();
    if (active) {
      if (scope !== active.scope) throw new Error('nested context scope mismatch');
      return run();
    }
    const prior = this.tail;
    let release!: () => void;
    this.tail = new Promise<void>(resolve => { release = resolve; });
    await prior;
    try {
      const changes = new Map<string, Line>();
      const result = await this.batch.run({ scope, changes }, run);
      if (changes.size) this.commit([...changes.values()]);
      return result;
    } finally {
      release();
    }
  }

  private compactIfNeeded(): void {
    if (this.lines <= Math.max(500, this.rows.size * 10)) return;
    const tmp = `${this.filePath}.tmp`;
    writeFileSync(tmp, [...this.rows.values()].map((row) => JSON.stringify({ op: 'put', scope: row.scope, kind: row.kind, id: row.id, rev: row.rev, at: row.at, record: row.record })).join('\n') + (this.rows.size ? '\n' : ''));
    renameSync(tmp, this.filePath);
    this.lines = this.rows.size;
  }

  private commit(changes: Line[]): void {
    // 压缩只处理已提交状态；避免刚追加的行被尚未更新的内存快照覆盖。
    this.compactIfNeeded();
    const line = changes.length === 1 ? changes[0] : { op: 'batch', changes };
    appendFileSync(this.filePath, JSON.stringify(line) + '\n');
    this.lines += 1;
    for (const change of changes) this.apply(change);
  }

  private append(line: Line): void {
    const staged = this.batch.getStore();
    if (staged) staged.changes.set(keyOf(line.scope, line.kind, line.id), line);
    else this.commit([line]);
  }

  async list<T>(scope: string, kind: ContextKind): Promise<Stored<T>[]> {
    const out = new Map<string, Stored<T>>();
    const staged = this.batch.getStore()?.changes;
    for (const row of this.rows.values()) {
      if (row.scope === scope && row.kind === kind) out.set(row.id, { record: structuredClone(row.record) as T, rev: row.rev, updatedAt: row.at });
    }
    if (staged) for (const row of staged.values()) {
      if (row.scope !== scope || row.kind !== kind) continue;
      if (row.op === 'del') out.delete(row.id);
      else out.set(row.id, { record: structuredClone(row.record) as T, rev: row.rev!, updatedAt: row.at! });
    }
    return [...out.values()];
  }

  async get<T>(scope: string, kind: ContextKind, id: string): Promise<Stored<T> | null> {
    const key = keyOf(scope, kind, id);
    const staged = this.batch.getStore()?.changes.get(key);
    if (staged?.op === 'del') return null;
    const row = staged ?? this.rows.get(key);
    return row ? { record: structuredClone(row.record) as T, rev: row.rev!, updatedAt: row.at! } : null;
  }

  async put<T>(scope: string, kind: ContextKind, id: string, record: T, expectedRev: number): Promise<number | null> {
    const key = keyOf(scope, kind, id);
    const staged = this.batch.getStore()?.changes.get(key);
    const current = staged?.op === 'del' ? 0 : staged?.rev ?? this.rows.get(key)?.rev ?? 0;
    if (current !== expectedRev) return null;
    const rev = current + 1;
    const at = Date.now();
    const copy = structuredClone(record);
    this.append({ op: 'put', scope, kind, id, rev, at, record: copy });
    return rev;
  }

  async delete(scope: string, kind: ContextKind, id: string): Promise<void> {
    const key = keyOf(scope, kind, id);
    if (!this.rows.has(key) && !this.batch.getStore()?.changes.has(key)) return;
    this.append({ op: 'del', scope, kind, id });
  }
}

export class PostgresContextStore implements ContextStore {
  private readonly pool: PgPool;

  constructor(pool: PgPool) {
    this.pool = pool;
  }

  private tx = new AsyncLocalStorage<{ scope: string; client: PoolClient }>();
  private get db() { return this.tx.getStore()?.client ?? this.pool; }

  async transaction<T>(scope: string, run: () => Promise<T>): Promise<T> {
    const active = this.tx.getStore();
    if (active) {
      if (scope !== active.scope) throw new Error('nested context scope mismatch');
      return run();
    }
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      // 同一租户的学习事务串行，涵盖该租户在系统队列里的指针，跨实例有效。
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', ['learning:' + scope]);
      const result = await this.tx.run({ scope, client }, run);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async list<T>(scope: string, kind: ContextKind): Promise<Stored<T>[]> {
    const { rows } = await this.db.query<{ record: T; rev: number; updated_at: Date }>(
      'SELECT record, rev, updated_at FROM context_entities WHERE scope = $1 AND kind = $2', [scope, kind],
    );
    return rows.map((row) => ({ record: row.record, rev: row.rev, updatedAt: new Date(row.updated_at).getTime() }));
  }

  async get<T>(scope: string, kind: ContextKind, id: string): Promise<Stored<T> | null> {
    const { rows } = await this.db.query<{ record: T; rev: number; updated_at: Date }>(
      'SELECT record, rev, updated_at FROM context_entities WHERE scope = $1 AND kind = $2 AND id = $3', [scope, kind, id],
    );
    const row = rows[0];
    return row ? { record: row.record, rev: row.rev, updatedAt: new Date(row.updated_at).getTime() } : null;
  }

  async put<T>(scope: string, kind: ContextKind, id: string, record: T, expectedRev: number): Promise<number | null> {
    const json = JSON.stringify(record);
    if (expectedRev === 0) {
      const result = await this.db.query(
        `INSERT INTO context_entities (scope, kind, id, rev, record, updated_at) VALUES ($1, $2, $3, 1, $4::jsonb, now())
         ON CONFLICT (scope, kind, id) DO NOTHING`,
        [scope, kind, id, json],
      );
      return result.rowCount === 1 ? 1 : null;
    }
    const result = await this.db.query(
      `UPDATE context_entities SET rev = rev + 1, record = $4::jsonb, updated_at = now() WHERE scope = $1 AND kind = $2 AND id = $3 AND rev = $5`,
      [scope, kind, id, json, expectedRev],
    );
    return result.rowCount === 1 ? expectedRev + 1 : null;
  }

  async delete(scope: string, kind: ContextKind, id: string): Promise<void> {
    await this.db.query('DELETE FROM context_entities WHERE scope = $1 AND kind = $2 AND id = $3', [scope, kind, id]);
  }
}
