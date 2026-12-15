/**
 * 预算引擎：全部用整数（分、千分之一数量）和 BigInt 计算，四舍五入规则固定为「半数进位」。
 * 金额不交给模型算；没有单价的成本项是「未核算」，不计为 0 元。
 */
import { HttpError } from '../errors.ts';
import { CATEGORY_LABEL, PRICE_SOURCE_LABEL, type BudgetItem, type PlanningDoc, type PriceSource, type ResourceCategory } from './model.ts';

/** 非负数的半数进位整除。 */
export function divRoundHalfUp(numerator: bigint, denominator: bigint): bigint {
  if (denominator <= 0n) throw new Error('divRoundHalfUp: denominator must be positive');
  return (numerator * 2n + denominator) / (denominator * 2n);
}

const toSafe = (value: bigint): number => {
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new HttpError(400, 'budget_overflow', '预算金额超出可计算范围，请检查数量和单价');
  return Number(value);
};

/** 单项小计（分）；没有单价返回 null。 */
export function subtotalMinor(item: Pick<BudgetItem, 'quantityMilli' | 'unitPriceMinor'>): number | null {
  if (item.unitPriceMinor === null) return null;
  return toSafe(divRoundHalfUp(BigInt(item.quantityMilli) * BigInt(item.unitPriceMinor), 1000n));
}

export interface BudgetSummary {
  currency: 'CNY';
  /** 已有单价的成本项合计（分）。有未核算项时这不是完整成本。 */
  costMinor: number;
  unpricedCount: number;
  /** 所有成本项都有单价。 */
  complete: boolean;
  /** 收费人数：按收费口径取学生数或师生总数；口径或人数缺失时为 null。 */
  chargedHeadcount: number | null;
  /** 项目预算 = 人均预算 × 收费人数；任一缺失为 null。 */
  budgetMinor: number | null;
  /** 剩余预算 = 项目预算 − 已核算成本；有未核算项时只是「暂时剩余」。 */
  remainingMinor: number | null;
  /** 每名学生分摊的已核算成本。 */
  costPerStudentMinor: number | null;
  missing: string[];
  subtotals: Record<string, number | null>;
  byCategory: { category: ResourceCategory; label: string; costMinor: number; items: number; unpriced: number }[];
  /** 还没到「确认价」及以上的成本项数量。 */
  unconfirmedCount: number;
}

const FIRM: PriceSource[] = ['confirmed', 'contract', 'actual'];

export function computeBudget(doc: Pick<PlanningDoc, 'requirements' | 'budgetItems'>): BudgetSummary {
  const num = (key: string): number | null => {
    const value = doc.requirements[key]?.value;
    return typeof value === 'number' ? value : null;
  };
  const students = num('students');
  const teachers = num('teachers');
  const perHead = num('budgetPerHead');
  const basis = doc.requirements.budgetBasis?.value;

  const missing: string[] = [];
  let chargedHeadcount: number | null = null;
  if (basis === 'students') chargedHeadcount = students;
  else if (basis === 'all') chargedHeadcount = students !== null && teachers !== null ? students + teachers : null;
  if (perHead === null) missing.push('人均预算');
  if (basis !== 'students' && basis !== 'all') missing.push('收费口径');
  if (students === null) missing.push('学生人数');
  if (basis === 'all' && teachers === null) missing.push('教师人数');

  let cost = 0n;
  let unpricedCount = 0;
  let unconfirmedCount = 0;
  const subtotals: Record<string, number | null> = {};
  const categories = new Map<ResourceCategory, { cost: bigint; items: number; unpriced: number }>();
  for (const item of doc.budgetItems) {
    const sub = subtotalMinor(item);
    subtotals[item.itemId] = sub;
    const bucket = categories.get(item.category) ?? { cost: 0n, items: 0, unpriced: 0 };
    bucket.items += 1;
    if (sub === null) { unpricedCount += 1; bucket.unpriced += 1; } else { cost += BigInt(sub); bucket.cost += BigInt(sub); }
    if (sub === null || !FIRM.includes(item.priceSource)) unconfirmedCount += 1;
    categories.set(item.category, bucket);
  }
  const costMinor = toSafe(cost);
  const budgetMinor = perHead !== null && chargedHeadcount !== null ? toSafe(BigInt(perHead) * BigInt(chargedHeadcount)) : null;
  return {
    currency: 'CNY',
    costMinor,
    unpricedCount,
    complete: unpricedCount === 0,
    chargedHeadcount,
    budgetMinor,
    remainingMinor: budgetMinor === null ? null : budgetMinor - costMinor,
    costPerStudentMinor: students !== null && students > 0 && doc.budgetItems.length > 0 ? toSafe(divRoundHalfUp(cost, BigInt(students))) : null,
    missing,
    subtotals,
    byCategory: [...categories.entries()].map(([category, b]) => ({ category, label: CATEGORY_LABEL[category], costMinor: toSafe(b.cost), items: b.items, unpriced: b.unpriced })),
    unconfirmedCount,
  };
}

