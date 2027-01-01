/**
 * Bid task strategy registered into the platform TaskStrategy seam (DESIGN §4).
 *
 * Recovery policy (recoverSubmitting):
 *   bid_parse   → always 'requeue' (local CPU, zero external billing)
 *   bid_analyze → 'mock' → 'requeue'; 'live' / missing / unknown → 'orphaned'
 *
 * Execution entry (execute):
 *   Under the per-task lock: re-read state.
 *     - live analyze found in `submitting` → submission_unknown (never re-call the model)
 *     - prepared → claim (submitting) → run outside the lock
 *     - parse found in `submitting` → safe to re-run (idempotent local work)
 *     - anything terminal/cancelled → do nothing
 */
import { existsSync, readFileSync } from 'node:fs';
import { withTaskLock } from './locks.ts';
import type { StorageDriver } from '../../storage/index.ts';
import type { TaskStrategy, TaskStrategyContext } from './types.ts';
import type { GenerationTask } from './task-store.ts';
import { bidMarkdownKey } from '../files.ts';
import { parseSource } from '../parse/parse.ts';
import type { BidStore } from '../store.ts';
import type { BidLlm } from '../analysis/llm.ts';
import { executeBidAnalyze, revokeBidAnalyzeRun } from '../analysis/runner.ts';
import { finishBidTask, type BidAnalyzeExec, type BidParseExec } from './records.ts';

export interface BidStrategyDeps {
  bidStore: BidStore;
  bidLlm?: BidLlm;
}

const PARSE_KINDS = new Set(['pdf', 'docx', 'xlsx', 'text', 'csv']);
// Parse tasks currently executing in this process. A duplicate delivery of the
// same taskId while its first run is still active must be rejected (N-P1-01);
// crash recovery resets submitting→prepared in sweep before it is re-run.
const activeParseTasks = new Set<string>();

async function bumpStageToParsed(bidStore: BidStore, projectId: string): Promise<void> {
  for (let i = 0; i < 5; i++) {
    const p = await bidStore.getProject(projectId);
    if (!p || p.stage !== 'created') return;
    const updated = await bidStore.patchProject(p.id, p.revision, { stage: 'parsed' });
    if (updated) return;
  }
}

