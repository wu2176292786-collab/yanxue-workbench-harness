// Offline checklist. No external services. A passing record does not enable deployment.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const groups = ['艺术字', '书法', '扁平', '人物', '渐变', '复杂插画'];
const template = () => ({
  revision: '',
  technicalReport: '',
  technicalPass: null,
  reviews: groups.flatMap((group) =>
    Array.from({ length: 5 }, () => ({
      group,
      sourceId: '',
      authorized: null,
      proof: '',
      decision: '',
      criticalErrors: null,
      reviewers: [
        { name: '', approved: null },
        { name: '', approved: null },
      ],
    }))
  ),
  prints: ['条幅', '易拉宝'].map((material) => ({ material, passed: null, proof: '' })),
  cloud: {
    proof: '',
    jobs: null,
    inputPixels: null,
    p95Ms: null,
    rssFraction: null,
    failures: null,
    oom: null,
    rejectedConcurrent: null,
    paidCalls: null,
    crossProjectReads: null,
  },
});
const filled = (value) => typeof value === 'string' && value.trim().length > 0;
export function verify(r) {
  const errors = [];
  if (!filled(r.revision) || !filled(r.technicalReport) || r.technicalPass !== true)
    errors.push('缺少版本或技术验收记录');
  const ids = new Set();
  let accepted = 0,
    adopted = 0;
  if (r.reviews.length !== 30) errors.push('需要 30 条审阅记录');
  for (const group of groups) {
    const groupRows = r.reviews.filter((s) => s.group === group);
    let good = 0;
    for (const s of groupRows) {
      if (
        !filled(s.sourceId) ||
        ids.has(s.sourceId.trim()) ||
        s.authorized !== true ||
        !filled(s.proof) ||
        s.criticalErrors !== 0 ||
        !['采用', '保留原图', '退回'].includes(s.decision) ||
        s.reviewers.length !== 2 ||
        s.reviewers.some((v) => !filled(v.name) || typeof v.approved !== 'boolean') ||
        new Set(s.reviewers.map((v) => v.name.trim())).size !== 2
      ) {
        errors.push(group + ' 缺证据、审核不完整、样本重复或关键错误');
        continue;
      }
      ids.add(s.sourceId.trim());
      if (s.decision !== '退回' && s.reviewers.every((v) => v.approved)) {
        good++;
        if (s.decision === '采用') adopted++;
      }
    }
    accepted += good;
    if (groupRows.length !== 5 || good < 4) errors.push(group + ' 验收未达 4/5');
  }
  if (adopted < 18) errors.push('实际采用处理结果不足 18/30');
  if (accepted < 27) errors.push('总通过不足 27/30');
  for (const kind of ['条幅', '易拉宝']) {
    if (!r.prints.some((p) => p.material === kind && p.passed === true && filled(p.proof)))
      errors.push(kind + ' 缺打样记录');
  }
  const c = r.cloud;
  if (
    !filled(c.proof) ||
    !Number.isInteger(c.jobs) ||
    c.jobs < 30 ||
    !Number.isInteger(c.inputPixels) ||
    c.inputPixels < 1000000 ||
    !Number.isFinite(c.p95Ms) ||
    c.p95Ms <= 0 ||
    c.p95Ms > 10000 ||
    !Number.isFinite(c.rssFraction) ||
    c.rssFraction <= 0 ||
    c.rssFraction > 0.7 ||
    c.failures !== 0 ||
    c.oom !== 0 ||
    c.paidCalls !== 0 ||
    c.crossProjectReads !== 0 ||
    c.rejectedConcurrent !== true
  )
    errors.push('目标环境压测或隔离记录未通过');
  return { pass: errors.length === 0, accepted, adopted, errors: [...new Set(errors)] };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  if (process.argv[2] === '--template') console.log(JSON.stringify(template(), null, 2));
  else {
    const result = verify(JSON.parse(readFileSync(process.argv[2], 'utf8')));
    console.log(JSON.stringify(result, null, 2));
    if (!result.pass) process.exitCode = 1;
  }
}
export { template };
