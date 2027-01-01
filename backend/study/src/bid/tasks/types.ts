import type { StorageDriver } from '../../storage/index.ts';
import type { GenerationTask, TaskStore } from './task-store.ts';

export interface TaskStrategyContext { store: TaskStore; storage: StorageDriver }

export interface TaskStrategy {
  matches(task: GenerationTask): boolean;
  execute(task: GenerationTask, ctx: TaskStrategyContext): Promise<void>;
  recoverSubmitting(task: GenerationTask): 'requeue' | 'orphaned';
  reconcileTerminal?(task: GenerationTask, ctx: TaskStrategyContext): Promise<void>;
}

/** Minimal executor seam used by bid services. */
export interface BidTaskExecutor {
  schedule(taskId: string): Promise<void>;
  sweep?(): Promise<void>;
  close?(): Promise<void>;
}
