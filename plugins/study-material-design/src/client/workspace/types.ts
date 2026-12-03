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

export type TodoKind = '方案确认' | '清单确认' | '审核' | '交付';

export interface WorkspaceTodoRow {
  id: string;
  kind: TodoKind;
  title: string;
  detail: string;
  projectId: string;
  projectName: string;
  priority: number;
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
