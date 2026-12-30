/**
 * Workspace overview — the single aggregate the Mission Control home reads.
 *
 * Everything here is derived from stored project records and material rows:
 * no counters, trends, percentages or deadlines are invented. When a piece of
 * data does not exist in the project layer (team membership, review dates,
 * delivery dates, star flags) it is simply absent and the UI shows an honest
 * empty state.
 */
import { aggregateMaterials, countMaterials } from '../projects/index.ts';
import type { MaterialRow, ProjectRecord, ProjectStore } from '../projects/store.ts';
import { runQuality } from '../planning/quality.ts';
import { computeBudget } from '../planning/budget.ts';
import { computeNextActions, type NextAction } from '../planning/next-actions.ts';
import type { PlanningStore } from '../planning/store.ts';

export type WorkspaceStage = 'plan' | 'material' | 'executing' | 'done' | 'archived';

export interface WorkspaceProject {
  projectId: string;
  name: string;
  school: string | null;
  theme: string | null;
  activityDate: string | null;
  /** ISO dates parsed from the free-text activityDate; null when unparseable. */
  activityStart: string | null;
  activityEnd: string | null;
  /** true when the source date had no year and the current year was assumed. */
  dateAssumedYear: boolean;
  location: string | null;
  headcount: number | null;
  status: string;
  stage: WorkspaceStage;
  materialCounts: { total: number; pending: number; generating: number; done: number; failed: number };
  createdAt: number;
  updatedAt: number;
}

export type TodoKind = '方案确认' | '清单确认' | '审核' | '交付' | '需求补充' | '成本核对' | '资源确认' | '成果复核' | '可导出';

export interface WorkspaceTodo {
  id: string;
  kind: TodoKind;
  title: string;
  detail: string;
  projectId: string;
  projectName: string;
  /** 0 = must look now, 3 = informational. */
  priority: number;
  severity?: NextAction['severity'];
  targetStage?: string;
}

const ACTION_KIND: Record<NextAction['category'], TodoKind> = {
  requirements: '需求补充',
  costs: '成本核对',
  resources: '资源确认',
  blockers: '需求补充',
  stale: '成果复核',
  export: '可导出',
};

const ACTION_PRIORITY: Record<NextAction['severity'], number> = { blocker: 0, warning: 1, info: 2, ready: 3 };

/** 北京时间自然日，用来判断报价是否过期。 */
function todayIso(now: Date): string {
  return new Date(now.getTime() + 8 * 3_600_000).toISOString().slice(0, 10);
}

/** 从策划文档提炼看板待办：每个项目最多两条，阻断/警告优先。 */
function planningActions(doc: Parameters<typeof computeNextActions>[0], now: Date): WorkspaceTodo[] {
  const quality = runQuality(doc, todayIso(now));
  const budget = computeBudget(doc);
  const actions = computeNextActions(doc, { quality, budget }).filter((a) => a.category !== 'export').slice(0, 2);
  return actions.map((action) => ({
    id: `planning:${doc.projectId}:${action.id}`,
    kind: ACTION_KIND[action.category],
    title: action.title,
    detail: action.detail,
    projectId: doc.projectId,
    projectName: '',
    priority: ACTION_PRIORITY[action.severity],
    severity: action.severity,
    targetStage: action.target.stage,
  }));
}

export interface WorkspaceScheduleItem {
  projectId: string;
  projectName: string;
  start: string;
  end: string;
  raw: string;
  assumedYear: boolean;
}

export interface WorkspaceOverview {
  generatedAt: number;
  dataNote: string;
  stats: {
    activeProjects: number;
    pendingConfirmation: number;
    doneToday: number;
  };
  todos: WorkspaceTodo[];
  schedule: { items: WorkspaceScheduleItem[]; note: string };
  projects: WorkspaceProject[];
}

const DAY_MS = 86_400_000;

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

function isoOf(year: number, month: number, day: number): string | null {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null;
  if (year < 2000 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return `${year}-${pad(month)}-${pad(day)}`;
}

interface DateHit {
  year: number | null;
  month: number;
  day: number;
  assumedYear: boolean;
}

/**
 * Pull the first one or two dates out of a human-written activityDate.
 * Accepts 2026-01-20 / 2026/1/20 / 2026年1月20日 and ranges separated by
 * – - — ~ 至 到. A missing year on the first date assumes the current year;
 * a missing year/month on the second date inherits from the first.
 */
export function parseActivityDate(raw: string | null, now = new Date()): {
  start: string;
  end: string;
  assumedYear: boolean;
} | null {
  if (!raw) return null;
  const text = raw.replace(/[０-９]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xfee0)).trim();
  const re = /(?:(\d{4})\s*[年./-]\s*)?(\d{1,2})\s*[月./-]\s*(\d{1,2})\s*日?/g;
  const hits: DateHit[] = [];
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null && hits.length < 2) {
    const year = match[1] === undefined ? null : Number(match[1]);
    hits.push({
      year,
      month: Number(match[2]),
      day: Number(match[3]),
      assumedYear: year === null,
    });
  }
  if (!hits.length) return null;

  const first = hits[0]!;
  const baseYear = first.year ?? now.getFullYear();
  const start = isoOf(baseYear, first.month, first.day);
  if (!start) return null;

  let end = start;
  const assumedYear = first.assumedYear;
  const second = hits[1];
  if (second) {
    let endYear = second.year ?? baseYear;
    let candidate = isoOf(endYear, second.month, second.day);
    // A range like 12月20日 – 1月5日 wraps into the next year.
    if (candidate !== null && candidate < start && second.year === null) {
      endYear += 1;
      candidate = isoOf(endYear, second.month, second.day);
    }
    if (candidate !== null) end = candidate;
  }
  return { start, end, assumedYear };
}

