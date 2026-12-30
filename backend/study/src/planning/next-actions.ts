/**
 * 下一步行动中心（M3）：把现有状态数据（分层必填完成度、质量门、成本、资源、
 * 过期成果、可导出文件）聚合成按严重度排序、可折叠的可执行动作列表。
 *
 * 纯计算，不写存储、不调模型；每条动作带「去处理」目标（阶段 / 字段 / 条目 / 文件）。
 */
import { impactModules } from './dependency.ts';
import { layerReports, type LayerReport } from './required-layers.ts';
import {
  ARTIFACT_LABEL,
  PROPOSAL_MODULES,
  PROPOSAL_MODULE_BY_KEY,
  type ArtifactType,
  type BudgetItem,
  type DepKey,
  type PlanningDoc,
  type StageKey,
} from './model.ts';
import type { BudgetSummary } from './budget.ts';
import type { QualityReport } from './quality.ts';

export type NextActionSeverity = 'blocker' | 'warning' | 'info' | 'ready';
export type NextActionCategory = 'requirements' | 'costs' | 'resources' | 'blockers' | 'stale' | 'export';

export interface NextActionTarget {
  stage: StageKey;
  field?: string;
  /** 行程 / 成本项 / 资源 / 成果编号。 */
  ref?: string;
  artifactId?: string;
  /** 可导出文件名（proposal.docx / budget.xlsx / all.zip）。 */
  file?: string;
}

export interface NextAction {
  id: string;
  severity: NextActionSeverity;
  category: NextActionCategory;
  title: string;
  detail: string;
  target: NextActionTarget;
  /** 受影响的下游模块（行程、预算、资源、方案、手册、报价、家长文件）。 */
  impacts?: string[];
  /** 强提醒：涉及已锁定课程、已确认报价或已发送文件，不自动覆盖。 */
  strong?: boolean;
}

const SEVERITY_ORDER: Record<NextActionSeverity, number> = { blocker: 0, warning: 1, info: 2, ready: 3 };
const CATEGORY_ORDER: Record<NextActionCategory, number> = {
  blockers: 0, requirements: 1, costs: 2, resources: 3, stale: 4, export: 5,
};

/** 已确认的价格来源：不会被自动改价，变更要给更强提醒。 */
const FIRM_PRICE = ['confirmed', 'contract', 'actual'];

/** 是否存在已锁定的课程：锁定课程不被自动覆盖，变更要给更强提醒。 */
function hasLockedCourse(doc: PlanningDoc): boolean {
  return Object.values(doc.courseLocks ?? {}).some((lock) => lock.status === 'locked');
}

function missingLabels(layer: LayerReport): string[] {
  return layer.items.filter((i) => i.status === 'missing').map((i) => i.label);
}
function pendingLabels(layer: LayerReport): string[] {
  return layer.items.filter((i) => i.status === 'pending' || i.status === 'pending_confirmation').map((i) => i.label);
}

function layerActions(doc: PlanningDoc, layers: LayerReport[]): NextAction[] {
  const out: NextAction[] = [];
  for (const layer of layers) {
    const missing = missingLabels(layer);
    const pending = pendingLabels(layer);
    const stage: StageKey = layer.key === 'quote' ? 'requirements' : layer.key === 'resource' ? 'resources' : 'delivery';
    if (missing.length > 0) {
      const severity: NextActionSeverity = layer.key === 'quote' ? 'blocker' : 'warning';
      out.push({
        id: `layer-${layer.key}-missing`,
        severity,
        category: layer.key === 'quote' ? 'requirements' : layer.key === 'resource' ? 'resources' : 'stale',
        title: `${layer.label}还缺 ${missing.length} 项：${missing.join('、')}`,
        detail: layer.note,
        target: { stage },
      });
    }
    if (pending.length > 0) {
      out.push({
        id: `layer-${layer.key}-pending`,
        severity: 'info',
        category: 'requirements',
        title: `${layer.label}有 ${pending.length} 项待确认：${pending.join('、')}`,
        detail: '待确认项先保留草案状态，核对后再确认；不影响先看后续阶段。',
        target: { stage },
      });
    }
  }
  return out;
}

function qualityCategory(stage: StageKey, gate: 'G1' | 'G3'): NextActionCategory {
  if (gate === 'G3') return 'blockers';
  if (stage === 'proposal' || stage === 'handbook' || stage === 'delivery') return 'stale';
  if (stage === 'resources') return 'costs';
  return 'requirements';
}

function qualityActions(doc: PlanningDoc, quality: QualityReport): NextAction[] {
  const out: NextAction[] = [];
  const lockedCourse = hasLockedCourse(doc);
  for (const issue of quality.issues) {
    const firmItem = issue.ref ? doc.budgetItems.find((i) => i.itemId === issue.ref) : undefined;
    const strong = Boolean(
      (firmItem && FIRM_PRICE.includes(firmItem.priceSource)) ||
      (issue.stage === 'curriculum' && lockedCourse),
    );
    out.push({
      id: `issue-${issue.id}`,
      severity: issue.severity === 'blocker' ? 'blocker' : 'warning',
      category: qualityCategory(issue.stage, issue.gate),
      title: issue.message,
      detail: issue.deliveryOnly ? '只阻断正式交付；仍可先回到对应阶段核对。' : '打开对应阶段处理。',
      target: { stage: issue.stage, ...(issue.ref ? { ref: issue.ref } : {}) },
      strong,
    });
  }
  return out;
}

