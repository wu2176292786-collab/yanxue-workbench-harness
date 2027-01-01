/**
 * Durable task executor for the bid lane. The TaskStore is the source of truth;
 * this executor only schedules work and reconciles unfinished records on boot.
 * Deployment boundary: one study-backend process (same as the in-process locks).
 */
import type { StorageDriver } from '../../storage/index.ts';
import { withTaskLock } from './locks.ts';
import type { GenerationTask, TaskStore } from './task-store.ts';
import type { TaskStrategy } from './types.ts';

const TERMINAL = new Set(['succeeded', 'failed', 'cancelled', 'submission_unknown']);

export class InProcessBidExecutor {
  private readonly store: TaskStore;
  private readonly strategy: TaskStrategy;
  private readonly ctx: { store: TaskStore; storage: StorageDriver };
  private readonly pending: string[] = [];
  private readonly queued = new Set<string>();
  private ready = false;
  private draining = false;
  private closed = false;

  constructor(opts: { store: TaskStore; storage: StorageDriver; strategy: TaskStrategy }) {
    this.store = opts.store;
    this.strategy = opts.strategy;
    this.ctx = { store: opts.store, storage: opts.storage };
  }

  async schedule(taskId: string): Promise<void> {
    if (this.closed) return;
    if (this.queued.has(taskId)) return;
    this.queued.add(taskId);
    this.pending.push(taskId);
    if (this.ready) void this.drain();
  }

  /** Finish reconciliation before consumers start: no worker may claim a task mid-sweep. */
  async sweep(): Promise<void> {
    let offset = 0;
    const page = 200;
    for (;;) {
      const { tasks } = await this.store.list({ limit: page, offset });
      for (const task of tasks) {
        if (TERMINAL.has(task.state)) {
          try { await this.strategy.reconcileTerminal?.(task, this.ctx); } catch (err) { console.error('[bid] terminal reconcile failed:', (err as Error).name); }
          continue;
        }
        if (task.state === 'prepared') {
          await this.schedule(task.taskId);
          continue;
        }
        if (task.state !== 'submitting' || !this.strategy.matches(task)) continue;
        const recovery = this.strategy.recoverSubmitting(task);
        await withTaskLock(task.taskId, async () => {
          const cur = await this.store.get(task.taskId);
          if (!cur || cur.state !== 'submitting') return;
          if (recovery === 'requeue') {
            await this.store.log(task.taskId, '进程重启后重新排队');
            await this.store.patch(task.taskId, { state: 'prepared' });
            this.queued.delete(task.taskId);
            this.pending.push(task.taskId);
          } else {
            await this.store.log(task.taskId, '进程重启时任务处于提交中，结果未知，不会自动重试');
            await this.store.patch(task.taskId, {
              state: 'submission_unknown',
              errorCode: 'bid_generation_failed',
              errorMessage: '模型请求可能已提交并计费，结果未能确认',
              error: { message: '模型请求可能已提交并计费，结果未能确认', nextStep: 'unknown' },
            });
          }
        });
      }
      if (tasks.length < page) break;
      offset += page;
    }
    this.ready = true;
    void this.drain();
  }

  private async drain(): Promise<void> {
    if (this.draining || this.closed) return;
    this.draining = true;
    try {
      for (;;) {
        const taskId = this.pending.shift();
        if (!taskId) break;
        try {
          const task = await this.store.get(taskId);
          if (!task || TERMINAL.has(task.state) || !this.strategy.matches(task)) continue;
          await this.strategy.execute(task, this.ctx);
          const after = await this.store.get(taskId);
          if (after && !TERMINAL.has(after.state)) {
            await withTaskLock(taskId, async () => {
              const cur = await this.store.get(taskId);
              if (!cur || TERMINAL.has(cur.state)) return;
              await this.store.log(taskId, '任务执行结束但未落定终态，已标记失败');
              await this.store.patch(taskId, { state: 'failed', errorCode: 'bid_generation_failed', errorMessage: '任务执行异常终止' });
            });
          }
        } catch (err) {
          console.error('[bid] task execution failed:', (err as Error).name);
          await withTaskLock(taskId, async () => {
            const cur = await this.store.get(taskId);
            if (!cur || TERMINAL.has(cur.state)) return;
            await this.store.log(taskId, '任务执行异常终止');
            await this.store.patch(taskId, { state: 'failed', errorCode: 'bid_generation_failed', errorMessage: '任务执行异常终止' });
          }).catch(() => undefined);
        } finally {
          this.queued.delete(taskId);
        }
      }
    } finally {
      this.draining = false;
      if (this.ready && this.pending.length && !this.closed) void this.drain();
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    this.pending.length = 0;
  }
}

export function pluginStrategyMatches(task: GenerationTask): boolean {
  return typeof task.taskType === 'string' && task.taskType.startsWith('bid_');
}
