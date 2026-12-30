import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  discountAmountMinor, payableMinor, taxMinor, chargedHeadcount, perHeadMinor,
} from '../src/planning/pricing-math.ts';

test('折扣：减免金额与应付金额按千分比计算，半数进位', () => {
  // 1000.00 元，减免 5%：减免 50.00 元，应付 950.00 元。
  assert.equal(discountAmountMinor(100000, 50), 5000);
  assert.equal(payableMinor(100000, 50), 95000);
  // 半数进位：125 分 × 5% = 6.25 分 → 6 分（0.25 不进位）；6.5 分 → 7 分。
  assert.equal(discountAmountMinor(125, 50), 6);
  assert.equal(discountAmountMinor(130, 50), 7);
});

test('税费：税额 = 计税金额 × 税率，半数进位；不含税基', () => {
  assert.equal(taxMinor(100000, 130), 13000);
  // 100.01 元 × 13% = 13.0013 元 → 1300 分。
  assert.equal(taxMinor(10001, 130), 1300);
  // 50.00 元 × 6% = 3.00 元。
  assert.equal(taxMinor(5000, 60), 300);
});

test('教师人数口径：按学生 / 按师生总数；缺失口径或人数返回 null', () => {
  assert.equal(chargedHeadcount(100, 5, 'students'), 100);
  assert.equal(chargedHeadcount(100, 5, 'all'), 105);
  assert.equal(chargedHeadcount(100, null, 'all'), null);
  assert.equal(chargedHeadcount(100, 5, null), null);
  assert.equal(chargedHeadcount(null, null, 'students'), null);
});

test('人均分摊：总额 ÷ 人数，半数进位；人数缺失或为 0 返回 null', () => {
  assert.equal(perHeadMinor(100000, 100), 1000);
  // 125 分 ÷ 2 = 62.5 → 63。
  assert.equal(perHeadMinor(125, 2), 63);
  // 124 分 ÷ 2 = 62。
  assert.equal(perHeadMinor(124, 2), 62);
  assert.equal(perHeadMinor(100000, null), null);
  assert.equal(perHeadMinor(100000, 0), null);
});

test('非法金额、比率与分摊人数被拒绝', () => {
  assert.throws(() => discountAmountMinor(-1, 50), (e) => e.code === 'invalid_money');
  assert.throws(() => taxMinor(1000, 1001), (e) => e.code === 'invalid_rate');
  assert.throws(() => payableMinor(1000, -1), (e) => e.code === 'invalid_rate');
  assert.throws(() => perHeadMinor(1000, -1), (e) => e.code === 'invalid_money');
});
