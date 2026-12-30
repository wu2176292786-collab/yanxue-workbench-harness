/** Shared shapes for the Mission Control workspace. Mirrors /api/workspace/overview. */

export type WorkspaceStage = 'plan' | 'material' | 'executing' | 'done' | 'archived';

export interface MaterialCounts {
  total: number;
  pending: number;
  generating: number;
  done: number;
  failed: number;
}

export interface WorkspaceProjectRow {
  projectId: string;
  name: string;
  school: string | null;
  theme: string | null;
  activityDate: string | null;
  activityStart: string | null;
  activityEnd: string | null;
  dateAssumedYear: boolean;
  location: string | null;
  headcount: number | null;
  status: string;
  stage: WorkspaceStage;
  materialCounts: MaterialCounts;
  createdAt: number;
  updatedAt: number;
}

export type TodoKind = '方案确认' | '清单确认' | '审核' | '交付' | '需求补充' | '成本核对' | '资源确认' | '成果复核' | '可导出';

export type TodoSeverity = 'blocker' | 'warning' | 'info' | 'ready';

export interface WorkspaceTodoRow {
  id: string;
  kind: TodoKind;
  title: string;
  detail: string;
  projectId: string;
  projectName: string;
  priority: number;
  /** M3 行动中心严重度；旧后端不返回时为 undefined。 */
  severity?: TodoSeverity;
  /** M3 直达的策划阶段（requirements / curriculum / resources / proposal / handbook / delivery）。 */
  targetStage?: string;
}

export interface ScheduleRow {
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
  todos: WorkspaceTodoRow[];
  schedule: { items: ScheduleRow[]; note: string };
  projects: WorkspaceProjectRow[];
}

/**
 * Data lifecycle shown by the panels. `ready` with an empty list is a valid
 * business state and gets its own empty copy inside each panel.
 */
export type LoadStatus = 'loading' | 'ready' | 'error' | 'forbidden' | 'expired' | 'offline' | 'stale';

export interface OverviewState {
  status: LoadStatus;
  data: WorkspaceOverview | null;
  error: string;
  lastSuccessAt: number | null;
  reload: () => void;
}