async function executeBidParse(task: GenerationTask, ctx: TaskStrategyContext, deps: BidStrategyDeps): Promise<void> {
  const store = ctx.store;
  const bidStore = deps.bidStore;
  const taskId = task.taskId;
  const exec = task.exec as BidParseExec | undefined;
  const settle = async (patch: Record<string, unknown>): Promise<void> => {
    const wrote = await finishBidTask(store, taskId, patch);
    if (!wrote) await store.log(taskId, '任务状态已不在提交中，不覆盖已确定的终态');
  };
  if (!exec || typeof exec !== 'object' || typeof exec.fileId !== 'string') {
    await store.log(taskId, '解析任务执行载荷缺失或非法，已失败');
    await settle({
      state: 'failed',
      errorCode: 'bid_parse_failed',
      errorMessage: '解析任务执行载荷缺失或非法',
      error: { message: '解析任务执行载荷缺失或非法', nextStep: 'none' },
    });
    return;
  }
  const kind = exec.parser;
  if (!PARSE_KINDS.has(kind)) {
    await store.log(taskId, `不支持的解析类型：${String(kind)}`);
    await settle({
      state: 'failed',
      errorCode: 'bid_parse_failed',
      errorMessage: '不支持的解析类型',
      error: { message: '不支持的解析类型', nextStep: 'none' },
    });
    return;
  }

  const fileKey = `bid-file:${exec.fileId}`;
  const markdownKey = bidMarkdownKey(exec.projectId, exec.fileId);
  const deleteMarkdownQuiet = async (): Promise<void> => {
    if (typeof ctx.storage.delete !== 'function') return;
    try {
      await ctx.storage.delete(markdownKey);
    } catch (err) {
      console.warn('[bid] parse markdown cleanup failed:', (err as Error).name);
    }
  };

  // All file-state writebacks run under the per-file mutex and guard on parseTaskId,
  // so delete / reparse / cancel can never be overwritten by a late parse result.
  type PatchResult = 'ok' | 'deleted' | 'superseded';
  const patchForTask = (patch: Parameters<BidStore['patchFile']>[1], removeMarkdown: boolean): Promise<PatchResult> =>
    withTaskLock<PatchResult>(fileKey, async () => {
      const cur = await bidStore.getFile(exec.fileId);
      if (!cur || cur.projectId !== exec.projectId) {
        if (removeMarkdown) await deleteMarkdownQuiet();
        return 'deleted';
      }
      if (cur.parseTaskId !== taskId) return 'superseded';
      const updated = await bidStore.patchFile(cur.id, patch, { parseTaskId: taskId });
      if (!updated) {
        if (removeMarkdown) await deleteMarkdownQuiet();
        return 'deleted';
      }
      if (removeMarkdown) await deleteMarkdownQuiet();
      return 'ok';
    });

  const settleReplaced = async (why: PatchResult): Promise<void> => {
    if (why === 'deleted') {
      await store.log(taskId, '文件已被删除，解析结果丢弃');
      await settle({
        state: 'failed',
        errorCode: 'bid_parse_failed',
        errorMessage: '文件已删除或不存在',
        error: { message: '文件已删除或不存在', nextStep: 'none' },
        resultRef: { parseStatus: 'failed' },
      });
      return;
    }
    await store.log(taskId, '解析任务已被新的解析任务取代，结果丢弃');
    await settle({
      state: 'failed',
      errorCode: 'bid_parse_failed',
      errorMessage: '解析任务已被新的解析任务取代',
      error: { message: '解析任务已被新的解析任务取代', nextStep: 'retry' },
      resultRef: { parseStatus: 'failed' },
    });
  };

  const file = await bidStore.getFile(exec.fileId);
  if (!file || file.projectId !== exec.projectId) {
    await store.log(taskId, '文件已删除或不存在，解析终止');
    await settle({
      state: 'failed',
      errorCode: 'bid_parse_failed',
      errorMessage: '文件已删除或不存在',
      error: { message: '文件已删除或不存在', nextStep: 'none' },
      resultRef: { parseStatus: 'failed' },
    });
    return;
  }

  const failFile = async (message: string, detail?: string): Promise<void> => {
    const parseError = { code: 'bid_parse_failed', message, ...(detail ? { detail } : {}) };
    const res = await patchForTask({ parseStatus: 'failed', parser: kind, markdownKey: null, lineCount: null, parseError }, true);
    await store.log(taskId, `解析失败：${message}`);
    if (res !== 'ok') {
      await store.log(taskId, res === 'deleted' ? '文件已被删除，解析结果丢弃' : '解析任务已被新的解析任务取代，结果丢弃');
      await settle({
        state: 'failed',
        errorCode: 'bid_parse_failed',
        errorMessage: res === 'deleted' ? '文件已删除或不存在' : '解析任务已被新的解析任务取代',
        error: { message: res === 'deleted' ? '文件已删除或不存在' : '解析任务已被新的解析任务取代', nextStep: res === 'deleted' ? 'none' : 'retry' },
        resultRef: { parseStatus: 'failed' },
      });
      return;
    }
    await settle({
      state: 'failed',
      errorCode: 'bid_parse_failed',
      errorMessage: message,
      error: { message, nextStep: 'retry' },
      resultRef: { parseStatus: 'failed' },
    });
  };

  const sourcePath = ctx.storage.localPath(exec.sourceKey);
  if (!sourcePath || !existsSync(sourcePath)) {
    await failFile('原件副本缺失，请重新上传该文件');
    return;
  }
  let bytes: Buffer;
  try {
    bytes = readFileSync(sourcePath);
  } catch (err) {
    console.error('[bid] parse source read failed:', (err as Error).name);
    await failFile('读取原件失败，请重新上传该文件');
    return;
  }
  await store.log(taskId, `开始解析 · ${exec.filename} · ${kind} 解析器（${exec.byteSize.toLocaleString('en-US')} 字节）`);

  let out;
  try {
    out = await parseSource(kind as 'pdf' | 'docx' | 'xlsx' | 'text' | 'csv', bytes);
  } catch (err) {
    // Raw exception detail stays in server diagnostics; clients/task logs get a fixed message.
    console.error('[bid] parseSource failed:', (err as Error).name);
    await failFile('解析异常，无法解析该文件');
    return;
  }

  if (out.status === 'ready') {
    type ReadyResult = 'ok' | 'deleted' | 'superseded' | 'put_failed';
    const res = await withTaskLock<ReadyResult>(fileKey, async () => {
      const cur = await bidStore.getFile(exec.fileId);
      if (!cur || cur.projectId !== exec.projectId) return 'deleted';
      if (cur.parseTaskId !== taskId) return 'superseded';
      try {
        await ctx.storage.put(markdownKey, Buffer.from(out.markdown ?? '', 'utf8'), 'text/markdown; charset=utf-8');
      } catch (err) {
        console.error('[bid] parse markdown put failed:', (err as Error).name);
        return 'put_failed';
      }
      const updated = await bidStore.patchFile(cur.id, {
        parseStatus: 'ready',
        parser: out.parser,
        markdownKey,
        lineCount: out.lineCount,
        parseError: out.parseError,
      }, { parseTaskId: taskId });
      if (!updated) {
        await deleteMarkdownQuiet();
        return 'deleted';
      }
      return 'ok';
    });
    if (res === 'put_failed') {
      await failFile('解析产物写入失败，请稍后重试');
      return;
    }
    if (res !== 'ok') {
      await settleReplaced(res);
      return;
    }
    await bumpStageToParsed(bidStore, exec.projectId);
    const warnings = out.parseError?.warnings ?? [];
    await store.log(taskId, `解析完成 · ${out.lineCount} 行${warnings.length > 0 ? ` · ${warnings.length} 条警告` : ' · 无警告'}`);
    await store.patch(taskId, { progress: { done: 1, total: 1 } });
    await settle({ state: 'succeeded', resultRef: { parseStatus: 'ready', lineCount: out.lineCount, warnings } });
    return;
  }

  if (out.status === 'needs_ocr') {
    const message = out.parseError?.message ?? 'PDF 几乎不含可提取的文字，可能是扫描件，请上传文字版文件';
    const parseError = { code: 'bid_needs_ocr', message };
    const res = await patchForTask({ parseStatus: 'needs_ocr', parser: kind, markdownKey: null, lineCount: null, parseError }, true);
    await store.log(taskId, `解析失败：${message}`);
    if (res !== 'ok') {
      await settleReplaced(res);
      return;
    }
    await store.patch(taskId, { progress: { done: 1, total: 1 } });
    await settle({
      state: 'failed',
      errorCode: 'bid_needs_ocr',
      errorMessage: message,
      error: { message, nextStep: 'upload_text_version' },
      resultRef: { parseStatus: 'needs_ocr' },
    });
    return;
  }

  await failFile(out.parseError?.message ?? '解析失败', out.parseError?.detail);
}

