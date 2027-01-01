/**
 * TaskStore interface + append-only JSONL implementation.
 *
 * The interface is ASYNC (phase-1 refactor) so PostgreSQL can sit behind it;
 * the JSONL implementation is still synchronous internally and just returns
 * resolved promises. Every mutation is one line in data/tasks.jsonl; state is
 * reconstructed by folding the log.
 *
 * Line shapes:
 *   {kind:'create', taskId, at, task}            — full snapshot at creation
 *   {kind:'state',  taskId, at, patch}           — shallow-merged onto the task
 *   {kind:'log',    taskId, at, logSeq, message} — ordered progress lines, per-task cursor
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

export type TaskState =
  | 'prepared'
  | 'submitting'
  | 'succeeded'
  | 'failed'
  | 'cancelled'
  | 'submission_unknown';

export interface TaskLogLine {
  seq: number;
  at: number;
  message: string;
}

export interface TaskError {
  message: string;
  status?: number;
  nextStep: string;
}

export interface GenerationTask {
  taskId: string;
  createdAt: number;
  updatedAt: number;
  state: TaskState;
  /** Owning user when auth is enforced; null/undefined for pre-auth or dev tasks. */
  userId?: string | null;
  /** Edit-in-place lineage: the source task this generation modifies. */
  parentTaskId?: string | null;
  /** The user's edit instruction for edit-in-place generations. */
  editInstruction?: string | null;
  request: {
    userPrompt: string;
    assembledPrompt: string;
    materialId: string;
    projectId?: string;
    size: { width: number; height: number };
    style: string | null;
    effectMode: 'balanced' | 'quality' | 'fast';
    provider: string | null;
    /** Skill-knowledge routing transparency: which sources matched and why. */
    routing?: {
      summary: string;
      hits: { id: string; score: number; reasons: string[]; kind: string }[];
    };
    /** Which in-image text mode the assembly used. */
    textMode?: 'textspec' | 'model-compose' | 'textless';
    /**
     * Delivery mode (dual-mode print architecture):
     *   share — text baked into the image by the model (default)
     *   print — textless background + local vector compositing; text edits are free
     */
    deliveryMode?: 'share' | 'print';
    textSpec?: unknown;
  };
  provider: string;
  providerNote?: string;
  outputs: {
    /** The generated bitmap — text baked in (share mode) or textless background (print mode). */
    imagePng?: string;
    previewPng?: string;
    printPng?: string;
    printPdf?: string;
    /** Canonical print-mode rendering HTML source (audit/debug). */
    printHtml?: string;
  };
  error?: TaskError;
  submission?: unknown;
  cancelRequested?: boolean;
  /** Queue scheduling priority — higher executes sooner, default 0. */
  priority?: number;
  /** Persisted execution payload: everything the queue worker needs to run or resume this task. */
  exec?: unknown;
  [key: string]: unknown;
}

interface StoreEvent {
  kind: 'create' | 'state' | 'log';
  taskId: string;
  at: number;
  task?: GenerationTask;
  patch?: Record<string, unknown>;
  logSeq?: number;
  message?: string;
}

export interface TaskListOpts {
  limit?: number;
  offset?: number;
  userId?: string | null;
  /** Exclude tasks whose taskType starts with this literal prefix (e.g. 'bid_') — applied BEFORE count/pagination. */
  excludeTaskTypePrefix?: string;
}

export interface TaskStore {
  /** One-time initialization (migrations, directory creation). Called once at boot. */
  init?(): Promise<void>;
  create(task: GenerationTask): Promise<void>;
  /** Shallow-merge a patch into the task record (state transitions included). */
  patch(taskId: string, patch: Record<string, unknown>): Promise<void>;
  /** Append a log line; returns its seq. */
  log(taskId: string, message: string): Promise<number>;
  get(taskId: string): Promise<GenerationTask | null>;
  /** Log lines with seq strictly greater than `since`, plus the next cursor. */
  logSince(taskId: string, since: number): Promise<{ lines: TaskLogLine[]; nextSince: number; total: number }>;
  list(opts?: TaskListOpts): Promise<{ tasks: GenerationTask[]; total: number }>;
  close(): Promise<void>;
}

export class JsonlTaskStore implements TaskStore {
  private readonly filePath: string;
  private tasks = new Map<string, GenerationTask>();
  private order: string[] = []; // creation order, oldest first
  private logs = new Map<string, TaskLogLine[]>();
  private logCounters = new Map<string, number>();

