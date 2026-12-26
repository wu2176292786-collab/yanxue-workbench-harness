import type { Workspace } from '../../workspaces/model.ts';
import { createHash } from 'node:crypto';
import { HttpError } from '../../errors.ts';
import type { DeskCommands } from './types.ts';
import type { PlanningDoc } from '../../planning/model.ts';
import type { ProjectRecord } from '../../projects/store.ts';

export const labels = {
  name: '项目名称', school: '学校', activityDate: '活动日期', audience: '年级 / 对象',
  headcount: '学生人数', adults: '成人数', location: '目的地', theme: '主题',
  courses: '课程', scene: '使用场景',
};
type Field = keyof typeof labels;
type Source = { source: string; value: string; updatedAt: number; confirmed: boolean };
type Fact = { basis: string; label: string; value: string; confirmed: boolean; conflict: boolean; sources: Source[] };

function planningSources(plan: PlanningDoc) {
  const result: Partial<Record<Field, Source>> = {};
  const req = plan.requirements;
  const add = (key: Field, field: string, label: string) => {
    const row = req[field];
    if (!row || row.value == null) return;
    result[key] = {
      source: '策划需求 · ' + label, updatedAt: row.updatedAt,
      confirmed: row.status === 'confirmed', value: String(row.value),
    };
  };
  add('school', 'school', '学校');
  add('location', 'destination', '目的地');
  add('theme', 'theme', '课程主题');
  add('adults', 'teachers', '教师人数（其他成人请补充）');
  add('headcount', 'students', '学生人数');
  add('audience', 'grade', '年级');
  add('activityDate', 'startDate', '活动日期');
  const end = req.endDate;
  const date = result.activityDate;
  if (date && end?.value) {
    if (date.value !== end.value) date.value += ' 至 ' + end.value;
    date.updatedAt = Math.max(end.updatedAt, date.updatedAt);
    date.confirmed &&= end.status === 'confirmed';
  }
  const courses = plan.itinerary.filter(i => i.kind === 'course').map(i => i.title);
  if (courses.length) result.courses = {
    value: courses.join('、'), source: '策划行程 · 课程', updatedAt: plan.updatedAt, confirmed: false,
  };
  return result;
}

