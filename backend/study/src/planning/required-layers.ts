/**
 * 分层必填规则的完成度计算（M3）。
 *
 * 三层：报价前 / 资源确认前 / 执行前。每层独立统计完成度，允许先看后续阶段，
 * 但未完成的层不会被记为完成。政策口径项没有对应字段，一律标「待确认」，
 * 不在代码里写业务默认值。
 */
import {
  REQUIREMENT_FIELDS,
  REQUIREMENT_LAYERS,
  type PlanningDoc,
  type RequiredLayerItem,
  type RequiredLayerKey,
} from './model.ts';

export type LayerItemStatus = 'done' | 'pending' | 'missing' | 'pending_confirmation';

export interface LayerItemState {
  ref: string;
  label: string;
  status: LayerItemStatus;
  detail: string;
}

export interface LayerReport {
  key: RequiredLayerKey;
  label: string;
  note: string;
  items: LayerItemState[];
  done: number;
  pending: number;
  missing: number;
  total: number;
  /** 没有缺失项，也没有待确认项；政策口径待确认不算阻断。 */
  complete: boolean;
}

function fieldState(doc: PlanningDoc, field: string): { status: LayerItemStatus; detail: string } {
  const entry = doc.requirements[field];
  const label = REQUIREMENT_FIELDS[field]?.label ?? field;
  if (!entry || entry.value === null) return { status: 'missing', detail: `「${label}」还没填` };
  if (entry.status === 'pending') return { status: 'pending', detail: `「${label}」待确认` };
  return { status: 'done', detail: `「${label}」已确认` };
}

function resourceState(doc: PlanningDoc, category: string): { status: LayerItemStatus; detail: string } {
  const resources = doc.resources.filter((r) => r.category === category);
  const costs = doc.budgetItems.filter((i) => i.category === category);
  if (resources.length === 0 && costs.length === 0) {
    return { status: 'missing', detail: `还没有落实${categoryLabel(category)}` };
  }
  const unsettled = resources.filter((r) => r.availability === 'unknown' || r.availability === 'pending');
  if (unsettled.length > 0) return { status: 'pending', detail: `${categoryLabel(category)}的档期或确认状态待核实` };
  const missingContact = resources.filter((r) => !r.contact);
  if (missingContact.length > 0) return { status: 'pending', detail: `${categoryLabel(category)}还缺联系人` };
  return { status: 'done', detail: `${categoryLabel(category)}已落实` };
}

function categoryLabel(category: string): string {
  switch (category) {
    case 'transport': return '用车';
    case 'catering': return '用餐';
    case 'lodging': return '住宿';
    case 'base': return '场馆';
    case 'mentor': return '导师';
    case 'insurance': return '保险';
    default: return category;
  }
}

function itemState(doc: PlanningDoc, item: RequiredLayerItem): { status: LayerItemStatus; detail: string } {
  if (item.kind === 'field' && item.field) return fieldState(doc, item.field);
  if (item.kind === 'resource' && item.category) return resourceState(doc, item.category);
  if (item.kind === 'derived') {
    if (item.ref === 'groupList') {
      const grouped = doc.itinerary.filter((i) => i.groupId);
      if (grouped.length === 0) return { status: 'missing', detail: '行程还没有分组' };
      return { status: 'done', detail: `已分 ${new Set(grouped.map((i) => i.groupId)).size} 组` };
    }
    return { status: 'missing', detail: '待确认' };
  }
  return { status: 'pending_confirmation', detail: '业务口径待与校方/机构确认' };
}

export function layerReport(doc: PlanningDoc, key: RequiredLayerKey): LayerReport {
  const layer = REQUIREMENT_LAYERS[key];
  const items: LayerItemState[] = layer.items.map((item) => {
    const { status, detail } = itemState(doc, item);
    return { ref: item.ref, label: item.label, status, detail };
  });
  const done = items.filter((i) => i.status === 'done').length;
  const pending = items.filter((i) => i.status === 'pending' || i.status === 'pending_confirmation').length;
  const missing = items.filter((i) => i.status === 'missing').length;
  return {
    key,
    label: layer.label,
    note: layer.note,
    items,
    done,
    pending,
    missing,
    total: items.length,
    complete: missing === 0 && pending === 0,
  };
}

export function layerReports(doc: PlanningDoc): LayerReport[] {
  return (Object.keys(REQUIREMENT_LAYERS) as RequiredLayerKey[]).map((key) => layerReport(doc, key));
}
