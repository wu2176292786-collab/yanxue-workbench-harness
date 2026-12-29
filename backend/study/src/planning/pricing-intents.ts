import { HttpError } from '../errors.ts';
import type { BudgetItem, PlanningDoc } from './model.ts';
import type { HubLookup } from './hub.ts';
import { quantityText, yuan } from './budget.ts';

export type Lookup = (ref: { serviceId: string; quoteId: string }) => Promise<HubLookup>;
export type PricingIntent =
  | { kind: 'teacherPolicy'; fee: 'ticket' | 'meal'; payer: 'institution' | 'supplier'; waived: boolean; quantityMilli: number; reviewOnly: boolean }
  | { kind: 'supplierChange'; serviceId: string; quoteId: string; quoteRevision: number; reviewOnly: true };

function invalid(message: string): never { throw new HttpError(400, 'invalid_suggestion', message); }
export function pricingIntent(doc: PlanningDoc, item: BudgetItem, r: Record<string,unknown>, found?: HubLookup):
  PricingIntent & { before: string; after: string } {
  if (r.kind === 'supplierChange') {
    const { service, supplier, quote } = found ?? {};
    if (!service || !supplier || !quote || service.supplierId !== supplier.supplierId ||
        service.serviceId !== r.serviceId || quote.quoteId !== r.quoteId)
      throw new HttpError(404, 'quote_not_found', '当前企业库里没有这项服务和报价，请重新选择');
    if (service.resourceCategory !== item.category || (service.billingUnitLabel !== item.unit && !(service.billingUnit === 'per_person' && item.unit === '人')))
      invalid('服务类别或计价单位不同，请先核对');
    if (quote.expired || quote.amountMinor == null || !Number.isSafeInteger(quote.amountMinor) || quote.amountMinor < 0)
      invalid('请先核对这条企业报价的金额和有效期');
    if (item.hubRef?.supplierId === supplier.supplierId) invalid('仍是原供应商，请在原记录核对报价');
    return { kind:'supplierChange', serviceId:service.serviceId, quoteId:quote.quoteId, quoteRevision:quote.revision, reviewOnly:true,
      before:item.hubRef?.snapshot.supplierName ?? doc.resources.find(x=>x.resourceId === item.resourceId)?.provider ?? '未指定供应商',
      after:'申请改用' + supplier.name + ' · ' + service.name + '（参考：' + yuan(quote.amountMinor) + '元/' + item.unit +
        '，有效期' + (quote.validUntil ?? '待核对') + '）。仅记录意向，须在企业库核对并手动调整。' };
  }
  const { fee, payer, waived } = r;
  if ((fee !== 'ticket' && fee !== 'meal') || (payer !== 'supplier' && payer !== 'institution') || typeof waived !== 'boolean')
    invalid('请明确教师的门票或餐费、谁免收及是否免收');
  if (!['人','按人'].includes(item.unit) || (fee === 'meal' ? item.category !== 'catering' : item.category !== 'base' || !/门票|入场票/.test(item.name)))
    invalid('请指定按人计费的门票或餐费原行；多餐、多次或包团不能直接套用人数');
  const count = (key: string) => {
    const f = doc.requirements[key];
    if (f?.status !== 'confirmed' || typeof f.value !== 'number' || f.value <= 0) invalid('请先确认本团的学生和教师人数');
    return f.value;
  };
  const students = count('students'), teachers = count('teachers');
  const quantityMilli = (students + (waived ? 0 : teachers)) * 1000;
  const locked = !!item.hubRef || ['confirmed','contract','actual'].includes(item.priceSource);
  const reviewOnly = payer === 'institution' || locked || item.quantityMilli === quantityMilli;
  const basis = (payer === 'supplier' ? '供应商' : '机构') + (waived ? '免收' : '收取') + '教师' + (fee === 'ticket' ? '门票' : '餐费');
  return { kind:'teacherPolicy', fee, payer, waived, quantityMilli, reviewOnly,
    before:'采购计费 ' + quantityText(item.quantityMilli) + ' 人',
    after:basis + '（学生 ' + students + ' 人，教师 ' + teachers + ' 人）。' +
      (payer === 'institution' ? '仅涉及对外收费，不改采购成本。' :
        '采购计费 ' + quantityText(quantityMilli) + ' 人，单价不变。' + (locked ? '仅申请变更，请核对原记录。' : '')) };
}
