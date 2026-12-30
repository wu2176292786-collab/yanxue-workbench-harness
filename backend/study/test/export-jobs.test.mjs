import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createExportJobQueue } from '../src/planning/export-jobs.ts';

const input = {
  projectId: 'p_job',
  tenantId: 't_1',
  kind: 'budget.xlsx',
  inputRevision: 2,
  triggeredBy: 'user',
};

test('新建任务为 pending，不写下载地址与成果记录', () => {
  const queue = createExportJobQueue();
  const job = queue.create(input, 1000);
  assert.equal(job.status, 'pending');
  assert.equal(job.attempts, 0);
  assert.equal(job.downloadUrl, null);
  assert.equal(job.exported, false);
  assert.equal(job.inputRevision, 2);
});

test('任务流转：pending → running → done，完成才登记下载地址', () => {
  const queue = createExportJobQueue();
  const job = queue.create(input, 1000);
  queue.start(job.jobId, 1001);
  assert.equal(job.status, 'running');
  assert.equal(job.downloadUrl, null);
  queue.complete(job.jobId, '/files/budget.xlsx', 1002);
  assert.equal(job.status, 'done');
  assert.equal(job.downloadUrl, '/files/budget.xlsx');
  assert.equal(job.exported, true);
  assert.equal(job.finishedAt, 1002);
});

test('失败任务重试计数与可重试判定；达到上限后不可重试', () => {
  const queue = createExportJobQueue();
  const job = queue.create({ ...input, maxAttempts: 2 }, 1000);
  queue.start(job.jobId, 1001);
  queue.fail(job.jobId, '渲染超时', 1002);
  assert.equal(job.status, 'failed');
  assert.equal(job.attempts, 1);
  assert.equal(job.error, '渲染超时');
  assert.equal(job.downloadUrl, null);
  assert.equal(queue.retryable(job), true);

  queue.start(job.jobId, 1003);
  queue.fail(job.jobId, '二次失败', 1004);
  assert.equal(job.attempts, 2);
  assert.equal(queue.retryable(job), false);
});

test('非法状态转换被拒绝，不产生半成品记录', () => {
  const queue = createExportJobQueue();
  const pending = queue.create(input, 1000);
  assert.throws(() => queue.complete(pending.jobId, '/x', 1001), (e) => e.code === 'export_job_state');
  assert.throws(() => queue.fail(pending.jobId, 'x', 1001), (e) => e.code === 'export_job_state');

  queue.start(pending.jobId, 1002);
  queue.fail(pending.jobId, 'x', 1003);
  queue.start(pending.jobId, 1004); // 未达上限，允许重试
  queue.fail(pending.jobId, 'x', 1005);
  assert.throws(() => queue.start(pending.jobId, 1006), (e) => e.code === 'export_job_state');
});

test('失败与未完成任务都不暴露下载地址；任务按项目隔离', () => {
  const queue = createExportJobQueue();
  const a = queue.create(input, 1);
  const b = queue.create({ ...input, projectId: 'p_other' }, 2);
  queue.start(b.jobId, 3);
  queue.fail(b.jobId, 'boom', 4);
  assert.equal(a.downloadUrl, null);
  assert.equal(b.downloadUrl, null);
  assert.deepEqual(queue.list('p_job').map(j => j.jobId), [a.jobId]);
  assert.equal(queue.list('p_other').length, 1);
  assert.equal(queue.get('missing'), undefined);
});

test('未知任务与非法导出类型被拒绝', () => {
  const queue = createExportJobQueue();
  assert.throws(() => queue.start('nope', 1), (e) => e.code === 'export_job_not_found');
  assert.throws(() => queue.create({ ...input, kind: 'unknown.pdf' }, 1), (e) => e.code === 'export_kind_unknown');
});
