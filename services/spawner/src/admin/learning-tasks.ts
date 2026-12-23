import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { withTransaction, type Queryable } from '../db.ts';
import { writeAudit } from '../audit.ts';
import { AppError } from '../errors.ts';
import { callLearning, type LearningConfig } from './learning.ts';

type Action = 'disable' | 'enable' | 'exit';
interface Task {
  request_id: string;
  user_id: string;
  tenant_id: string;
  action: Action;
  actor: string;
  reason: string;
}

/** 旧库仍可使用普通登录和账号停用。删除前必须能记录独立于 users 行的退出任务。 */
export async function hasLearningTasks(db: Queryable) {
  const { rows } = await db.query<{ available: boolean }>(`SELECT
    to_regclass('learning_account_tasks') IS NOT NULL AND
    EXISTS (SELECT FROM schema_migrations WHERE version = '016_learning_account_tasks.sql') AS available`);
  return rows[0]?.available === true;
}

export function migrationRequired() {
  return new AppError('service_unavailable', { message: '学习账号任务表尚未就绪，请先执行 Spawner 迁移 016。' });
}

export async function enqueueLearningTask(db: Queryable, user: { id: string; tenant_id: string },
  action: Action, actor: string, reason: string) {
  const requestId = randomUUID();
  await db.query(`INSERT INTO learning_account_tasks (request_id, user_id, tenant_id, action, actor, reason)
                  VALUES ($1,$2,$3,$4,$5,$6)`, [requestId, user.id, user.tenant_id, action, actor, reason]);
  return requestId;
}

export async function listLearningTasks(pool: Pool) {
  if (!await hasLearningTasks(pool)) throw migrationRequired();
  const { rows } = await pool.query(`SELECT request_id AS "requestId", user_id AS "userId", action, attempts,
      created_at AS "createdAt", next_attempt_at AS "nextAttemptAt" FROM learning_account_tasks ORDER BY id LIMIT 100`);
  return { items: rows };
}

/** 每个账号仅投递队首。只锁任务行，账号事务已提交；进程中断由 PG 释放锁。
 * 后端按原 requestId 幂等，响应丢失或本地提交失败均可安全重发。 */
export async function deliverLearningTask(pool: Pool, config: LearningConfig, requestId?: string, retryBy?: string) {
  return withTransaction(pool, async db => {
    const { rows } = await db.query<Task>(`SELECT t.* FROM learning_account_tasks t
      WHERE (CASE WHEN $1::text IS NULL THEN t.next_attempt_at <= now() ELSE t.request_id = $1 END)
        AND NOT EXISTS (SELECT 1 FROM learning_account_tasks earlier WHERE earlier.user_id = t.user_id AND earlier.id < t.id)
      ORDER BY t.next_attempt_at, t.id LIMIT 1 FOR UPDATE OF t SKIP LOCKED`, [requestId ?? null]);
    const task = rows[0];
    if (!task) {
      if (!requestId) return null;
      const pending = await db.query('SELECT 1 FROM learning_account_tasks WHERE request_id = $1', [requestId]);
      if (pending.rowCount) throw new AppError('revision_conflict', { message: '请先等待或重试此账号更早的任务。' });
      if (retryBy) throw new AppError('not_found');
      return 'completed'; // 已由另一工作进程确认。
    }
    const { request_id, user_id, tenant_id, action, actor, reason } = task;
    const receipt = await callLearning(config, { action, actor, tenantId: tenant_id, reason, requestId: request_id })
      .catch(() => null);
    const done = receipt !== null; // callLearning 已核对编号、操作与完成状态。
    if (done) {
      await db.query('DELETE FROM learning_account_tasks WHERE request_id = $1', [request_id]);
    } else {
      await db.query(`UPDATE learning_account_tasks SET attempts = attempts + 1,
        next_attempt_at = now() + interval '30 seconds' * power(2, least(attempts, 6)) WHERE request_id = $1`, [request_id]);
    }
    const status = done ? 'completed' : 'pending';
    await writeAudit(db, { action: 'learning.sync', actorUserId: actor, targetType: 'user', targetId: user_id,
      metadata: { action, requestId: request_id, status, retryBy,
        membershipRevision: done && Number.isSafeInteger(receipt.membershipRevision) ? receipt.membershipRevision : undefined } });
    return status;
  });
}

export function startLearningWorker(pool: Pool, config: LearningConfig) {
  let running = false;
  let stopped = false;
  async function tick() {
    if (running || stopped) return;
    running = true;
    try {
      for (let i = 0; i < 20 && !stopped; i++) {
        if (!await deliverLearningTask(pool, config)) break;
      }
    } catch {
      console.error('[learning] 账号同步任务暂不可用，请检查数据库和迁移');
    } finally {
      running = false;
    }
  }
  void tick();
  const timer = setInterval(tick, 30_000);
  timer.unref();
  return () => { stopped = true; clearInterval(timer); };
}
