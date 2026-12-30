/**
 * M1 字段装配：已填需求直接带出；缺失字段一律占位符；不编造联系人电话、车牌、保单号、集合地点。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { seedDoc } from '../src/planning/model.ts';
import { applyPatch } from '../src/planning/service.ts';
import { assembleDelivery, fieldText } from '../src/planning/delivery-fields.ts';

function emptyDoc() {
  return seedDoc({ projectId: 'p', tenantId: 't' }, 1);
}

test('缺失字段写占位符，占位标签覆盖机构、集合地点、车牌、保单号、应急电话', () => {
  const assembled = assembleDelivery(emptyDoc());
  for (const label of ['机构名称', '机构联系方式', '集合地点', '集合时间', '返程时间', '车牌号', '保险单号', '应急联系电话']) {
    assert.ok(assembled.missing.includes(label), `缺占位标签：${label}`);
  }
  assert.match(fieldText(assembled, 'pickupPlace'), /【待补充：集合地点】/);
  assert.match(fieldText(assembled, 'plateNo'), /【待补充：车牌号】/);
  assert.match(fieldText(assembled, 'insuranceNo'), /【待补充：保险单号】/);
});

test('不出现编造的手机号、车牌、保单号形态', () => {
  const serialized = JSON.stringify(assembleDelivery(emptyDoc()));
  assert.doesNotMatch(serialized, /1[3-9]\d{9}/);
  assert.doesNotMatch(serialized, /[京津沪渝冀豫云辽黑湘皖鲁新苏浙赣鄂桂甘晋蒙陕吉闽贵粤川琼][A-Z][A-Z0-9·-]{5}/);
  assert.doesNotMatch(serialized, /保单号|保险单号[:：]\s*[A-Z0-9]{6,}/);
});

test('已填需求字段直接带出，未填字段仍为占位', () => {
  let doc = seedDoc({
    projectId: 'p', tenantId: 't', school: '阳光实验小学', theme: '农耕文化',
    activityDate: '2027-04-12 至 2027-04-13', location: '北京怀柔', audience: '五年级', headcount: 120,
  }, 1);
  doc = applyPatch(doc, { requirements: { teachers: 8, contact: '王老师' } }, 'user', 2).doc;
  const assembled = assembleDelivery(doc);
  assert.equal(assembled.fields.school.value, '阳光实验小学');
  assert.equal(assembled.fields.theme.value, '农耕文化');
  assert.equal(assembled.fields.students.value, '120 人');
  assert.equal(assembled.fields.teachers.value, '8 人');
  assert.equal(assembled.fields.contact.value, '王老师');
  assert.equal(assembled.fields.dates.value, '2027-04-12 至 2027-04-13');
  assert.equal(assembled.fields.pickupPlace.value, null);
  assert.ok(assembled.missing.includes('集合地点'));
});

test('特殊照护与内部备注只在装配结果里保留，由视角层决定是否带出', () => {
  let doc = emptyDoc();
  doc = applyPatch(doc, { requirements: { specialCare: '2 名学生花粉过敏', notes: '内部备注：成本待复核' } }, 'user', 2).doc;
  const assembled = assembleDelivery(doc);
  assert.equal(assembled.fields.specialCare.value, '2 名学生花粉过敏');
  assert.equal(assembled.fields.notes.value, '内部备注：成本待复核');
});
