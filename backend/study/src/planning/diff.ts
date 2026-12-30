/**
 * 需求字段版本 Diff（M3）：对比当前文档与某个历史版本，给出修改前值、修改后值、
 * 来源与时间。只做只读对比，不回写、不覆盖任何已确认数据。
 */
import {
  REQUIREMENT_FIELDS,
  type DepKey,
  type FieldSource,
  type PlanningDoc,
  type RequirementField,
} from './model.ts';

export interface FieldDiff {
  key: string;
  label: string;
  dep: DepKey;
  before: string | number | null;
  after: string | number | null;
  source: FieldSource | null;
  sourceRef: string | null;
  status: 'confirmed' | 'pending' | null;
  updatedAt: number | null;
}

function entryOf(doc: PlanningDoc, key: string): RequirementField | undefined {
  return doc.requirements[key];
}

/** 对比基准版本与当前版本的需求字段；没有变化的字段不返回。 */
export function diffRequirements(base: PlanningDoc | null, current: PlanningDoc): FieldDiff[] {
  const out: FieldDiff[] = [];
  for (const [key, spec] of Object.entries(REQUIREMENT_FIELDS)) {
    const before = base ? entryOf(base, key)?.value ?? null : null;
    const afterEntry = entryOf(current, key);
    const after = afterEntry?.value ?? null;
    if (before === after) continue;
    out.push({
      key,
      label: spec.label,
      dep: spec.dep,
      before,
      after,
      source: afterEntry?.source ?? null,
      sourceRef: afterEntry?.sourceRef ?? null,
      status: afterEntry?.status ?? null,
      updatedAt: afterEntry?.updatedAt ?? null,
    });
  }
  return out;
}