type Review = { value: string; basis: string; confirmed: boolean; actorId: string; updatedAt: number };
type Reviews = Partial<Record<Field, Review>>;
function fingerprint(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

const materialNames = {
  badge:'胸牌母版', certificate:'研学证书', poster:'宣传海报', banner:'研学条幅', handbook:'手册封面',
};
type ItemId = keyof typeof materialNames;
type Choices = Partial<Record<ItemId, {include:boolean; quantity?:number}>>;

function recommendations(fields: Record<Field, Fact>, choices?: Choices) {
  const scenarios = [fields.scene, fields.courses, fields.theme, fields.name];
  const ids = Object.keys(materialNames) as ItemId[];
  return ids.flatMap(id => {
    const choice = choices?.[id];
    const match = id === 'badge' ? '分组' : id === 'certificate' ? '结营' : null;
    // 否定、疑问句不推断为活动安排。只从已展示给操作者的字段取证。
    const field = match && scenarios.find(f => f.value.split(/[，、。；\n]/).some(s =>
      s.includes(match) && !/不|未|无|取消|待定|是否|[？?]/.test(s)));
    if (choice ? !choice.include : !field) return [];
    const count = fields.headcount;
    const quantity = choice?.quantity ?? (match && count.confirmed ? Number(count.value) || null : null);
    const basis = choice?.quantity ? '人工指定' : match ? quantity ? '每名学生 1 份，成人另计' : '请确认学生人数' : '请填写份数';
    return [{
      id, name: materialNames[id], quantity, basis,
      reason: field ? field.label + '含「' + match + '」 · 设计台规格 Q7 建议' : '人工添加 · 请核实用途',
    }];
  });
}

export function briefView(project: ProjectRecord, plan: PlanningDoc | null | undefined, state: Record<string, unknown>,
  workspace?: Workspace | null) {
  const reviews = state.briefReviews as Reviews | undefined;
  const planning = plan?.projectId === project.projectId && plan.tenantId === project.tenantId
    ? planningSources(plan) : {};
  const fields = {} as Record<Field, Fact>;
  for (const key of Object.keys(labels) as Field[]) {
    const raw = key === 'adults' || key === 'scene' ? null : project[key];
    const value = Array.isArray(raw) ? raw.join('、') : String(raw ?? '');
    const sources: Source[] = value ? [{ source: '项目资料', value, updatedAt: project.updatedAt, confirmed: true }] : [];
    if (planning[key]) sources.push(planning[key]);
    const basis = fingerprint(sources.map(({source,value,confirmed}) => [source,value,confirmed]));
    const review = reviews?.[key];
    const stale = !!review && basis !== review.basis;
    const chosen = review && !stale ? review.value : sources[0]?.value ?? '';
    if (review) sources.push({
      source: stale ? '旧活动资料 · 待复核' : review.confirmed ? '活动资料 · 负责人确认' : '活动资料 · 人工修改',
      value: review.value, updatedAt: review.updatedAt, confirmed: !stale && review.confirmed,
    });
    const conflict = stale || new Set(sources.map(s => s.value)).size > 1;
    const confirmed = !!chosen && (review ? !stale && review.confirmed : !!sources[0]?.confirmed && !conflict);
    fields[key] = { basis, label: labels[key], value: chosen, confirmed, conflict, sources };
  }
  const team = workspace?.kind === 'team'
    ? {name:workspace.name, brandColor:workspace.brandColor, updatedAt:workspace.updatedAt} : null;
  const items = recommendations(fields, state.briefChoices as Choices | undefined);
  const version = fingerprint(Object.values(fields).map(f => f.basis));
  return { fields, version, items, team, materialNames };
}
export type Brief = ReturnType<typeof briefView>;

function invalid(): never {
  throw new HttpError(400, 'invalid_brief', '请检查活动资料字段和人数');
}

export const briefCommands: DeskCommands = {
  setBriefItem({state}, {id, include, quantity}) {
    if (typeof id !== 'string' || !Object.hasOwn(materialNames,id) || typeof include !== 'boolean' ||
        (quantity !== undefined && (typeof quantity !== 'number' || !Number.isInteger(quantity) || quantity < 1 || quantity > 100000))) {
      throw new HttpError(400, 'invalid_brief_item', '请核对建议类型和份数');
    }
    const choices = (state.briefChoices ??= {}) as Choices;
    choices[id as ItemId] = {include, quantity};
  },
  saveBrief({brief, state, access, now}, {version, edits, confirm, onlyDate}) {
    if (version !== brief.version) throw new HttpError(409, 'brief_changed', '项目资料已变化，请重读核对');
    if (!edits || typeof edits !== 'object' || Array.isArray(edits) || typeof confirm !== 'boolean') invalid();
    if (confirm && access.role !== 'owner' && access.role !== 'admin') {
      throw new HttpError(403, 'brief_owner_only', '请由项目负责人确认活动资料');
    }
    if (onlyDate!==undefined && (onlyDate!==true || !confirm || Object.keys(edits).join()!=='activityDate' ||
        typeof (edits as Record<string,unknown>).activityDate!=='string' || !(edits as {activityDate:string}).activityDate.trim())) invalid();
    const reviews = (state.briefReviews ??= {}) as Reviews;
    const record = (key: Field, value: string) => {
      reviews[key] = { value, basis: brief.fields[key].basis, confirmed: confirm && !!value, actorId: access.actorId, updatedAt: now };
    };
    for (const [key, raw] of Object.entries(edits)) {
      if (!Object.hasOwn(labels,key) || typeof raw !== 'string' || raw.length > 2000) invalid();
      const value = raw.trim();
      if ((key === 'adults' || key === 'headcount') && value &&
          (!/^(0|[1-9]\d{0,5})$/.test(value) || Number(value) > 100000 || (key === 'headcount' && !Number(value)))) invalid();
      record(key as Field, value);
    }
    if (confirm && !onlyDate) {
      for (const key of Object.keys(labels) as Field[]) {
        if (!Object.hasOwn(edits,key) && brief.fields[key].value) record(key, brief.fields[key].value);
      }
    }
  },
};
