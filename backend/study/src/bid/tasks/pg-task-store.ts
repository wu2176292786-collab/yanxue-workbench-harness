/**
 * PostgreSQL task store — same behavioral contract as JsonlTaskStore.
 *
 * Row layout (migrations/001_initial.sql):
 *   id, state, user_id          — indexed columns for scan/query
 *   request, outputs            — indexed-ish JSONB copies (kept in sync with body)
 *   task_body                   — the FULL GenerationTask as jsonb; reads never join
 *   log                         — jsonb array of {seq, at, message}; per-task cursor
 *   created_at, updated_at      — timestamptz for ordering (task_body keeps epoch ms)
 *
 * Shallow-merge patch semantics need a read-modify-write. A per-task promise
 * mutex serializes patch/log within this process (single-process deployment;
 * cross-process concurrency is out of scope for phase 1).
 */
import type { PgPool } from '../../db/pool.ts';
import type { GenerationTask, TaskLogLine, TaskStore } from './task-store.ts';

export class PostgresTaskStore implements TaskStore {
  private readonly pool: PgPool;
  private queues = new Map<string, Promise<unknown>>();

  constructor(pool: PgPool) {
    this.pool = pool;
  }

  async init(): Promise<void> {
    await this.pool.query('SELECT 1');
  }

  /** Serialize mutations per taskId — read-modify-write must not interleave. */
  private enqueue<T>(taskId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.queues.get(taskId) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    this.queues.set(taskId, next.catch(() => undefined));
    return next;
  }

  async create(task: GenerationTask): Promise<void> {
    await this.pool.query(
      `INSERT INTO tasks (id, state, user_id, request, outputs, task_body, log, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, '[]'::jsonb, to_timestamp($7 / 1000.0), to_timestamp($7 / 1000.0))`,
      [
        task.taskId,
        task.state,
        task.userId ?? null,
        JSON.stringify(task.request),
        JSON.stringify(task.outputs),
        JSON.stringify(task),
        task.createdAt,
      ],
    );
  }

  async patch(taskId: string, patch: Record<string, unknown>): Promise<void> {
    await this.enqueue(taskId, async () => {
      const client = await this.pool.connect();
      try {
        await client.query('BEGIN');
        const { rows } = await client.query<{ task_body: GenerationTask }>('SELECT task_body FROM tasks WHERE id = $1 FOR UPDATE', [taskId]);
        const task = rows[0]?.task_body;
        if (!task) throw new Error(`patch: no task ${taskId}`);
        Object.assign(task, patch);
        task.updatedAt = Date.now();
        await client.query(
          `UPDATE tasks SET state = $2, user_id = $3, request = $4, outputs = $5, task_body = $6, updated_at = NOW() WHERE id = $1`,
          [task.taskId, task.state, task.userId ?? null, JSON.stringify(task.request), JSON.stringify(task.outputs), JSON.stringify(task)],
        );
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    });
  }

  async log(taskId: string, message: string): Promise<number> {
    return this.enqueue(taskId, async () => {
      const client = await this.pool.connect();
      try {
        await client.query('BEGIN');
        const { rows } = await client.query<{ log: TaskLogLine[] }>('SELECT log FROM tasks WHERE id = $1 FOR UPDATE', [taskId]);
        const row = rows[0];
        if (!row) throw new Error(`log: no task ${taskId}`);
        const log = row.log ?? [];
        const seq = (log[log.length - 1]?.seq ?? 0) + 1;
        log.push({ seq, at: Date.now(), message });
        await client.query('UPDATE tasks SET log = $2, updated_at = NOW() WHERE id = $1', [taskId, JSON.stringify(log)]);
        await client.query('COMMIT');
        return seq;
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    });
  }

  async get(taskId: string): Promise<GenerationTask | null> {
    const { rows } = await this.pool.query<{ task_body: GenerationTask }>(
      'SELECT task_body FROM tasks WHERE id = $1',
      [taskId],
    );
    const row = rows[0];
    return row ? structuredClone(row.task_body) : null;
  }

  async logSince(taskId: string, since: number): Promise<{ lines: TaskLogLine[]; nextSince: number; total: number }> {
    const { rows } = await this.pool.query<{ log: TaskLogLine[] }>(
      'SELECT log FROM tasks WHERE id = $1',
      [taskId],
    );
    const all: TaskLogLine[] = rows[0]?.log ?? [];
    const lines = all.filter((l) => l.seq > since);
    const total = all.length;
    return { lines, nextSince: total, total };
  }

  async list(
    opts: { limit?: number; offset?: number; userId?: string | null; excludeTaskTypePrefix?: string } = {},
  ): Promise<{ tasks: GenerationTask[]; total: number }> {
    const limit = Math.min(opts.limit ?? 50, 200);
    const offset = opts.offset ?? 0;
    // Filters are applied in SQL BEFORE count/pagination so `total` and page
    // offsets never include excluded task types (e.g. bid_*).
    const conds: string[] = [];
    const filterArgs: unknown[] = [];
    if (opts.userId !== undefined && opts.userId !== null) {
      filterArgs.push(opts.userId);
      conds.push(`user_id = $${filterArgs.length}`);
    }
    if (opts.excludeTaskTypePrefix) {
      // Escape LIKE wildcards in the literal prefix, then append '%'.
      const escaped = opts.excludeTaskTypePrefix.replace(/[%_]/g, (m) => `\\${m}`);
      filterArgs.push(`${escaped}%`);
      conds.push(`COALESCE(task_body->>'taskType', '') NOT LIKE $${filterArgs.length}`);
    }
    const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
    const listArgs: unknown[] = [...filterArgs, limit, offset];
    const limIdx = `$${filterArgs.length + 1}`;
    const offIdx = `$${filterArgs.length + 2}`;
    const countResult = await this.pool.query<{ count: string }>(
      `SELECT COUNT(*) AS count FROM tasks ${where}`,
      filterArgs,
    );
    const { rows } = await this.pool.query<{ task_body: GenerationTask }>(
      `SELECT task_body FROM tasks ${where} ORDER BY created_at DESC, id DESC LIMIT ${limIdx} OFFSET ${offIdx}`,
      listArgs,
    );
    return {
      tasks: rows.map((r) => structuredClone(r.task_body)),
      total: Number(countResult.rows[0]?.count ?? 0),
    };
  }

  private async readBody(taskId: string): Promise<GenerationTask | null> {
    const { rows } = await this.pool.query<{ task_body: GenerationTask }>(
      'SELECT task_body FROM tasks WHERE id = $1',
      [taskId],
    );
    return rows[0]?.task_body ?? null;
  }

  private async writeBody(task: GenerationTask): Promise<void> {
    await this.pool.query(
      `UPDATE tasks
       SET state = $2, user_id = $3, request = $4, outputs = $5, task_body = $6, updated_at = NOW()
       WHERE id = $1`,
      [
        task.taskId,
        task.state,
        task.userId ?? null,
        JSON.stringify(task.request),
        JSON.stringify(task.outputs),
        JSON.stringify(task),
      ],
    );
  }

  async close(): Promise<void> {
    // Pool lifecycle is owned by the caller (db/pool.ts), not the store.
  }
}
