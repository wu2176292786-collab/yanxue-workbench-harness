/**
 * M0 路由级覆盖：外发文件审计日志登记、异步导出任务骨架与 Feature Flag 开关。
 * 全程本地模拟，不连数据库、不调模型。
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { fresh, createProject, A, B } from './context-helpers.mjs';

const FLAGS_ON = JSON.stringify({ default: { exportAudit: true, asyncExport: true } });
const FLAGS_OFF = JSON.stringify({ default: { exportAudit: false, asyncExport: false } });

async function seedBudget(call, base) {
  const res = await call('PATCH', `${base}`, {
    expectedRevision: 0,
    requirements: { students: 180, teachers: 12 },
    budget: { upsert: [{ category: 'catering', name: '午餐', quantity: 100, unit: '人餐', unitPrice: '40' }] },
  });
  assert.equal(res.statusCode, 200, res.body);
  return res.json();
}

after(() => { delete process.env.YX_FEATURE_FLAGS; });

test('开关开启：导出后登记审计记录，任务可登记为 pending 并可查询', async () => {
  process.env.YX_FEATURE_FLAGS = FLAGS_ON;
  const { app, call } = fresh();
  try {
    const id = await createProject(app, A);
    const base = `/api/projects/${id}/planning`;
    const snap = await seedBudget(call, base);

    const exported = await call('GET', `${base}/export/budget.xlsx`);
    assert.equal(exported.statusCode, 200, exported.body);

    const audit = await call('GET', `${base}/export/audit`);
    assert.equal(audit.statusCode, 200, audit.body);
    const records = audit.json().records;
    assert.equal(records.length, 1);
    assert.equal(records[0].artifactType, 'budget.xlsx');
    assert.equal(records[0].exported, true);
    assert.equal(records[0].dataRevision, snap.revision);
    assert.equal(records[0].actor, 'user');

    const created = await call('POST', `${base}/export/jobs`, { kind: 'budget.xlsx' });
    assert.equal(created.statusCode, 200, created.body);
    const job = created.json().job;
    assert.equal(job.status, 'pending');
    assert.equal(job.inputRevision, snap.revision);
    assert.equal(job.downloadUrl, null);

    const detail = await call('GET', `${base}/export/jobs/${job.jobId}`);
    assert.equal(detail.statusCode, 200, detail.body);
    assert.equal(detail.json().job.jobId, job.jobId);

    const list = await call('GET', `${base}/export/jobs`);
    assert.equal(list.json().jobs.length, 1);
  } finally { await app.close(); }
});

test('开关关闭：审计与异步任务接口返回 503，回落同步导出', async () => {
  process.env.YX_FEATURE_FLAGS = FLAGS_OFF;
  const { app, call } = fresh();
  try {
    const id = await createProject(app, A);
    const base = `/api/projects/${id}/planning`;
    await seedBudget(call, base);
    const audit = await call('GET', `${base}/export/audit`);
    assert.equal(audit.statusCode, 503);
    const jobs = await call('GET', `${base}/export/jobs`);
    assert.equal(jobs.statusCode, 503);
    const create = await call('POST', `${base}/export/jobs`, { kind: 'budget.xlsx' });
    assert.equal(create.statusCode, 503);
  } finally { await app.close(); }
});

test('审计记录按项目隔离，另一租户看不到本项目记录', async () => {
  process.env.YX_FEATURE_FLAGS = FLAGS_ON;
  const { app, call } = fresh();
  try {
    const id = await createProject(app, A);
    const base = `/api/projects/${id}/planning`;
    await seedBudget(call, base);
    await call('GET', `${base}/export/budget.xlsx`);
    const audit = await call('GET', `${base}/export/audit`, undefined, B);
    assert.equal(audit.statusCode, 404, audit.body);
  } finally { await app.close(); }
});
