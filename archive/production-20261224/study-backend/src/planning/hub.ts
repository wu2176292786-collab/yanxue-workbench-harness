/**
 * 策划工作台和企业业务上下文中心（企业供应商库）的接口面。
 *
 * planning 不直接依赖企业库的存储：app.ts 注入一个 PlanningHubBridge，
 * 由它按当前请求的作用域去企业库里查供应商 / 服务 / 报价（跨作用域一律当作不存在）。
 * 这里只放纯函数：快照状态比较、锁定判断。
 */
import type { FastifyRequest } from 'fastify';
import type { BudgetHubRef, BudgetItem, PlanningDoc, ResourceCategory } from './model.ts';

export interface HubQuoteInfo {
  quoteId: string;
  revision: number;
  priceState: string;
  /** 只有 priced / free 有值。 */
  amountMinor: number | null;
  priceSource: string;
  validUntil: string | null;
  status: 'pending' | 'confirmed';
  expired: boolean;
}

export interface HubLookup {
  supplier: { supplierId: string; name: string } | null;
  service: {
    serviceId: string;
    supplierId: string;
    name: string;
    billingUnit: string;
    billingUnitLabel: string;
    capacity: number | null;
    capacityNote: string | null;
    resourceCategory: ResourceCategory;
  } | null;
  quote: HubQuoteInfo | null;
}

export interface PlanningHubBridge {
  /** 按当前请求的作用域查企业库；查不到的部分为 null（不抛错）。 */
  lookup(req: FastifyRequest, ref: { serviceId: string; quoteId: string | null }): Promise<HubLookup>;
}

export interface HubItemStatus {
  itemId: string;
  itemName: string;
  quoteId: string | null;
  snapshotRevision: number | null;
  currentRevision: number | null;
  snapshotAmountMinor: number | null;
  currentAmountMinor: number | null;
  changed: boolean;
  expired: boolean;
  removed: boolean;
  locked: boolean;
}

const FIRM = ['confirmed', 'contract', 'actual'];

/** 已确认的值不会被自动改：资源计调阶段已确认，或这一项的价格来源已是确认价 / 合同价 / 实际成本。 */
export function hubLocked(doc: Pick<PlanningDoc, 'confirmations'>, item: Pick<BudgetItem, 'priceSource'>): boolean {
  return Boolean(doc.confirmations.resources) || FIRM.includes(item.priceSource);
}

export function hubItemStatus(doc: PlanningDoc, item: BudgetItem & { hubRef: BudgetHubRef }, found: HubLookup, today: string): HubItemStatus {
  const ref = item.hubRef;
  const quote = found.quote;
  const removed = !found.service || (ref.quoteId !== null && !quote);
  const changed = !removed && quote !== null && (quote.revision !== ref.quoteRevision || quote.amountMinor !== ref.snapshot.amountMinor || quote.priceState !== ref.snapshot.priceState);
  const expired = quote ? quote.expired : ref.snapshot.validUntil !== null && ref.snapshot.validUntil < today;
  return {
    itemId: item.itemId,
    itemName: item.name,
    quoteId: ref.quoteId,
    snapshotRevision: ref.quoteRevision,
    currentRevision: quote?.revision ?? null,
    snapshotAmountMinor: ref.snapshot.amountMinor,
    currentAmountMinor: quote?.amountMinor ?? null,
    changed,
    expired,
    removed,
    locked: hubLocked(doc, item),
  };
}

export const hubItems = (doc: PlanningDoc) => doc.budgetItems.filter((item): item is BudgetItem & { hubRef: BudgetHubRef } => Boolean(item.hubRef));
