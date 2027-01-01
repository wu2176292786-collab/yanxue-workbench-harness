/** 标书常驻执行器：启动恢复（prepared 重跑 / submitting 按策略重排或判结果未知）与失败兜底。 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { InProcessBidExecutor } from '../src/bid/tasks/executor.ts';

class MemoryTaskStore {
  constructor() { this.tasks = new Map(); this.logs = new Map(); }
  async create(task) { this.tasks.set(task.taskId, structuredClone(task)); this.logs.set(task.taskId, []); }
  async patch(taskId, patch) {
    const cur = this.tasks.get(taskId);
    if (!cur) throw new Error('missing ' + taskId);
    Object.assign(cur, patch);
    cur.updatedAt = Date.now();
  }
  async log(taskId, message) {
    const lines = this.logs.get(taskId) ?? [];
    lines.push({ seq: lines.length + 1, at: Date.now(), message });
    this.logs.set(taskId, lines);
    return lines.length;
  }
  async get(taskId) { const t = this.tasks.get(taskId); return t ? structuredClone(t) : null; }
  async logSince(taskId, since) { const all = this.logs.get(taskId) ?? []; const lines = all.filter((l) => l.seq > since); return { lines, nextSince: lines.at(-1)?.seq ?? since, total: all.length }; }
  async list({ limit = 50, offset = 0 } = {}) { const all = [...this.tasks.values()].map((t) => structuredClone(t)); return { tasks: all.slice(offset, offset + limit), total: all.length }; }
  async close() {}
}

function fakeTask(id, state, taskType = 'bid_parse') {
  return { taskId: id, state, taskType, createdAt: 1, updatedAt: 1, request: {}, outputs: {}, exec: {}, progress: {} };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitState(store, id, states, timeoutMs = 1000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const t = await store.get(id);
    if (states.includes(t.state)) return t;
    if (Date.now() > deadline) assert.fail(`task ${id} stuck in ${t.state}`);
    await sleep(5);
  }
}

test('sweep executes prepared work, requeues recoverable submitting work, orphans unknown submissions, and reconciles terminal tasks', async () => {
  const store = new MemoryTaskStore();
  await store.create(fakeTask('t_prepared', 'prepared'));
  await store.create(fakeTask('t_requeue', 'submitting', 'bid_parse'));
  await store.create(fakeTask('t_orphan', 'submitting', 'bid_analyze'));
  await store.create(fakeTask('t_done', 'succeeded', 'bid_analyze'));

  const executed = [];
  const reconciled = [];
  const strategy = {
    matches: (task) => String(task.taskType).startsWith('bid_'),
    recoverSubmitting: (task) => (task.taskType === 'bid_parse' ? 'requeue' : 'orphaned'),
    async execute(task) {
      executed.push(task.taskId);
      await store.log(task.taskId, 'fake execute');
      await store.patch(task.taskId, { state: 'succeeded' });
    },
    async reconcileTerminal(task) { reconciled.push(task.taskId); },
  };
  const executor = new InProcessBidExecutor({ store, storage: {}, strategy });
  await executor.sweep();

  await waitState(store, 't_prepared', ['succeeded']);
  await waitState(store, 't_requeue', ['succeeded']);
  const orphan = await store.get('t_orphan');
  assert.equal(orphan.state, 'submission_unknown');
  assert.equal(orphan.errorCode, 'bid_generation_failed');
  assert.match(orphan.errorMessage, /结果未能确认/);
  assert.deepEqual(executed.sort(), ['t_prepared', 't_requeue']);
  assert.deepEqual(reconciled, ['t_done']);
  const logs = (await store.logSince('t_requeue', 0)).lines.map((l) => l.message);
  assert.ok(logs.some((m) => m.includes('重新排队')));
  await executor.close();
});

test('an executing strategy that throws or returns without a terminal state leaves the task failed', async () => {
  for (const mode of ['throw', 'return']) {
    const store = new MemoryTaskStore();
    await store.create(fakeTask(`t_${mode}_a`, 'prepared'));
    await store.create(fakeTask(`t_${mode}_b`, 'prepared'));
    const strategy = {
      matches: (task) => String(task.taskType).startsWith('bid_'),
      recoverSubmitting: () => 'orphaned',
      async execute(task) {
        if (mode === 'throw') throw new Error('boom');
        await store.patch(task.taskId, { state: 'submitting' });
      },
    };
    const executor = new InProcessBidExecutor({ store, storage: {}, strategy });
    await executor.sweep();
    const a = await waitState(store, `t_${mode}_a`, ['failed']);
    const b = await waitState(store, `t_${mode}_b`, ['failed']);
    assert.equal(a.errorCode, 'bid_generation_failed');
    assert.equal(b.errorCode, 'bid_generation_failed');
    await executor.close();
  }
});
