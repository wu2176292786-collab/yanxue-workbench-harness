import { test } from 'node:test';
import assert from 'node:assert/strict';
import { seedDoc } from '../src/planning/model.ts';
import { applyPatch } from '../src/planning/service.ts';
import { computeBudget } from '../src/planning/budget.ts';

function fixture(priceSource) {
  const blank = seedDoc({ projectId: 'p', tenantId: 't', headcount: 30 }, 1);
  const doc = applyPatch(blank, {
    resources: { upsert: [{ resourceId: 'r', name: '场馆', category: 'base', provider: '甲' }] },
    budget: { upsert: [{ itemId: 'a', name: '学生票', category: 'base', resourceId: 'r',
      quantity: 30, unit: '人', unitPriceMinor: 1234, priceSource }] },
  }, 'user', 2).doc;
  // 这组测试看的是成本锁，不是阶段闸门：按「用户已同意助手先做后面的阶段」来建数据。
  doc.ahead = { through: 'handbook', grantedAt: 2 };
  return doc;
}
const cost = fields => ({ budget: { upsert: [{ itemId: 'a', ...fields }] } });
function denied(doc, patch) {
  assert.throws(() => applyPatch(doc, { overrideConfirmed: true, ...patch }, 'agent', 3),
    { status: 403, code: 'user_only' });
}

for (const priceSource of ['confirmed', 'contract', 'actual']) {
  test(priceSource + '：不能增信、改价、降级、替换或删除关联资源', () => {
    const doc = fixture(priceSource);
    const before = structuredClone(doc);
    for (const fields of [
      { priceSource, unitPriceMinor: 0 }, { unitPrice: null }, { quantity: 10 },
      { resourceId: null }, { priceSource: 'estimate' }, { note: '已改' }, { unit: '车' },
    ]) denied(doc, cost(fields));
    denied(doc, { budget: { remove: ['a'], upsert: [{ ...doc.budgetItems[0], priceSource: 'estimate' }] } });
    denied(doc, { resources: { remove: ['r'] }, ...cost({ priceSource: 'reference' }) });
    denied(doc, { resources: { upsert: [{ resourceId: 'r', provider: '乙' }] } });
    denied(fixture('quote'), cost({ priceSource }));
    assert.deepEqual(doc, before);
    assert.equal(applyPatch(doc, cost({ priceSource }), 'agent', 4), null);
    assert.equal(applyPatch(doc, cost({ unitPriceMinor: 666 }), 'user', 4).doc.budgetItems[0].unitPriceMinor, 666);
  });
}

test('师生分行计费，不合并同类费用；缺报价不当作免票，浮点分不入账', () => {
  const doc = fixture('contract');
  const teacher = { itemId: 'b', name: '教师票', category: 'base', quantity: 2, unit: '人', unitPriceMinor: null };
  const add = row => applyPatch(doc, { budget: { upsert: [row] } }, 'agent', 3).doc;
  const pending = computeBudget(add(teacher));
  assert.equal(pending.unpricedCount, 1);
  assert.equal(pending.complete, false);
  assert.equal(computeBudget(add({ ...teacher, unitPriceMinor: 245 })).costMinor, 37510);
  assert.equal(computeBudget(add({ ...teacher, unitPriceMinor: 0 })).costMinor, 37020);
  assert.throws(() => add({ ...teacher, unitPriceMinor: 12.5 }), { status: 400 });
});
