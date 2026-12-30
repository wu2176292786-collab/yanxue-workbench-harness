/**
 * 变更传播：一次写入改了哪些业务事实 → 哪些阶段确认、哪些成果因此过期。
 *
 * 不是「改了任何东西就全部作废」：每个阶段和每类成果只依赖一部分事实
 * （学生手册不依赖预算，预算表不依赖课程主题）。过期只是标记，旧成果原样保留。
 */
import { mentions, mentionsDate } from './quantities.ts';
import { tripDays } from './quality.ts';
import { DEP_LABEL, PROPOSAL_MODULES, REQUIREMENT_FIELDS, STAGES, STAGE_LABEL, type ArtifactType, type DepKey, type PlanningDoc, type StageKey } from './model.ts';

const REQUIREMENT_DEPS: DepKey[] = ['client', 'audience', 'headcount', 'dates', 'route', 'theme', 'budget', 'logistics', 'care'];
const DATA: DepKey[] = [...REQUIREMENT_DEPS, 'itinerary', 'resources', 'costs'];
const ALL: DepKey[] = [...DATA, 'proposal'];

export const STAGE_DEPS: Record<StageKey, DepKey[]> = {
  requirements: REQUIREMENT_DEPS,
  curriculum: ['audience', 'headcount', 'dates', 'route', 'theme', 'itinerary'],
  resources: ['headcount', 'dates', 'route', 'budget', 'logistics', 'itinerary', 'resources', 'costs'],
  proposal: ALL,
  handbook: ['client', 'audience', 'headcount', 'dates', 'route', 'theme', 'care', 'itinerary', 'proposal'],
  delivery: ALL,
};

export const ARTIFACT_DEPS: Record<ArtifactType, DepKey[]> = {
  proposal: ALL,
  // 手册要和方案一致：方案正文改了，手册也要核对。
  student_handbook: ['client', 'audience', 'dates', 'route', 'theme', 'itinerary', 'proposal'],
  teacher_handbook: ['client', 'audience', 'headcount', 'dates', 'route', 'theme', 'care', 'itinerary', 'resources', 'proposal'],
  budget_sheet: ['headcount', 'budget', 'resources', 'costs'],
  other: ALL,
};

/**
 * 业务事实变更后，下游哪些内容需要跟着核对（M3 影响面展示用）。
 * 与 STAGE_DEPS / ARTIFACT_DEPS 同源，只做展示归类，不做过期判定。
 */
export const IMPACT_MODULES: Record<DepKey, string[]> = {
  client: ['方案', '手册', '家长文件'],
  audience: ['行程', '方案', '手册'],
  headcount: ['行程', '预算', '资源', '方案', '手册', '报价', '家长文件'],
  dates: ['行程', '资源', '方案', '手册', '报价'],
  route: ['行程', '资源', '方案', '手册', '报价'],
  theme: ['方案', '手册'],
  budget: ['预算', '报价'],
  logistics: ['资源', '方案', '手册'],
  care: ['手册', '家长文件'],
  itinerary: ['行程', '方案', '手册', '家长文件'],
  resources: ['资源', '预算', '方案', '手册'],
  costs: ['预算', '报价'],
  proposal: ['方案', '手册'],
};

/** 一次改动影响到的下游模块（去重，按固定顺序）。 */
export function impactModules(changed: Iterable<DepKey>): string[] {
  const order = ['行程', '预算', '资源', '方案', '手册', '报价', '家长文件'];
  const set = new Set<string>();
  for (const key of changed) for (const module of IMPACT_MODULES[key] ?? []) set.add(module);
  return order.filter((m) => set.has(m));
}

export interface Impact {
  changed: { key: DepKey; label: string }[];
  staleStages: { stage: StageKey; label: string }[];
  staleArtifacts: { artifactId: string; title: string }[];
  /** 因此过期的方案模块。 */
  staleSections: { key: string; title: string }[];
  /** 数据改了、事实块已自动更新、叙述里没提到改掉的内容所以没有过期的方案模块。 */
  refreshedSections: { key: string; title: string }[];
  /** 教学质量审查因此失效。 */
  reviewStale: boolean;
}

/**
 * 这几类事实是单纯的值（校名和联系人、人数、日期），正文里提没提到可以直接查。
 * 主题、学段、目的地不在里面：它们一改，叙述的内容本身就该重看，哪怕正文里没出现那个词。
 * 行程、资源、费用是成片的内容，也查不了。
 */
const SCALAR: ReadonlySet<DepKey> = new Set(['client', 'headcount', 'dates']);

/** 一个值在正文里可能的写法：原样；日期另加「2027年4月12日」「4月12日」；选项另加它的中文名。 */
function spellings(key: string, value: string | number): string[] {
  const text = String(value);
  const out = [text];
  const date = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (date) out.push(`${date[1]}年${Number(date[2])}月${Number(date[3])}日`, `${Number(date[2])}月${Number(date[3])}日`);
  const label = REQUIREMENT_FIELDS[key]?.options?.find((o) => o.value === value)?.label;
  if (label) out.push(label);
  return out.filter((s) => s.length >= 2 || /^\d+$/.test(s));
}

