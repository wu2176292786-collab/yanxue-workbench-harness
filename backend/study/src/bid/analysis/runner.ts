/**
 * bid_analyze execution (DESIGN §4, §7): per-item extraction with chunking,
 * salvageJson + strict normalization, atomic write-back protection, progress
 * and terminal-state honesty.
 */
import { existsSync, readFileSync } from 'node:fs';
import { config } from '../../config.ts';
import type { TaskStrategyContext } from '../tasks/types.ts';
import type { GenerationTask } from '../tasks/task-store.ts';
import { newBidAnalysisItemId, type BidStore } from '../store.ts';
import type { BidAnalysisItem, BidFile } from '../types.ts';
import { finishBidTask } from '../tasks/records.ts';
import type { BidAnalyzeExec } from '../tasks/records.ts';
import { withTaskLock } from '../tasks/locks.ts';
import { resolveBidLlm, type BidLlm } from './llm.ts';
import { BID_ITEM_BY_ID, PROMPT_VERSION, computeItemSignature, mergeResults, salvageJson, segmentText } from './tasks.ts';

// In-process execution tokens for live/mock analysis: a redelivery that moves a
// task to submission_unknown (or a cancel) revokes the original run synchronously
// so it cannot start another chunk or write back after the state changed.
const activeAnalyzeRuns = new Map<string, { revoked: boolean }>();

export function revokeBidAnalyzeRun(taskId: string): void {
  const run = activeAnalyzeRuns.get(taskId);
  if (run) run.revoked = true;
}

function isProtectedItem(item: BidAnalysisItem | null): boolean {
  return !!item && (item.editedBy !== null || item.status === 'edited');
}

export interface BidRunDeps {
  bidStore: BidStore;
  /** Test seam: injected model transport (bypasses live config check). */
  bidLlm?: BidLlm;
}

function renderResultMarkdown(label: string, result: Record<string, unknown>): string {
  return `### ${label}\n\n\`\`\`json\n${JSON.stringify(result, null, 2)}\n\`\`\`\n`;
}

function toViewItem(item: BidAnalysisItem) {
  return {
    itemId: item.itemId,
    label: item.label,
    outputMode: item.outputMode,
    status: item.status,
    result: item.resultJson ?? null,
    resultMarkdown: item.resultMarkdown ?? null,
    inputSignature: item.inputSignature,
    revision: item.revision,
    editedBy: item.editedBy,
    protected: item.editedBy !== null || item.status === 'edited',
    error: item.error ?? null,
    updatedAt: item.updatedAt,
  };
}