/** 分 → 「1234.50」形式的元（纯字符串运算，不经过浮点）。 */
export function yuan(minor: number): string {
  const sign = minor < 0 ? '-' : '';
  const abs = Math.abs(minor);
  return `${sign}${Math.trunc(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

/** 千分之一数量 → 去掉多余 0 的十进制文本。 */
export function quantityText(quantityMilli: number): string {
  const whole = Math.trunc(quantityMilli / 1000);
  const fraction = String(quantityMilli % 1000).padStart(3, '0').replace(/0+$/, '');
  return fraction ? `${whole}.${fraction}` : String(whole);
}

/** 表格软件会把 = + - @ 开头的单元格当公式执行，导出时加前缀中和。 */
function csvCell(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** 预算表 CSV（带 BOM，Excel 直接打开不乱码）。未核算项写「未核算」，不写 0。 */
export function budgetCsv(doc: Pick<PlanningDoc, 'requirements' | 'budgetItems' | 'revision'>, projectName: string, draftReason = ''): string {
  const summary = computeBudget(doc);
  const rows: string[][] = [
    [`${projectName} 成本预算表${draftReason ? `（草案 · ${draftReason}）` : ''}`, `策划版本 ${doc.revision}`],
    ['成本项目', '类别', '数量', '单位', '单价（元）', '小计（元）', '价格来源', '报价有效期', '备注'],
  ];
  for (const item of doc.budgetItems) {
    const sub = summary.subtotals[item.itemId];
    rows.push([
      item.name, CATEGORY_LABEL[item.category], quantityText(item.quantityMilli), item.unit,
      item.unitPriceMinor === null ? '未核算' : yuan(item.unitPriceMinor),
      sub === null || sub === undefined ? '未核算' : yuan(sub),
      PRICE_SOURCE_LABEL[item.priceSource], item.validUntil ?? '', item.note ?? '',
    ]);
  }
  rows.push([]);
  rows.push([summary.complete ? '成本合计' : '已核算成本合计（不含未核算项）', '', '', '', '', yuan(summary.costMinor)]);
  if (!summary.complete) rows.push(['未核算成本项', '', String(summary.unpricedCount), '项']);
  rows.push(['项目预算', '', '', '', '', summary.budgetMinor === null ? `未能计算（缺：${summary.missing.join('、')}）` : yuan(summary.budgetMinor)]);
  if (summary.remainingMinor !== null) rows.push([summary.complete ? '剩余预算' : '暂时剩余（还有未核算项）', '', '', '', '', yuan(summary.remainingMinor)]);
  if (summary.costPerStudentMinor !== null) rows.push(['每名学生分摊成本', '', '', '', '', yuan(summary.costPerStudentMinor)]);
  rows.push(['说明', '本表是成本测算，不是对外报价；估算与参考价需要核实后才能用于签约。']);
  return `\uFEFF${rows.map((row) => row.map(csvCell).join(',')).join('\r\n')}\r\n`;
}