async function tryExecuteBidAnalyze(task: GenerationTask, ctx: TaskStrategyContext, deps: BidStrategyDeps): Promise<void> {
  const store = ctx.store;
  const taskId = task.taskId;
  const exec = task.exec as BidAnalyzeExec | undefined;
  const mode = exec && typeof exec === 'object' ? exec.llmMode : undefined;
  const unknownMessage = '任务记录的模型模式缺失或非法';
  type Entry = { kind: 'run'; task: GenerationTask } | { kind: 'done' };
  const entry = await withTaskLock<Entry>(taskId, async () => {
    const cur = await store.get(taskId);
    if (!cur) return { kind: 'done' };
    const curMode = ((cur.exec as BidAnalyzeExec | undefined)?.llmMode) ?? undefined;
    if (cur.state === 'submitting') {
      // Execution entry reached for an already-claimed task: stalled BullMQ
      // redelivery / duplicate delivery. Live (or unknown) mode may already
      // have been billed → submission_unknown, never call the model again.
      // The decision and the terminal write share this critical section.
      if (curMode === 'live') {
        // Revoke synchronously under the same lock so the original run cannot
        // start another chunk or write back after this transition.
        revokeBidAnalyzeRun(taskId);
        await store.log(taskId, '执行入口发现模型分析任务处于提交中（请求可能已计费），转为结果待确认；不会再次调用模型');
        await store.patch(taskId, {
          state: 'submission_unknown',
          errorCode: 'bid_generation_failed',
          errorMessage: '模型请求可能已提交并计费，结果未能确认',
          error: { message: '模型请求可能已提交并计费，结果未能确认', nextStep: 'unknown' },
        });
        return { kind: 'done' };
      }
      if (curMode === 'mock') return { kind: 'run', task: cur };
      await store.log(taskId, `任务记录的模型模式缺失或非法（${String(curMode)}），拒绝调用模型，任务失败`);
      await store.patch(taskId, {
        state: 'failed',
        errorCode: 'bid_generation_failed',
        errorMessage: unknownMessage,
        error: { message: unknownMessage, nextStep: 'none' },
      });
      return { kind: 'done' };
    }
    if (cur.state !== 'prepared') return { kind: 'done' };
    // Claim first (prepared → submitting) so the terminal write below goes through
    // finishBidTask's submitting-only guard; an invalid frozen mode never reaches a model.
    await store.patch(taskId, { state: 'submitting' });
    if (curMode !== 'mock' && curMode !== 'live') {
      await store.log(taskId, `任务记录的模型模式缺失或非法（${String(mode)}），拒绝调用模型，任务失败`);
      await store.patch(taskId, {
        state: 'failed',
        errorCode: 'bid_generation_failed',
        errorMessage: unknownMessage,
        error: { message: unknownMessage, nextStep: 'none' },
      });
      return { kind: 'done' };
    }
    return { kind: 'run', task: { ...cur, state: 'submitting' } as GenerationTask };
  });

  if (entry.kind === 'done') return;
  await executeBidAnalyze(entry.task, ctx, deps);
}

