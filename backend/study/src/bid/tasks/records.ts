/**
 * Bid task records written into the platform TaskStore (DESIGN §4).
 * Records are structurally compatible with GenerationTask: they carry the
 * provider/request/outputs fields the Postgres task driver reads from real
 * columns, with the full JSON stored in task_body.
 */
import { newTaskId, type GenerationTask, type TaskStore } from './task-store.ts';
import type { BidTaskSummary } from '../types.ts';
import { withTaskLock } from './locks.ts';

export interface BidParseExec {
  projectId: string;
  fileId: string;
  parser: string;
  sourceKey: string;
  filename: string;
  mimeType: string;
  byteSize: number;
}

export interface BidAnalyzeExec {
  projectId: string;
  fileId: string;
  sectionId: string;
  itemIds: string[];
  force: boolean;
  llmMode: string;
  fileSha256: string;
  promptVersion: string;
}

export interface BidTaskOwner {
  userId: string | null;
  tenantId: string | null;
}

function baseRecord(taskType: 'bid_parse' | 'bid_analyze', owner: BidTaskOwner, projectId: string, fileId: string, inputSignature: string, progress: Record<string, unknown>, exec: unknown): GenerationTask {
  const now = Date.now();
  return {
    taskId: newTaskId(),
    createdAt: now,
    updatedAt: now,
    state: 'prepared',
    taskType,
    userId: owner.userId,
    tenantId: owner.tenantId,
    projectId,
    fileId,
    provider: 'bid',
    outputs: {},
    priority: 0,
    inputSignature,
    progress,
    exec,
    request: {
      userPrompt: '',
      assembledPrompt: '',
      materialId: '',
      projectId,
      size: { width: 0, height: 0 },
      style: null,
      effectMode: 'balanced',
      provider: null,
    },
  } as unknown as GenerationTask;
}

export function buildBidParseTask(owner: BidTaskOwner, exec: BidParseExec): GenerationTask {
  return baseRecord('bid_parse', owner, exec.projectId, exec.fileId, '', { done: 0, total: 1 }, exec);
}

export function buildBidAnalyzeTask(owner: BidTaskOwner, exec: BidAnalyzeExec, inputSignature: string): GenerationTask {
  return baseRecord('bid_analyze', owner, exec.projectId, exec.fileId, inputSignature, { done: 0, total: exec.itemIds.length, success: 0, error: 0, discarded: 0 }, exec);
}

/** Whitelist summary used by bid views and the generic task-detail endpoint. */
export function toBidTaskSummary(task: GenerationTask): BidTaskSummary & { progress: unknown } {
  const raw = task as unknown as Record<string, unknown>;
  const out: Record<string, unknown> = {
    taskId: task.taskId,
    state: task.state,
    fileId: typeof raw.fileId === 'string' ? raw.fileId : '',
    progress: raw.progress ?? null,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
  };
  for (const k of ['errorCode', 'errorMessage', 'resultRef']) if (raw[k] !== undefined) out[k] = raw[k];
  return out as unknown as BidTaskSummary & { progress: unknown };
}

/**
 * Terminal-state guard: only a task still in `submitting` may be settled.
 * A concurrent redelivery may have already moved it to submission_unknown;
 * that determined state is never overwritten. Returns true when written.
 */
export async function finishBidTask(store: TaskStore, taskId: string, patch: Record<string, unknown>): Promise<boolean> {
  return withTaskLock(taskId, async () => {
    const cur = await store.get(taskId);
    if (!cur || cur.state !== 'submitting') return false;
    await store.patch(taskId, patch);
    return true;
  });
}
