/**
 * 交付文件字段装配（M1）。
 *
 * 从策划文档的需求字段、行程、资源里提取可用字段；装配不到的一律写占位符
 * `【待补充：字段名】`。硬约束：
 * - 不编造联系人姓名以外的联系方式、电话、车牌号、保险单号、集合地点；
 * - 策划模型里没有电话/车牌/保单号字段，这些键恒为占位，不允许任何默认值；
 * - 特殊照护只取带队必需的最小说明，是否带出给家长版由 audience 层过滤。
 */
import { REQUIREMENT_FIELDS, type ItineraryItem, type PlanningDoc, type ResourceSelection } from './model.ts';

export interface DeliveryField {
  key: string;
  label: string;
  /** 装配出的展示值；null 表示缺失，渲染时替换为占位符。 */
  value: string | null;
  source: 'requirement' | 'derived' | 'placeholder';
}

export interface AssembledDelivery {
  fields: Record<string, DeliveryField>;
  /** 缺失字段的中文标签（占位符对应内容）。 */
  missing: string[];
  itinerary: ItineraryItem[];
  resources: ResourceSelection[];
}

/** 占位符统一格式：字段名用中文标签，界面和打印件都能看懂。 */
export function placeholderFor(label: string): string {
  return `【待补充：${label}】`;
}

const raw = (doc: PlanningDoc, key: string): string | number | null => doc.requirements[key]?.value ?? null;

function requirementValue(doc: PlanningDoc, key: string): string | null {
  const value = raw(doc, key);
  if (value === null) return null;
  const spec = REQUIREMENT_FIELDS[key];
  if (spec?.type === 'enum') return spec.options?.find((o) => o.value === value)?.label ?? String(value);
  if (spec?.type === 'int') return `${value} 人`;
  return String(value);
}

/** 无任何数据来源、本迭代不允许编造的字段键。 */
const PLACEHOLDER_FIELDS: { key: string; label: string }[] = [
  { key: 'orgName', label: '机构名称' },
  { key: 'orgContact', label: '机构联系方式' },
  { key: 'pickupPlace', label: '集合地点' },
  { key: 'pickupTime', label: '集合时间' },
  { key: 'returnTime', label: '返程时间' },
  { key: 'plateNo', label: '车牌号' },
  { key: 'insuranceNo', label: '保险单号' },
  { key: 'emergencyPhone', label: '应急联系电话' },
];

/** 需求字段 → 交付字段的直装映射。 */
const REQUIREMENT_KEYS = [
  'school', 'schoolStage', 'grade', 'students', 'teachers', 'startDate', 'endDate',
  'departure', 'destination', 'theme', 'contact', 'transportPref', 'lodgingPref',
  'mealPref', 'specialCare', 'notes',
] as const;

export function assembleDelivery(doc: PlanningDoc): AssembledDelivery {
  const fields: Record<string, DeliveryField> = {};
  const missing: string[] = [];

  for (const key of REQUIREMENT_KEYS) {
    const label = REQUIREMENT_FIELDS[key]!.label;
    const value = requirementValue(doc, key);
    fields[key] = { key, label, value, source: 'requirement' };
    if (value === null) missing.push(label);
  }

  // 派生字段：活动日期（起止日期合成）。
  const start = raw(doc, 'startDate');
  const end = raw(doc, 'endDate');
  const dates = typeof start === 'string' && typeof end === 'string'
    ? (start === end ? start : `${start} 至 ${end}`)
    : typeof start === 'string' ? `${start} 至 待补充` : null;
  fields.dates = { key: 'dates', label: '活动日期', value: dates, source: 'derived' };
  if (dates === null) missing.push('活动日期');

  for (const ph of PLACEHOLDER_FIELDS) {
    fields[ph.key] = { key: ph.key, label: ph.label, value: null, source: 'placeholder' };
    missing.push(ph.label);
  }

  const itinerary = [...doc.itinerary].sort((a, b) => a.day - b.day || a.startAt.localeCompare(b.startAt));
  return { fields, missing, itinerary, resources: doc.resources };
}

/** 取某个字段的展示值；缺失时返回占位符字符串（渲染层直接用）。 */
export function fieldText(assembled: AssembledDelivery, key: string): string {
  const field = assembled.fields[key];
  if (!field) return placeholderFor(key);
  return field.value ?? placeholderFor(field.label);
}
