/**
 * M1 视角过滤与隐私：家长版走白名单，内部成本、供应商名称、毛利、教师内部备注不带出；
 * 教师/校方版保留全量。隐私边界由单测兜底，不只靠人工检查。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { seedDoc } from '../src/planning/model.ts';
import { applyPatch } from '../src/planning/service.ts';
import { assembleDelivery } from '../src/planning/delivery-fields.ts';
import { filterForRole, findParentLeaks, prohibitedParentTerms, PARENT_BLOCKED_FIELDS } from '../src/planning/delivery-audience.ts';

function seededDoc() {
  let doc = seedDoc({ projectId: 'p', tenantId: 't', school: '阳光实验小学', theme: '农耕文化', headcount: 120 }, 1);
  return applyPatch(doc, {
    requirements: {
      teachers: 8, specialCare: '2 名学生花粉过敏', notes: '内部备注：成本待复核',
      transportPref: '包车大巴', mealPref: '不含辣', lodgingPref: '标间两人间',
    },
    resources: { upsert: [{ name: '东滩基地', category: 'base', provider: '阳光农场', note: '内部资源备注' }] },
    budget: { upsert: [{ category: 'base', name: '午餐', quantity: '120', unit: '人', unitPrice: '40', note: '内部成本备注' }] },
  }, 'user', 2).doc;
}

test('家长版剥离内部偏好、个人照护信息、内部备注与全部资源条目', () => {
  const assembled = assembleDelivery(seededDoc());
  const parent = filterForRole(assembled, 'parent');
  for (const key of PARENT_BLOCKED_FIELDS) assert.equal(parent.fields[key].value, null, `家长版不应带出 ${key}`);
  assert.equal(parent.resources.length, 0, '家长版不带资源清单');
  assert.ok(parent.itinerary.every((i) => i.risk === null && i.activity === null), '家长版不带内部叙述');

  const teacher = filterForRole(assembled, 'teacher');
  assert.equal(teacher.fields.specialCare.value, '2 名学生花粉过敏');
  assert.equal(teacher.fields.notes.value, '内部备注：成本待复核');
  assert.equal(teacher.resources.length, 1);
});

test('家长版白名单内的基础信息保留', () => {
  const assembled = assembleDelivery(seededDoc());
  const parent = filterForRole(assembled, 'parent');
  assert.equal(parent.fields.school.value, '阳光实验小学');
  assert.equal(parent.fields.theme.value, '农耕文化');
  assert.equal(parent.fields.students.value, '120 人');
});

test('泄漏识别能命中供应商名、成本项名、单价金额与内部备注', () => {
  const doc = seededDoc();
  const leaked = findParentLeaks(doc, '阳光农场 午餐 40.00 内部资源备注 内部成本备注');
  assert.ok(leaked.includes('阳光农场'));
  assert.ok(leaked.includes('午餐'));
  assert.ok(leaked.includes('内部资源备注'));
  assert.ok(leaked.includes('内部成本备注'));
  assert.ok(prohibitedParentTerms(doc).some((t) => t.includes('40.00')), '单价金额应被识别');
});

test('干净文本不产生误报', () => {
  const doc = seededDoc();
  assert.deepEqual(findParentLeaks(doc, '阳光实验小学 五年级 农耕文化 2027-04-12'), []);
});
