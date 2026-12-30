/**
 * 报价计价骨架（M0 草案）：全部整数分 + BigInt 计算，半数进位。
 *
 * 税率、折扣率、教师减免口径均属待确认业务规则（见 docs/rules/01-quote-pricing.md），
 * 本模块不内置任何默认比率；比率由调用方以「千分比」参数传入，缺信息保持 null。
 */
import { HttpError } from '../errors.ts';
import { divRoundHalfUp } from './budget.ts';

function toMinor(value: number, what: string): bigint {
  if (!Number.isSafeInteger(value) || value < 0) throw new HttpError(400, 'invalid_money', `${what}需要是以分为单位的非负整数`);
  return BigInt(value);
}

/** 千分比比率（例：950 = 95%，130 = 13%）。非法比率拒绝。 */
function toRatePerMilli(rate: number, what: string): bigint {
  if (!Number.isSafeInteger(rate) || rate < 0 || rate > 1000) {
    throw new HttpError(400, 'invalid_rate', `${what}需要是 0–1000 的千分比整数`);
  }
  return BigInt(rate);
}

function toSafe(value: bigint): number {
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new HttpError(400, 'budget_overflow', '金额超出可计算范围，请检查数量和单价');
  return Number(value);
}

/** 优惠减免金额（分）：base × 减免比率，半数进位。 */
export function discountAmountMinor(baseMinor: number, offRatePerMilli: number): number {
  const base = toMinor(baseMinor, '金额');
  const rate = toRatePerMilli(offRatePerMilli, '减免比率');
  return toSafe(divRoundHalfUp(base * rate, 1000n));
}

/** 应付金额（分）：base − 减免金额，半数进位。 */
export function payableMinor(baseMinor: number, offRatePerMilli: number): number {
  const base = toMinor(baseMinor, '金额');
  const rate = toRatePerMilli(offRatePerMilli, '减免比率');
  const off = divRoundHalfUp(base * rate, 1000n);
  return toSafe(base - off);
}

/** 税额（分）：base × 税率，半数进位；不含税基。 */
export function taxMinor(baseMinor: number, taxRatePerMilli: number): number {
  const base = toMinor(baseMinor, '计税金额');
  const rate = toRatePerMilli(taxRatePerMilli, '税率');
  return toSafe(divRoundHalfUp(base * rate, 1000n));
}

/**
 * 收费人数：按学生口径取学生数，按师生总人数取学生 + 教师；口径或人数缺失返回 null。
 * 教师减免是否计入保险/物料份数属待确认规则，这里只做人数口径换算。
 */
export function chargedHeadcount(
  students: number | null,
  teachers: number | null,
  basis: 'students' | 'all' | null | undefined,
): number | null {
  if (basis === 'students') return students;
  if (basis === 'all') {
    if (students === null || teachers === null) return null;
    return students + teachers;
  }
  return null;
}

/** 人均分摊（分）：总额 ÷ 人数，半数进位；人数缺失或为 0 返回 null；负数拒绝。 */
export function perHeadMinor(totalMinor: number, headcount: number | null): number | null {
  if (headcount === null) return null;
  if (headcount < 0) throw new HttpError(400, 'invalid_money', '分摊人数不能为负');
  if (headcount === 0) return null;
  const total = toMinor(totalMinor, '分摊总额');
  return toSafe(divRoundHalfUp(total, BigInt(headcount)));
}