export async function executeBidAnalyze(task: GenerationTask, ctx: TaskStrategyContext, deps: BidRunDeps): Promise<void> {
  const store = ctx.store;
  const bidStore = deps.bidStore;
  const taskId = task.taskId;
  const exec = task.exec as BidAnalyzeExec | undefined;
  const rawTask = task as unknown as Record<string, unknown>;
  const tenantId = typeof rawTask.tenantId === 'string' ? rawTask.tenantId : null;

  const failEarly = async (message: string, logLine: string, resultRef?: Record<string, unknown>): Promise<void> => {
    await store.log(taskId, logLine);
    const wrote = await finishBidTask(store, taskId, {
      state: 'failed',
      errorCode: 'bid_generation_failed',
      errorMessage: message,
      error: { message, nextStep: 'retry' },
      ...(resultRef ? { resultRef } : {}),
    });
    if (!wrote) await store.log(taskId, '任务状态已不在提交中（可能已转为结果待确认），不覆盖已确定的终态');
  };

  const run = { revoked: false };
  activeAnalyzeRuns.set(taskId, run);
  try {
    const logStopped = async (stateLabel?: string): Promise<void> => {
      await store.log(taskId, stateLabel ? `任务状态已变为 ${stateLabel}，停止后续解析与写入` : '任务状态已变更，停止后续解析与写入');
    };
    // All task-state reads that gate work or writes share the per-task lock with
    // claim / redelivery / cancel / terminal transitions.
    const stopIfNotSubmitting = async (): Promise<boolean> => {
      const cur = await withTaskLock(taskId, async () => {
        if (run.revoked) return null;
        return store.get(taskId);
      });
      if (cur && cur.state === 'submitting') return false;
      await logStopped(cur ? cur.state : undefined);
      return true;
    };
    const patchProgress = (): Promise<void> => withTaskLock(taskId, async () => {
      if (run.revoked) return;
      const cur = await store.get(taskId);
      if (!cur || cur.state !== 'submitting') return;
      await store.patch(taskId, { progress: { done, total, success, error: errorCount, discarded } });
    });
    if (!exec || typeof exec !== 'object' || !Array.isArray(exec.itemIds) || exec.itemIds.length === 0) {
      await failEarly('分析任务执行载荷缺失或非法', '分析任务执行载荷缺失或非法，已失败');
      return;
    }
    const llmMode = exec.llmMode;
    const llm = resolveBidLlm(llmMode, deps.bidLlm);
    if (!llm || (llmMode !== 'mock' && llmMode !== 'live')) {
      // Never call a model for a missing/unknown frozen mode (Gate 2 re-review P0-2).
      await failEarly('任务记录的模型模式缺失或非法，已拒绝调用模型', '任务记录的模型模式缺失或非法，拒绝外呼，任务失败');
      return;
    }
    if (exec.promptVersion !== PROMPT_VERSION) {
      await failEarly('提示词版本已更新，旧任务结果不再写入', `提示词版本已更新（任务 ${String(exec.promptVersion)} ≠ 当前 ${PROMPT_VERSION}），旧任务不再调用模型或写入结果，任务失败`);
      return;
    }

    const file: BidFile | null = await bidStore.getFile(exec.fileId);
    if (!file || file.projectId !== exec.projectId || file.sha256 !== exec.fileSha256) {
      await failEarly('文件已变更或已删除，任务终止', '文件已变更或已删除（与任务冻结的 sha256 不一致），任务终止，不写入任何结果');
      return;
    }
    if (!file.markdownKey) {
      await failEarly('解析文本尚未生成', '文件尚无解析文本，任务失败');
      return;
    }
    const mdPath = ctx.storage.localPath(file.markdownKey);
    if (!mdPath || !existsSync(mdPath)) {
      await failEarly('解析文本副本缺失', '文件解析文本副本缺失，任务失败');
      return;
    }
    const markdown = readFileSync(mdPath, 'utf8');
    const chunks = segmentText(markdown, config.bid.analysisChunkChars);
    const total = exec.itemIds.length;
    const sectionId = typeof exec.sectionId === 'string' ? exec.sectionId : '';
    const itemKey = (itemId: string) => ({ projectId: exec.projectId, fileId: exec.fileId, sectionId, itemId });
    const isEditedNow = async (itemId: string): Promise<boolean> => isProtectedItem(await bidStore.getItem(itemKey(itemId)));
    const startedAtLabel = llmMode === 'live' ? 'Live' : 'Mock';
    await store.log(taskId, `开始解析 ${total} 项（${startedAtLabel} 模式）`);

    let done = 0;
    let success = 0;
    let errorCount = 0;
    let discarded = 0;
    // Actual model-call failures, including ones whose error state could not be
    // written because an existing good result is protected. Terminal state uses
    // this so "all calls failed but a prior result survived" is never succeeded.
    let modelFailures = 0;

    const baseItem = (itemId: string, label: string, signature: string): BidAnalysisItem => ({
      id: newBidAnalysisItemId(),
      projectId: exec.projectId,
      fileId: exec.fileId,
      tenantId: file.tenantId ?? tenantId ?? '',
      sectionId,
      taskId,
      itemId,
      label,
      outputMode: 'json' as const,
      inputSignature: signature,
      editedBy: null,
      revision: 0,
      status: 'missing',
      resultJson: null,
      resultMarkdown: null,
      error: null,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });

    // P0-02: eligibility check and the model request START happen under the task
    // lock; the network wait itself is awaited outside the lock. A redelivery
    // that changes state or an edit of the item is therefore linearized either
    // before this request starts or after it returns — never between check and start.
    type StartResult =
      | { started: true; promise: Promise<{ content: string }> }
      | { started: false; reason: 'state' | 'edited'; state?: string };
    const startChunk = (itemId: string, userText: string, def: (typeof BID_ITEM_BY_ID extends Map<string, infer T> ? T : never)): Promise<StartResult> =>
      withTaskLock<StartResult>(taskId, async () => {
        if (run.revoked) return { started: false, reason: 'state' };
        const cur = await store.get(taskId);
        if (!cur || cur.state !== 'submitting') return { started: false, reason: 'state', ...(cur ? { state: cur.state } : {}) };
        if (await isEditedNow(itemId)) return { started: false, reason: 'edited' };
        const promise = llm.complete({ system: def.system, user: userText, maxTokens: 4096, temperature: 0.1 });
        return { started: true, promise };
      });

    type WriteOutcome = 'written' | 'discarded' | 'state_changed';
    // Result/error writeback, its outcome log and progress patch are one critical
    // section with terminal transitions (finishBidTask / redelivery / cancel also
    // take this lock). Lifecycle diagnostic logs (start/extract/summary/skip/stop)
    // are best-effort and may be appended after a terminal transition; they never write results/progress.
    const writeSuccess = (existingId: string | null, itemForInsert: BidAnalysisItem, signature: string, observedRevision: number, final: Record<string, unknown>, resultMarkdown: string, label: string): Promise<WriteOutcome> =>
      withTaskLock<WriteOutcome>(taskId, async () => {
        if (run.revoked) return 'state_changed';
        const cur = await store.get(taskId);
        if (!cur || cur.state !== 'submitting') return 'state_changed';
        let wrote = false;
        try {
          if (existingId) {
            wrote = await bidStore.writeModelResult(
              existingId,
              { fileSha256: exec.fileSha256, signature, observedRevision },
              { status: 'success', resultJson: final, resultMarkdown, taskId },
            );
          } else {
            wrote = await bidStore.createItem(
              { ...itemForInsert, status: 'success', resultJson: final, resultMarkdown, error: null },
              { fileSha256: exec.fileSha256 },
            );
          }
        } catch (err) {
          console.error('[bid] analysis result writeback failed:', (err as Error).name);
          wrote = false;
        }
        if (wrote) {
          success++;
          await store.log(taskId, `✓ ${itemForInsert.itemId} ${label}`);
        } else {
          discarded++;
          await store.log(taskId, `↷ ${itemForInsert.itemId} ${label}：结果未写入（文件已变更或被人工更新），保留现有结果`);
        }
        done++;
        await store.patch(taskId, { progress: { done, total, success, error: errorCount, discarded } });
        return wrote ? 'written' : 'discarded';
      });
    const writeError = (existingId: string | null, itemForInsert: BidAnalysisItem, signature: string, observedRevision: number, message: string, label: string): Promise<WriteOutcome> =>
      withTaskLock<WriteOutcome>(taskId, async () => {
        if (run.revoked) return 'state_changed';
        const cur = await store.get(taskId);
        if (!cur || cur.state !== 'submitting') return 'state_changed';
        modelFailures++;
        let wroteError = false;
        try {
          if (existingId) {
            wroteError = await bidStore.writeModelResult(
              existingId,
              { fileSha256: exec.fileSha256, signature, observedRevision },
              { status: 'error', error: message, taskId },
            );
          } else {
            wroteError = await bidStore.createItem(
              { ...itemForInsert, status: 'error', resultJson: null, resultMarkdown: null, error: message },
              { fileSha256: exec.fileSha256 },
            );
          }
        } catch (err) {
          console.error('[bid] analysis error writeback failed:', (err as Error).name);
          wroteError = false;
        }
        // Mutually exclusive accounting: an error outcome is counted once, either as
        // a recorded item error or (when the error state could not be written because
        // an existing result is preserved) as discarded. Never both.
        if (wroteError) {
          errorCount++;
          await store.log(taskId, `✗ ${itemForInsert.itemId}：${message}`);
        } else {
          discarded++;
          await store.log(taskId, `↷ ${itemForInsert.itemId} ${label}：模型调用失败但错误状态未写入（文件已变更或被人工更新），保留现有结果：${message}`);
        }
        done++;
        await store.patch(taskId, { progress: { done, total, success, error: errorCount, discarded } });
        return wroteError ? 'written' : 'discarded';
      });

    for (const itemId of exec.itemIds) {
      if (await stopIfNotSubmitting()) return;
      const def = BID_ITEM_BY_ID.get(itemId);
      if (!def) {
        errorCount++;
        done++;
        await store.log(taskId, `✗ ${itemId}：未知解析项`);
        await patchProgress();
        continue;
      }
      const signature = computeItemSignature(exec.fileSha256, itemId);
      await store.log(taskId, `开始提取 ${itemId} ${def.label}`);
      // Snapshot the current row BEFORE calling the model (observed revision).
      const existing = await bidStore.getItem(itemKey(itemId));
      if (isProtectedItem(existing)) {
        // Protection is re-checked at execution time: an item edited after the task
        // was enqueued is skipped without calling the model.
        discarded++;
        done++;
        await store.log(taskId, `↷ ${itemId} ${def.label}：已有人工编辑保护，跳过模型调用`);
        await patchProgress();
        continue;
      }
      const observedRevision = existing?.revision ?? 0;
      let merged: Record<string, unknown> | null = null;
      let stopReason: 'state' | 'edited' | null = null;
      let stoppedState: string | undefined;
      try {
        for (const chunk of chunks) {
          const user = def.userTemplate.replace('{{markdown}}', () => chunk);
          const started = await startChunk(itemId, user, def);
          if (!started.started) {
            stopReason = started.reason;
            stoppedState = started.state;
            break;
          }
          const res = await started.promise;
          // Both normal and exceptional returns re-check state and edit protection
          // before another chunk or any writeback.
          if (run.revoked) { stopReason = 'state'; break; }
          if (await stopIfNotSubmitting()) { stopReason = 'state'; break; }
          if (await isEditedNow(itemId)) { stopReason = 'edited'; break; }
          const parsed = salvageJson(res.content);
          if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
            throw new Error('模型返回非法 JSON');
          }
          const normalized = def.normalize(parsed);
          merged = merged === null ? normalized : (mergeResults(merged, normalized) as Record<string, unknown>);
        }
        if (stopReason === 'state') {
          if (await stopIfNotSubmitting()) return;
          await logStopped(stoppedState);
          return;
        }
        if (stopReason === 'edited') {
          discarded++;
          done++;
          await store.log(taskId, `↷ ${itemId} ${def.label}：已有人工编辑保护，停止后续分段，结果未写入，保留现有结果`);
          await patchProgress();
          continue;
        }
        const final = def.normalize(merged ?? {});
        const resultMarkdown = renderResultMarkdown(def.label, final);
        const outcome = await writeSuccess(
          existing?.id ?? null,
          baseItem(itemId, def.label, signature),
          signature,
          observedRevision,
          final,
          resultMarkdown,
          def.label,
        );
        if (outcome === 'state_changed') {
          if (await stopIfNotSubmitting()) return;
          await logStopped();
          return;
        }
      } catch (err) {
        // Model/parse exceptions: no error item or progress write after the task
        // left submitting. Raw upstream text stays in server diagnostics only.
        const rawName = err instanceof Error ? err.name : 'Error';
        console.error('[bid] analysis model call failed:', rawName);
        const message = err instanceof Error && err.message === '模型返回非法 JSON' ? err.message : '模型调用失败，请稍后重试';
        if (await stopIfNotSubmitting()) return;
        const outcome = await writeError(
          existing?.id ?? null,
          baseItem(itemId, def.label, signature),
          signature,
          observedRevision,
          message,
          def.label,
        );
        if (outcome === 'state_changed') {
          if (await stopIfNotSubmitting()) return;
          await logStopped();
          return;
        }
      }
    }

    // Re-check file version once more before settling (late-result protection is
    // enforced atomically in the store per item; this only affects task status).
    const resultRef = { fileId: exec.fileId, done, total, success, error: errorCount, discarded };
    const allFailed = success === 0 && (errorCount > 0 || modelFailures > 0);
    if (allFailed) {
      const summary = discarded > 0
        ? `解析完成 · 成功 ${success} 项 · 失败 ${errorCount} 项 · 保留现有 ${discarded} 项`
        : `解析完成 · 成功 ${success} 项 · 失败 ${errorCount} 项`;
      await store.log(taskId, summary);
      const wrote = await finishBidTask(store, taskId, {
        state: 'failed',
        errorCode: 'bid_generation_failed',
        errorMessage: '全部解析项均失败，请稍后重试或单项重跑',
        error: { message: '全部解析项均失败，请稍后重试或单项重跑', nextStep: 'retry' },
        resultRef,
      });
      if (!wrote) await store.log(taskId, '任务状态已不在提交中（可能已转为结果待确认），不覆盖已确定的终态');
      return;
    }
    await store.log(taskId, `解析完成 · 成功 ${success} 项 · 失败 ${errorCount} 项${discarded > 0 ? ` · 保留现有 ${discarded} 项` : ''}`);
    const wrote = await finishBidTask(store, taskId, { state: 'succeeded', resultRef });
    if (!wrote) await store.log(taskId, '任务状态已不在提交中（可能已转为结果待确认），不覆盖已确定的终态');
  } finally {
    if (activeAnalyzeRuns.get(taskId) === run) activeAnalyzeRuns.delete(taskId);
  }
}

export { toViewItem };
