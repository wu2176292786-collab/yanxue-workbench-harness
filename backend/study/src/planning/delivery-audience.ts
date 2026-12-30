/**
 * 交付文件视角过滤（M1）。
 *
 * 家长版走字段白名单：内部成本、供应商名称、毛利、教师内部备注一律不进家长材料。
 * 白名单漏项由单测兜底（test/delivery-audience.test.mjs），不只靠人工检查。
 * 教师版 / 校方版保留完整字段；特殊照护与内部备注只在这两个视角出现。
 */
import { yuan } from './budget.ts';
import type { ItineraryItem, PlanningDoc, ResourceSelection } from './model.ts';
import type { AssembledDelivery, DeliveryField } from './delivery-fields.ts';
import type { DeliveryRole } from './delivery-templates.ts';

/** 家长版允许出现的需求字段键；其余真实值一律不带出。 */
export const PARENT_ALLOWED_FIELDS: ReadonlySet<string> = new Set([
  'school', 'schoolStage', 'grade', 'students', 'teachers', 'dates',
  'departure', 'destination', 'theme', 'contact', 'orgName', 'orgContact',
]);

/** 家长版不得出现的内部字段（内部偏好、个人照护信息、教师内部备注）。 */
export const PARENT_BLOCKED_FIELDS: ReadonlySet<string> = new Set([
  'transportPref', 'lodgingPref', 'mealPref', 'specialCare', 'notes',
]);

export interface AudienceView {
  fields: Record<string, DeliveryField>;
  missing: string[];
  itinerary: ItineraryItem[];
  resources: ResourceSelection[];
}

function reducedItinerary(items: ItineraryItem[]): ItineraryItem[] {
  // 家长版只保留时间、环节名与地点；教学目标、活动过程、风险提示、所需资源等内部叙述不带出。
  return items.map((item) => ({
    ...item, objective: null, activity: null, assessment: null, resourceNeeds: null, risk: null,
  }));
}

/** 按角色装配视角：parent 走白名单并剥离内部资源与内部叙述；teacher / school 保留全量。 */
export function filterForRole(assembled: AssembledDelivery, role: DeliveryRole): AudienceView {
  if (role === 'parent') {
    const fields: Record<string, DeliveryField> = {};
    const missing: string[] = [];
    for (const [key, field] of Object.entries(assembled.fields)) {
      if (PARENT_ALLOWED_FIELDS.has(key)) {
        fields[key] = field;
        if (field.value === null) missing.push(field.label);
      } else {
        // 被屏蔽的字段即便有值也不带出；占位符仍保留为中性提示。
        fields[key] = { ...field, value: null };
      }
    }
    return { fields, missing, itinerary: reducedItinerary(assembled.itinerary), resources: [] };
  }
  return { fields: assembled.fields, missing: [...assembled.missing], itinerary: assembled.itinerary, resources: assembled.resources };
}

/**
 * 收集家长版禁止出现的内部信息条目：成本项名称与备注、单价金额、供应商/服务方名称、
 * 资源供应方与备注。渲染层不接收这些条目；此清单供隐私单测核对生成文本是否泄漏。
 */
export function prohibitedParentTerms(doc: PlanningDoc): string[] {
  const terms = new Set<string>();
  for (const item of doc.budgetItems) {
    if (item.name.trim()) terms.add(item.name);
    if (item.note?.trim()) terms.add(item.note);
    if (item.hubRef?.snapshot.supplierName.trim()) terms.add(item.hubRef.snapshot.supplierName);
    if (item.hubRef?.snapshot.serviceName.trim()) terms.add(item.hubRef.snapshot.serviceName);
    if (item.unitPriceMinor !== null) terms.add(yuan(item.unitPriceMinor));
  }
  for (const resource of doc.resources) {
    if (resource.provider?.trim()) terms.add(resource.provider);
    if (resource.note?.trim()) terms.add(resource.note);
  }
  return [...terms].filter((t) => t.trim().length > 0);
}

/** 在生成文本里找出命中的内部信息条目；返回空数组即家长版未泄漏。 */
export function findParentLeaks(doc: PlanningDoc, text: string): string[] {
  const normalized = text.replace(/\s/g, '');
  return prohibitedParentTerms(doc).filter((term) => normalized.includes(term.replace(/\s/g, '')));
}
