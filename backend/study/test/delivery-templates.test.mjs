/**
 * M1 模板注册表完整性：编码唯一、角色/版本/所需字段合法，覆盖第一批 9 类模板。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DELIVERY_TEMPLATES, DELIVERY_TEMPLATE_BY_CODE, ROLE_LABEL } from '../src/planning/delivery-templates.ts';
import { REQUIREMENT_FIELDS } from '../src/planning/model.ts';

test('注册表：第一批 9 类模板，编码唯一，角色与版本合法', () => {
  assert.equal(DELIVERY_TEMPLATES.length, 9);
  const codes = new Set();
  for (const t of DELIVERY_TEMPLATES) {
    assert.ok(t.code, '编码必填');
    assert.ok(!codes.has(t.code), `编码重复：${t.code}`);
    codes.add(t.code);
    assert.ok(ROLE_LABEL[t.role], `未知角色：${t.role}`);
    assert.equal(t.renderer, 'markdown-docx', '渲染器标识登记');
    assert.ok(t.version >= 1, '模板版本从 1 开始');
    assert.ok(t.name && t.scenario, '名称与场景必填');
    for (const field of t.requiredFields) assert.ok(REQUIREMENT_FIELDS[field], `未知需求字段：${field}`);
  }
});

test('每个模板都能按编码从注册表取回', () => {
  for (const t of DELIVERY_TEMPLATES) assert.equal(DELIVERY_TEMPLATE_BY_CODE.get(t.code), t);
  assert.equal(DELIVERY_TEMPLATE_BY_CODE.get('not-a-template'), undefined);
});

test('覆盖任务卡第一批：告知书、同意书、两份清单、接送通知、联系卡、教师流程、应急流程、点名表', () => {
  const codes = DELIVERY_TEMPLATES.map((t) => t.code);
  for (const expected of [
    'parent-notice', 'parent-consent', 'preparation-checklist', 'student-packing-list',
    'pickup-notice', 'emergency-card', 'teacher-routine', 'emergency-flow-card', 'rollcall-sheet',
  ]) {
    assert.ok(codes.includes(expected), `缺模板：${expected}`);
  }
});

test('表格类模板标注需要名单，本迭代输出空白可打印模板', () => {
  const rollcall = DELIVERY_TEMPLATES.find((t) => t.code === 'rollcall-sheet');
  assert.ok(rollcall.needsRoster);
  assert.equal(rollcall.role, 'teacher');
});