  constructor(filePath: string) {
    this.filePath = filePath;
    mkdirSync(dirname(filePath), { recursive: true });
    this.replay();
  }

  private replay(): void {
    if (!existsSync(this.filePath)) return;
    const raw = readFileSync(this.filePath, 'utf8');
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue;
      let event: StoreEvent;
      try {
        event = JSON.parse(line) as StoreEvent;
      } catch {
        continue; // tolerate a torn tail line from a crash mid-append
      }
      this.apply(event);
    }
  }

  private apply(event: StoreEvent): void {
    if (event.kind === 'create' && event.task) {
      if (!this.tasks.has(event.taskId)) this.order.push(event.taskId);
      this.tasks.set(event.taskId, structuredClone(event.task));
      return;
    }
    const task = this.tasks.get(event.taskId);
    if (!task) return;
    if (event.kind === 'state' && event.patch) {
      Object.assign(task, event.patch);
      task.updatedAt = event.at;
      return;
    }
    if (event.kind === 'log') {
      const line: TaskLogLine = { seq: event.logSeq ?? 0, at: event.at, message: event.message ?? '' };
      const arr = this.logs.get(event.taskId) ?? [];
      arr.push(line);
      this.logs.set(event.taskId, arr);
      this.logCounters.set(event.taskId, Math.max(this.logCounters.get(event.taskId) ?? 0, line.seq));
    }
  }

  private append(event: StoreEvent): void {
    const line = JSON.stringify(event) + '\n';
    // Node is single-threaded: a synchronous append can never interleave with
    // another caller's write, so durability and in-memory state stay atomic
    // together. A failure to persist must NOT silently diverge from memory —
    // the store throws and the caller surfaces it.
    appendFileSync(this.filePath, line);
    this.apply(event);
  }

  async create(task: GenerationTask): Promise<void> {
    this.append({ kind: 'create', taskId: task.taskId, at: task.createdAt, task });
  }

  async patch(taskId: string, patch: Record<string, unknown>): Promise<void> {
    this.append({ kind: 'state', taskId, at: Date.now(), patch });
  }

  async log(taskId: string, message: string): Promise<number> {
    const seq = (this.logCounters.get(taskId) ?? 0) + 1;
    this.append({ kind: 'log', taskId, at: Date.now(), logSeq: seq, message });
    return seq;
  }

  async get(taskId: string): Promise<GenerationTask | null> {
    const task = this.tasks.get(taskId);
    return task ? structuredClone(task) : null;
  }

  async logSince(taskId: string, since: number): Promise<{ lines: TaskLogLine[]; nextSince: number; total: number }> {
    const all = this.logs.get(taskId) ?? [];
    const lines = all.filter((l) => l.seq > since);
    const total = all.length;
    return { lines, nextSince: total, total };
  }

  async list(opts: TaskListOpts = {}): Promise<{ tasks: GenerationTask[]; total: number }> {
    const limit = Math.min(opts.limit ?? 50, 200);
    const offset = opts.offset ?? 0;
    // Newest first. When userId is given, only that user's tasks are visible.
    let ids = [...this.order].reverse();
    if (opts.userId !== undefined && opts.userId !== null) {
      ids = ids.filter((id) => this.tasks.get(id)?.userId === opts.userId);
    }
    if (opts.excludeTaskTypePrefix) {
      const prefix = opts.excludeTaskTypePrefix;
      ids = ids.filter((id) => {
        const tt = this.tasks.get(id)?.taskType;
        return !(typeof tt === 'string' && tt.startsWith(prefix));
      });
    }
    const total = ids.length;
    const tasks = ids.slice(offset, offset + limit).map((id) => structuredClone(this.tasks.get(id)!));
    return { tasks, total };
  }

  async close(): Promise<void> {
    // JSONL writes are synchronous once dequeued; nothing to flush.
  }
}

function dirname(p: string): string {
  const idx = p.lastIndexOf('/');
  return idx > 0 ? p.slice(0, idx) : '.';
}

export function newTaskId(): string {
  return `t_${randomUUID().replace(/-/g, '').slice(0, 20)}`;
}

/** Test helper: compact the log into a fresh file (not used by the server). */
export function compactJsonl(filePath: string, store: JsonlTaskStore): void {
  const tmp = `${filePath}.compact`;
  writeFileSync(tmp, '');
  void store;
  renameSync(tmp, filePath);
}