function staleActions(doc: PlanningDoc): NextAction[] {
  const out: NextAction[] = [];
  for (const section of PROPOSAL_MODULES) {
    const current = doc.proposal[section.key];
    if (!current?.stale) continue;
    out.push({
      id: `section-${section.key}`,
      severity: 'blocker',
      category: 'stale',
      title: `方案「${section.title}」已过期：${current.staleReason ?? '上游数据已修改'}`,
      detail: '核对后重写，或确认内容仍然适用；旧版本不会被自动覆盖。',
      target: { stage: 'proposal', ref: section.key },
      impacts: impactModules(sectionDeps(section.key)),
    });
  }
  for (const artifact of doc.artifacts) {
    if (!artifact.stale) continue;
    const sent = artifact.reviewStatus === 'approved' || Boolean(artifact.url);
    out.push({
      id: `artifact-${artifact.artifactId}`,
      severity: sent ? 'blocker' : 'warning',
      category: 'stale',
      title: `${ARTIFACT_LABEL[artifact.type as ArtifactType] ?? '成果'}「${artifact.title}」已过期：${artifact.staleReason ?? '上游数据已修改'}`,
      detail: sent ? '这是已审核或已发送的文件，变更不会自动覆盖；请核对后重新出件。' : '旧成果原样保留，需要时按当前版本重做。',
      target: { stage: artifactStage(artifact.type), artifactId: artifact.artifactId },
      impacts: impactModules(artifact.dependsOn as DepKey[]),
      strong: sent,
    });
  }
  if (doc.review?.stale) {
    out.push({
      id: 'review-stale',
      severity: 'info',
      category: 'stale',
      title: '教学质量审查意见已过期',
      detail: '审查之后策划数据又改过，意见可能已不适用，可在对话里请研学 Agent 重新审查。',
      target: { stage: 'delivery' },
    });
  }
  return out;
}

function sectionDeps(key: string): DepKey[] {
  return PROPOSAL_MODULE_BY_KEY.get(key)?.deps ?? [];
}

function artifactStage(type: ArtifactType): StageKey {
  if (type === 'proposal') return 'proposal';
  if (type === 'student_handbook' || type === 'teacher_handbook') return 'handbook';
  return 'delivery';
}

function exportActions(doc: PlanningDoc, quality: QualityReport, budget: BudgetSummary): NextAction[] {
  const out: NextAction[] = [];
  const proposalStatus = proposalStatusOf(doc);
  const proposalReady = proposalStatus.written > 0 && !proposalStatus.draft && quality.checkedRevision === doc.revision && quality.hardPass;
  const budgetReady = doc.budgetItems.length > 0 && budget.unpricedCount === 0 && budget.missing.length === 0;
  if (proposalReady) {
    out.push({
      id: 'export-proposal',
      severity: 'ready',
      category: 'export',
      title: '研学方案已可导出',
      detail: '方案模块齐全且没有过期项，可下载 Word 或 Markdown。',
      target: { stage: 'proposal', file: 'proposal.docx' },
    });
  }
  if (budgetReady) {
    out.push({
      id: 'export-budget',
      severity: 'ready',
      category: 'export',
      title: '成本预算表已可导出',
      detail: '成本项都已核算，可下载 Excel。',
      target: { stage: 'resources', file: 'budget.xlsx' },
    });
  }
  if (proposalReady && budgetReady) {
    out.push({
      id: 'export-bundle',
      severity: 'ready',
      category: 'export',
      title: '策划成果包已可导出',
      detail: '方案与预算表都已就绪，可打包 ZIP 一次下载。',
      target: { stage: 'delivery', file: 'all.zip' },
    });
  }
  return out;
}

function proposalStatusOf(doc: PlanningDoc): { written: number; missing: string[]; stale: string[]; draft: boolean } {
  const missing = PROPOSAL_MODULES.filter((m) => !doc.proposal[m.key]).map((m) => m.title);
  const stale = PROPOSAL_MODULES.filter((m) => doc.proposal[m.key]?.stale).map((m) => m.title);
  return { written: PROPOSAL_MODULES.length - missing.length, missing, stale, draft: missing.length > 0 || stale.length > 0 };
}

export interface NextActionsInput {
  quality: QualityReport;
  budget: BudgetSummary;
}

/** 聚合全部下一步动作，按严重度与类别排序。 */
export function computeNextActions(doc: PlanningDoc, input: NextActionsInput): NextAction[] {
  const layers = layerReports(doc);
  const actions = [
    ...layerActions(doc, layers),
    ...qualityActions(doc, input.quality),
    ...staleActions(doc),
    ...exportActions(doc, input.quality, input.budget),
  ];
  actions.sort((a, b) =>
    SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] ||
    CATEGORY_ORDER[a.category] - CATEGORY_ORDER[b.category] ||
    a.id.localeCompare(b.id));
  return actions;
}

export { layerReports };