export function createBidTaskStrategy(deps: BidStrategyDeps): TaskStrategy {
  return {
    matches(task: GenerationTask): boolean {
      const tt = (task as unknown as Record<string, unknown>).taskType;
      return typeof tt === 'string' && tt.startsWith('bid_');
    },
    async execute(task: GenerationTask, ctx: TaskStrategyContext): Promise<void> {
      const raw = task as unknown as Record<string, unknown>;
      const tt = raw.taskType;
      if (tt === 'bid_parse') {
        const claim = await withTaskLock<GenerationTask | null>(task.taskId, async () => {
          const cur = await ctx.store.get(task.taskId);
          if (!cur) return null;
          if (cur.state === 'prepared') {
            await ctx.store.patch(task.taskId, { state: 'submitting' });
            activeParseTasks.add(task.taskId);
            return { ...cur, state: 'submitting' } as GenerationTask;
          }
          // A live duplicate delivery while the first run is still executing must
          // not run concurrently: same taskId + same file guard would let the second
          // run overwrite/delete the first run's published result. Restart recovery
          // goes through sweep (submitting→prepared) before execution.
          if (cur.state === 'submitting' && !activeParseTasks.has(task.taskId)) {
            activeParseTasks.add(task.taskId);
            return cur;
          }
          return null;
        });
        if (!claim) return;
        try {
          await executeBidParse(claim, ctx, deps);
        } finally {
          activeParseTasks.delete(task.taskId);
        }
        return;
      }
      if (tt === 'bid_analyze') {
        await tryExecuteBidAnalyze(task, ctx, deps);
        return;
      }
      // Unknown bid_* task type: explicit failure, never fall through to image generation.
      // Under the task lock so a concurrent cancel (prepared → cancelled) or a
      // terminal state is never overwritten; an unknown type left in submitting by a
      // previous delivery also gets a defined terminal outcome instead of hanging.
      await withTaskLock(task.taskId, async () => {
        const cur = await ctx.store.get(task.taskId);
        if (!cur || (cur.state !== 'prepared' && cur.state !== 'submitting')) return;
        await ctx.store.log(task.taskId, `未知标书任务类型：${String(cur.taskType ?? tt)}`);
        await ctx.store.patch(task.taskId, {
          state: 'failed',
          errorCode: 'bid_generation_failed',
          errorMessage: `未知标书任务类型：${String(cur.taskType ?? tt)}`,
          error: { message: `未知标书任务类型：${String(cur.taskType ?? tt)}`, nextStep: 'none' },
        });
      });
    },
    recoverSubmitting(task: GenerationTask): 'requeue' | 'orphaned' {
      const raw = task as unknown as Record<string, unknown>;
      if (raw.taskType === 'bid_parse') return 'requeue';
      const exec = task.exec as BidAnalyzeExec | undefined;
      const mode = exec && typeof exec === 'object' ? exec.llmMode : undefined;
      return mode === 'mock' ? 'requeue' : 'orphaned';
    },
    async reconcileTerminal(task: GenerationTask, ctx: TaskStrategyContext): Promise<void> {
      // Cancelled parse tasks may have failed their file compensation (storage
      // error or process exit between cancel and reconcile). Re-run idempotently
      // from cancel retries and boot sweep; no-op once the file converged.
      const raw = task as unknown as Record<string, unknown>;
      if (raw.taskType === 'bid_parse' && task.state === 'cancelled') {
        await reconcileCancelledBidParse(deps.bidStore, ctx.storage, task);
      }
    },
  };
}

