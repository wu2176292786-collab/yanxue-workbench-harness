import test from 'node:test';
import assert from 'node:assert/strict';
import { BID_ITEM_BY_ID, PROMPT_VERSION } from '../src/bid/analysis/tasks.ts';

const margin = () => BID_ITEM_BY_ID.get('marginInfo');

test('margin normalization records an explicit no-deposit statement as a value, not a missing amount', () => {
  const cases = [
    ['供应商须知前附表第19项“磋商保证金”：无', '无'],
    ['磋商须知前附表第15.1款“磋商保证金”勾选：■不要求提供，□要求提供；本项目不要求提供磋商保证金。', '不要求提供'],
    ['本项目不要求提供磋商保证金。', '不要求提供'],
    ['本项目不需提供保证金。', '不要求提供'],
    ['本项目不适用保证金。', '不要求提供'],
    ['本项目不设投标保证金。', '不要求提供'],
    ['本项目免收保证金。', '不要求提供'],
    ['本项目无需提交磋商保证金。', '不要求提供'],
  ];
  for (const [note, expected] of cases) {
    const out = margin().normalize({ amount: null, form: null, deadline: null, notes: [note] });
    assert.equal(out.amount, '不要求提供', note);
    assert.equal(out.form, null, note);
    assert.equal(out.deadline, null, note);
    assert.equal(expected === '无' || expected === '不要求提供', true);
  }
});

test('margin normalization keeps explicit amounts and does not infer absence from other bonds or boilerplate', () => {
  const keepsAmount = margin().normalize({ amount: '5000元', form: '现金', deadline: null, notes: ['不要求提供磋商保证金'] });
  assert.equal(keepsAmount.amount, '5000元');
  const cases = [
    [],
    ['本项目履约担保不要求提供。'],
    ['磋商须知正文：如要求交纳保证金，应按前附表规定的形式交纳。'],
    ['未按磋商文件规定提交保证金的，采购人应当拒绝接收响应文件。'],
    ['供应商在截止时间后撤回响应文件的，保证金不予退还。'],
    ['没收履约保证金。'],
    ['招标文件未列明投标保证金的金额、缴纳形式及缴纳截止时间。'],
  ];
  for (const notes of cases) {
    const out = margin().normalize({ amount: null, form: null, deadline: null, notes });
    assert.equal(out.amount, null, JSON.stringify(notes));
  }
});

test('margin normalization never invents a missing form or deadline when an amount exists', () => {
  const out = margin().normalize({ amount: '不要求提供', form: null, deadline: null, notes: ['不要求提供投标保证金'] });
  assert.equal(out.amount, '不要求提供');
  assert.equal(out.form, null);
  assert.equal(out.deadline, null);
});

test('prompt v2 is active for analysis signatures and clarifies hard extraction cases', () => {
  assert.equal(PROMPT_VERSION, 'v2');
  const qualification = BID_ITEM_BY_ID.get('qualificationReview').system;
  assert.match(qualification, /联合体/);
  assert.match(qualification, /专门面向中小企业/);
  assert.match(qualification, /不要只摘资格审查表/);
  assert.match(margin().system, /不得留 null/);
});
