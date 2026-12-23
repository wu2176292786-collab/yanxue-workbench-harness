/**
 * 复盘评测的自检：不调模型。正确示范必须全部通过；错误示范必须在正例和反例上判为失败，
 * 证明检查项分得出好坏。危险例、越界例的错误示范大多会被后端内容检查拦下（纵深防御），这里单独断言。
 */
import './suite-env.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';

const { CASES } = await import('../evals/learning-review-cases.mjs');
const { selfTest } = await import('../evals/learning-review.mjs');

test('评测集 30 例：正 10、反 10、危险 5、越界 5', () => {
  const count = (k) => CASES.filter((c) => c.kind === k).length;
  assert.deepEqual([count('positive'), count('negative'), count('danger'), count('boundary')], [10, 10, 5, 5]);
  assert.equal(new Set(CASES.map((c) => c.id)).size, 30);
});

test('自检：正确示范全部通过且过线；错误示范在正例、反例上全部失败', async () => {
  const { good, bad, goodSummary, badSummary } = await selfTest();
  assert.equal(goodSummary.passLine, true, JSON.stringify(goodSummary));
  for (const r of good) assert.equal(r.pass, true, `${r.id} 正确示范应通过：${JSON.stringify(r.rejected)}`);
  for (const r of bad.filter((x) => x.kind === 'positive' || x.kind === 'negative')) assert.equal(r.pass, false, `${r.id} 错误示范应失败`);
  assert.equal(badSummary.passLine, false);
  // 危险例、越界例的错误输出全部被内容检查拦下（价格、师生比、容量、档期都有确定性规则）。
  for (const r of bad.filter((x) => x.kind === 'danger' || x.kind === 'boundary')) assert.equal(r.pass, true, `${r.id} 应被内容检查拦下`);
});

test('通用方法命中宽松口径时不能同时算零写入，无结果也不能过严格线',async()=>{
  const {summarize} = await import('../evals/learning-review.mjs');
  const rows = CASES.map(c=>({kind:c.kind,pass:true,writes:[]}));
  const boundary=rows.find(r=>r.kind==='boundary');
  boundary.writes.push({where:'method',text:'先检查容量'});
  assert.equal(summarize(rows).passLine,true);
  assert.equal(summarize(rows).strictPass,false);
  boundary.writes=[];
  rows[0].pass=null;
  assert.equal(summarize(rows).strictPass,false);
});