function stageOf(record: ProjectRecord, counts: WorkspaceProject['materialCounts']): WorkspaceStage {
  if (record.status === 'archived') return 'archived';
  if (counts.total === 0) return 'plan';
  if (counts.done === counts.total) return 'done';
  if (counts.generating > 0) return 'executing';
  return 'material';
}

function startOfToday(now = new Date()): number {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
}

function projectTodo(record: ProjectRecord, counts: WorkspaceProject['materialCounts']): WorkspaceTodo[] {
  if (record.status !== 'active') return [];
  const base = { projectId: record.projectId, projectName: record.name };
  if (counts.total === 0) {
    return [{
      ...base,
      id: `${record.projectId}:plan`,
      kind: '方案确认',
      title: `确认「${record.name}」的方案与物料清单`,
      detail: '项目还没有物料清单，需要先核对方案信息。',
      priority: 1,
    }];
  }
  const todos: WorkspaceTodo[] = [];
  if (counts.failed > 0) {
    todos.push({
      ...base,
      id: `${record.projectId}:review`,
      kind: '审核',
      title: `处理「${record.name}」的 ${counts.failed} 项失败物料`,
      detail: '有物料生成失败，需要查看原因后重新处理。',
      priority: 0,
    });
  }
  if (counts.pending > 0) {
    todos.push({
      ...base,
      id: `${record.projectId}:materials`,
      kind: '清单确认',
      title: `确认「${record.name}」的 ${counts.pending} 项待生成物料`,
      detail: `共 ${counts.total} 项物料，${counts.pending} 项尚未开始。`,
      priority: 1,
    });
  }
  if (counts.done > 0 && counts.done === counts.total) {
    todos.push({
      ...base,
      id: `${record.projectId}:deliver`,
      kind: '交付',
      title: `「${record.name}」的 ${counts.done} 项物料已完成`,
      detail: '全部物料已完成，可以查看成果并安排交付。',
      priority: 2,
    });
  }
  return todos;
}

export interface OverviewOptions {
  /** Restrict to a user's projects when auth scoping is on. */
  userId?: string | null;
  /** Workspaces the viewer belongs to; their projects join the overview. */
  workspaceIds?: string[];
  /** Tenant credential scope; when set it is the only isolation key. */
  tenantId?: string | null;
  now?: Date;
  /** Planning documents; when absent, the overview only shows material todos. */
  planningStore?: PlanningStore;
}

export async function buildWorkspaceOverview(store: ProjectStore, options: OverviewOptions = {}): Promise<WorkspaceOverview> {
  const now = options.now ?? new Date();
  const { projects: records } = await store.listProjects({
    limit: 100,
    userId: options.userId,
    workspaceIds: options.workspaceIds ?? [],
    tenantId: options.tenantId,
  });

  const projects: WorkspaceProject[] = [];
  const todos: WorkspaceTodo[] = [];
  const scheduleItems: WorkspaceScheduleItem[] = [];

  for (const record of records) {
    const rows: MaterialRow[] = await store.listMaterials(record.projectId);
    const counts = countMaterials(aggregateMaterials(rows));
    const parsed = parseActivityDate(record.activityDate, now);
    projects.push({
      projectId: record.projectId,
      name: record.name,
      school: record.school,
      theme: record.theme,
      activityDate: record.activityDate,
      activityStart: parsed?.start ?? null,
      activityEnd: parsed?.end ?? null,
      dateAssumedYear: parsed?.assumedYear ?? false,
      location: record.location,
      headcount: record.headcount,
      status: record.status,
      stage: stageOf(record, counts),
      materialCounts: counts,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    });
    todos.push(...projectTodo(record, counts));
    if (options.planningStore && record.status === 'active') {
      const doc = await options.planningStore.get(record.projectId);
      if (doc) todos.push(...planningActions(doc, now).map((t) => ({ ...t, projectName: record.name })));
    }
    if (record.status === 'active' && parsed) {
      scheduleItems.push({
        projectId: record.projectId,
        projectName: record.name,
        start: parsed.start,
        end: parsed.end,
        raw: record.activityDate ?? '',
        assumedYear: parsed.assumedYear,
      });
    }
  }

  todos.sort((a, b) => a.priority - b.priority || projectUpdatedAt(projects, b.projectId) - projectUpdatedAt(projects, a.projectId));
  scheduleItems.sort((a, b) => a.start.localeCompare(b.start));

  const dayStart = startOfToday(now);
  let doneToday = 0;
  for (const record of records) {
    const rows = await store.listMaterials(record.projectId);
    doneToday += rows.filter(row => row.status === 'done' && row.updatedAt >= dayStart && row.updatedAt < dayStart + DAY_MS).length;
  }

  return {
    generatedAt: now.getTime(),
    dataNote: '统计、待办与日程均由项目记录、物料状态和活动日期实时派生；没有数据来源的项目不展示。',
    stats: {
      activeProjects: projects.filter(p => p.status === 'active').length,
      pendingConfirmation: todos.filter(t => t.kind !== '交付').length,
      doneToday,
    },
    todos: todos.slice(0, 20),
    schedule: {
      items: scheduleItems,
      note: '日程只包含项目里填写的活动日期；审核与交付期限目前没有数据来源，因此不显示。',
    },
    projects,
  };
}

function projectUpdatedAt(projects: WorkspaceProject[], projectId: string): number {
  return projects.find(p => p.projectId === projectId)?.updatedAt ?? 0;
}
