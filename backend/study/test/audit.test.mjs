import { test } from 'node:test';
import assert from 'node:assert/strict';
import { InMemoryAuditStore, buildAuditRecord } from '../src/planning/audit.ts';

const base = {
  projectId: 'p_audit',
  tenantId: 't_1',
  actor: 'user',
  artifactType: 'budget.xlsx',
  dataRevision: 3,
  templateVersion: null,
  exported: true,
};

test('审计记录保留生成人、项目、数据版本、模板版本、时间与是否导出', () => {
  const record = buildAuditRecord(base, 1_700_000_000_000);
  assert.equal(record.id.length > 0, true);
  assert.equal(record.projectId, 'p_audit');
  assert.equal(record.tenantId, 't_1');
  assert.equal(record.actor, 'user');
  assert.equal(record.artifactType, 'budget.xlsx');
  assert.equal(record.dataRevision, 3);
  assert.equal(record.templateVersion, null);
  assert.equal(record.exported, true);
  assert.equal(record.at, 1_700_000_000_000);
});

test('审计存储按项目过滤，互不串数据', () => {
  const store = new InMemoryAuditStore();
  store.record(base, 1);
  store.record({ ...base, projectId: 'p_other', artifactType: 'proposal.docx' }, 2);
  const mine = store.byProject('p_audit');
  assert.equal(mine.length, 1);
  assert.equal(mine[0].artifactType, 'budget.xlsx');
  assert.equal(store.byProject('p_missing').length, 0);
  assert.equal(store.list().length, 2);
});

test('缺项目或版本号非法时拒绝组装', () => {
  assert.throws(() => buildAuditRecord({ ...base, projectId: '' }, 1), /projectId/);
  assert.throws(() => buildAuditRecord({ ...base, dataRevision: 1.5 }, 1), /dataRevision/);
});

test('未导出的生成事件也留痕（exported=false）', () => {
  const store = new InMemoryAuditStore();
  store.record({ ...base, exported: false, artifactType: 'proposal.md' }, 5);
  const record = store.byProject('p_audit')[0];
  assert.equal(record.exported, false);
  assert.equal(record.artifactType, 'proposal.md');
});
