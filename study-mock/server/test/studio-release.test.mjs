import assert from 'node:assert/strict';
import test from 'node:test';
import { template, verify } from '../artwork/release.mjs';

test('生产验收表空白拒绝，双人审核、分组门槛、压测、打样分别生效', () => {
  const r = template();
  assert.equal(verify(r).pass, false);
  Object.assign(r, { revision: 'test', technicalPass: true, technicalReport: 'fixture' });
  r.reviews.forEach((sample, i) =>
    Object.assign(sample, {
      sourceId: String(i),
      authorized: true,
      criticalErrors: 0,
      proof: 'fixture',
      decision: '采用',
      reviewers: [
        { name: 'A', approved: true },
        { name: 'B', approved: true },
      ],
    })
  );
  r.prints.forEach((p) => Object.assign(p, { proof: 'fixture', passed: true }));
  Object.assign(r.cloud, {
    jobs: 30,
    inputPixels: 1000000,
    p95Ms: 10000,
    rssFraction: 0.7,
    failures: 0,
    oom: 0,
    paidCalls: 0,
    crossProjectReads: 0,
    rejectedConcurrent: true,
    proof: 'fixture',
  });
  assert.equal(verify(r).pass, true);
  for (const change of [
    (a) => (a.reviews[0].criticalErrors = 1),
    (a) => (a.reviews[0].reviewers[0].name = 'B'),
    (a) => (a.reviews[0].sourceId = '1'),
    (a) => a.cloud.p95Ms++,
    (a) => a.cloud.paidCalls++,
    (a) => a.prints.pop(),
    (a) => a.reviews.slice(0, 2).forEach((s) => (s.decision = '退回')),
    (a) => a.reviews.forEach((s) => (s.decision = '保留原图')),
  ]) {
    const bad = structuredClone(r);
    change(bad);
    assert.equal(verify(bad).pass, false);
  }
});