/**
 * 事实由程序生成的模块（programFacts）：数据改了，事实块自己会变，叙述不一定要重写。
 * 只有当改掉的旧值确实出现在叙述里（比如正文写了「120 名同学」而人数改了），才算受影响。
 * 改的是行程、资源、费用这类成片的内容时，照旧算受影响。
 */
function narrativeTouched(content: string, hit: DepKey[], before: PlanningDoc | undefined, after: PlanningDoc): boolean {
  if (!before || hit.some((key) => !SCALAR.has(key))) return true;
  if (hit.includes('dates')) {
    const days = tripDays(before);
    if (days !== null && days !== tripDays(after) && mentions(content, 'days').some(m => m.n === days)) return true;
  }
  for (const [key, spec] of Object.entries(REQUIREMENT_FIELDS)) {
    if (!hit.includes(spec.dep)) continue;
    const old = before.requirements[key]?.value ?? null;
    if (old === null || old === (after.requirements[key]?.value ?? null)) continue;
    if (spec.dep === 'dates' && typeof old === 'string' && mentionsDate(content, old)) return true;
    if (spec.dep === 'headcount' && mentions(content, 'people').some(m => m.n === old)) return true;
    // 数字要整个对上：改 12 人时，正文里的「120」不算提到。
    if (spellings(key, old).some((s) => (/^\d+$/.test(s) ? new RegExp(`(?<!\\d)${s}(?!\\d)`).test(content) : content.includes(s)))) return true;
  }
  return false;
}

const reasonOf = (keys: DepKey[]) => `${keys.map((key) => DEP_LABEL[key]).join('、')}已修改`;

/** 就地标记过期，返回影响报告。只标记此前有效的确认和成果，已过期的不重复报告。 */
export function propagate(doc: PlanningDoc, changed: Set<DepKey>, freshSections: ReadonlySet<string> = new Set(), before?: PlanningDoc): Impact {
  const impact: Impact = { changed: [...changed].map((key) => ({ key, label: DEP_LABEL[key] })), staleStages: [], staleArtifacts: [], staleSections: [], refreshedSections: [], reviewStale: false };
  if (changed.size === 0) return impact;
  for (const stage of STAGES) {
    const confirmation = doc.confirmations[stage];
    if (!confirmation || confirmation.stale) continue;
    const hit = STAGE_DEPS[stage].filter((key) => changed.has(key));
    if (hit.length === 0) continue;
    confirmation.stale = true;
    confirmation.staleReason = reasonOf(hit);
    impact.staleStages.push({ stage, label: STAGE_LABEL[stage] });
  }
  for (const artifact of doc.artifacts) {
    if (artifact.stale) continue;
    const hit = artifact.dependsOn.filter((key) => changed.has(key));
    if (hit.length === 0) continue;
    artifact.stale = true;
    artifact.staleReason = reasonOf(hit);
    // 审批不跨版本继承：依据变了，之前的「已通过」不再算数。
    artifact.reviewStatus = 'draft';
    impact.staleArtifacts.push({ artifactId: artifact.artifactId, title: artifact.title });
  }
  for (const audience of ['student', 'teacher'] as const) {
    const book = doc.handbooks?.[audience];
    if (!book) continue;
    const hit = ARTIFACT_DEPS[audience === 'student' ? 'student_handbook' : 'teacher_handbook'].filter(k => changed.has(k));
    if (!hit.length) continue;
    for (const chapter of Object.values(book.chapters)) {
      if (chapter.programFacts && !chapter.stale && !narrativeTouched(chapter.content, hit, before, doc)) continue;
      chapter.stale = true;
      chapter.staleReason = reasonOf(hit);
    }
    if (doc.confirmations.handbook) {
      doc.confirmations.handbook.stale = true;
      doc.confirmations.handbook.staleReason = reasonOf(hit);
    }
  }
  // 方案模块：只有依据的事实变了的模块过期；这次请求里刚写的模块是按新数据写的，不算。
  for (const module of PROPOSAL_MODULES) {
    const section = doc.proposal[module.key];
    if (!section || section.stale || freshSections.has(module.key)) continue;
    const hit = module.deps.filter((key) => changed.has(key));
    if (hit.length === 0) continue;
    if (section.programFacts && !narrativeTouched(section.content, hit, before, doc)) { impact.refreshedSections.push({ key: module.key, title: module.title }); continue; }
    section.stale = true;
    section.staleReason = reasonOf(hit);
    impact.staleSections.push({ key: module.key, title: module.title });
  }
  if (doc.review && !doc.review.stale) {
    doc.review.stale = true;
    impact.reviewStale = true;
  }
  return impact;
}
