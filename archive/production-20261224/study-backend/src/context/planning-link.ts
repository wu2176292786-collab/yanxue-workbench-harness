/**
 * 策划工作台 → 企业供应商库的桥：按当前请求的作用域查服务 / 供应商 / 报价。
 * 跨作用域或已删除的一律查不到（null），由策划路由决定是 404 还是「已删除」。
 */
import type { FastifyRequest } from 'fastify';
import type { HubLookup, PlanningHubBridge } from '../planning/hub.ts';
import { BILLING_UNIT_LABEL, beijingDay, budgetable, quoteView, resourceCategoryOf, type StoredQuote, type Supplier, type SupplierService } from './model.ts';
import type { ContextStore } from './store.ts';

export function contextHubBridge(store: ContextStore, scopeOf: (req: FastifyRequest) => string, now: () => number = () => Date.now()): PlanningHubBridge {
  return {
    async lookup(req, ref): Promise<HubLookup> {
      const scope = scopeOf(req);
      const service = (await store.get<SupplierService>(scope, 'service', ref.serviceId))?.record ?? null;
      const supplier = service ? (await store.get<Supplier>(scope, 'supplier', service.supplierId))?.record ?? null : null;
      let quote: HubLookup['quote'] = null;
      if (service && ref.quoteId) {
        const stored = (await store.get<StoredQuote>(scope, 'quote', ref.quoteId))?.record ?? null;
        if (stored && stored.serviceId === service.serviceId) {
          const view = quoteView(stored, beijingDay(now()));
          quote = {
            quoteId: view.quoteId,
            revision: view.current.revision,
            priceState: view.current.priceState,
            amountMinor: budgetable(view.current) ? view.current.amountMinor : null,
            priceSource: view.current.priceSource,
            validUntil: view.current.validUntil,
            status: view.current.status,
            expired: view.expired,
          };
        }
      }
      return {
        supplier: supplier ? { supplierId: supplier.supplierId, name: supplier.name } : null,
        service: service && supplier ? {
          serviceId: service.serviceId, supplierId: service.supplierId, name: service.name, billingUnit: service.billingUnit,
          billingUnitLabel: BILLING_UNIT_LABEL[service.billingUnit], capacity: service.capacity, capacityNote: service.capacityNote,
          resourceCategory: resourceCategoryOf(supplier.category),
        } : null,
        quote,
      };
    },
  };
}
