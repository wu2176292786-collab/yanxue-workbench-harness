/**
 * 变更传播：一次写入改了哪些业务事实 → 哪些阶段确认、哪些成果因此过期。
 *
 * 不是「改了任何东西就全部作废」：每个阶段和每类成果只依赖一部分事实
 * （学生手册不依赖预算，预算表不依赖课程主题）。过期只是标记，旧成果原样保留。
 */
import { DEP_LABEL, PROPOSAL_MODULES, STAGES, STAGE_LABEL, type ArtifactType, type DepKey, type PlanningDoc, type StageKey } from './model.ts';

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

export interface Impact {
  changed: { key: DepKey; label: string }[];
  staleStages: { stage: StageKey; label: string }[];
  staleArtifacts: { artifactId: string; title: string }[];
  /** 因此过期的方案模块。 */
  staleSections: { key: string; title: string }[];
  /** 教学质量审查因此失效。 */
  reviewStale: boolean;
}

const reasonOf = (keys: DepKey[]) => `${keys.map((key) => DEP_LABEL[key]).join('、')}已修改`;

/** 就地标记过期，返回影响报告。只标记此前有效的确认和成果，已过期的不重复报告。 */
export function propagate(doc: PlanningDoc, changed: Set<DepKey>, freshSections: ReadonlySet<string> = new Set()): Impact {
  const impact: Impact = { changed: [...changed].map((key) => ({ key, label: DEP_LABEL[key] })), staleStages: [], staleArtifacts: [], staleSections: [], reviewStale: false };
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