/**
 * P1-04: when a queued bid_parse task is cancelled before execution, the file row
 * must converge (no longer pointing at a cancelled task with pending status), and any
 * cleared old markdown artifact is removed. Runs under the same per-file mutex as
 * reparse/delete/parse-completion.
 */
export async function reconcileCancelledBidParse(bidStore: BidStore, storage: StorageDriver, task: GenerationTask): Promise<void> {
  const exec = task.exec as BidParseExec | undefined;
  if (!exec || typeof exec !== 'object' || typeof exec.fileId !== 'string') return;
  await withTaskLock(`bid-file:${exec.fileId}`, async () => {
    const file = await bidStore.getFile(exec.fileId);
    if (!file || file.projectId !== exec.projectId || file.parseTaskId !== task.taskId) return;
    if (file.parseStatus !== 'pending' && file.parseStatus !== 'parsing') return;
    const patched = await bidStore.patchFile(
      file.id,
      {
        parseStatus: 'failed',
        markdownKey: null,
        lineCount: null,
        parseError: { code: 'bid_task_cancelled', message: '解析任务已取消，请重新解析该文件' },
      },
      { parseTaskId: task.taskId },
    );
    if (!patched) return;
    if (typeof storage.delete === 'function') {
      try {
        await storage.delete(bidMarkdownKey(exec.projectId, exec.fileId));
      } catch (err) {
        console.warn('[bid] cancelled parse markdown cleanup failed:', (err as Error).name);
      }
    }
  });
}

/** Backwards-friendly alias matching DESIGN naming. */
export const createBidTaskStrategies = (deps: BidStrategyDeps): TaskStrategy[] => [createBidTaskStrategy(deps)];
