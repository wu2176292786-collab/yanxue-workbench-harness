/**
 * 标书 18 项提取评测 — 复用生产抽取链路执行调用。
 *
 * 与 src/bid/analysis/runner.ts 的逐项调用保持一致：
 * segmentText 切块 → 每个切块用同一份 system / user 模板（maxTokens 4096, temperature 0.1）→
 * salvageJson → 必须是普通对象 → def.normalize → mergeResults 合并 → 最终 def.normalize。
 * 区别只在于结果留在内存里用于打分，不写库，且失败信息保留可读原因（已脱敏）。
 */
import { config } from '../../config.ts';
import type { BidLlm } from '../analysis/llm.ts';
import { BID_ITEM_BY_ID, mergeResults, salvageJson, segmentText, type BidItemDef } from '../analysis/tasks.ts';
import { BID_ITEM_IDS } from '../types.ts';
import type { EvalItemResult, EvalSampleRun } from './types.ts';

export const EVAL_MAX_TOKENS = 4096;
export const EVAL_TEMPERATURE = 0.1;
const MAX_ERROR_CHARS = 500;

export interface EvalSampleInput {
  sampleId: string;
  title: string;
  markdown: string;
  lineCount: number;
  parser: string;
  warnings: string[];
}

export interface RunEvaluationInput {
  samples: EvalSampleInput[];
  llm: BidLlm;
  chunkChars: number;
}

export interface SampleCallEstimate {
  sampleId: string;
  chunksPerItem: number;
  calls: number;
}

export interface CallEstimate {
  perSample: SampleCallEstimate[];
  totalCalls: number;
  totalInputChars: number;
}

/**
 * 估算一次评测的调用次数与输入字符数：
 * 每项独立吃完整切块列表，所以 calls = 切块数 × 18；
 * 输入字符只算用户消息里的 Markdown 正文（length × 18），不含系统提示词与模板文字。
 */
export function estimateCalls(
  samples: ReadonlyArray<Pick<EvalSampleInput, 'sampleId' | 'markdown'>>,
  chunkChars: number = config.bid.analysisChunkChars,
): CallEstimate {
  const items = BID_ITEM_IDS.length;
  const perSample: SampleCallEstimate[] = [];
  let totalCalls = 0;
  let totalInputChars = 0;
  for (const sample of samples) {
    const chunksPerItem = segmentText(sample.markdown, chunkChars).length;
    const calls = chunksPerItem * items;
    perSample.push({ sampleId: sample.sampleId, chunksPerItem, calls });
    totalCalls += calls;
    totalInputChars += sample.markdown.length * items;
  }
  return { perSample, totalCalls, totalInputChars };
}

/** 把模型/解析异常整理成可读且不含凭据的消息。 */
export function safeErrorMessage(err: unknown): string {
  let message = err instanceof Error ? err.message : String(err);
  if (message.trim() === '') message = err instanceof Error ? err.name : '未知错误';
  const secrets = [config.enhance.apiKey, process.env.ENHANCE_API_KEY, process.env.STUDIO_LLM_API_KEY];
  for (const secret of secrets) {
    if (typeof secret === 'string' && secret.length >= 4) message = message.split(secret).join('***');
  }
  message = message
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1***')
    .replace(/\bsk-[A-Za-z0-9_-]{6,}/g, 'sk-***')
    .replace(/((?:api[_-]?key|access[_-]?token|secret|token)\s*[=:]\s*)[^\s,;"']+/gi, '$1***');
  return message.length > MAX_ERROR_CHARS ? `${message.slice(0, MAX_ERROR_CHARS)}…` : message;
}

async function runItem(def: BidItemDef, chunks: readonly string[], llm: BidLlm): Promise<EvalItemResult> {
  const startedAt = Date.now();
  let calls = 0;
  let model: string | undefined;
  let merged: Record<string, unknown> | null = null;
  try {
    for (const chunk of chunks) {
      const user = def.userTemplate.replace('{{markdown}}', () => chunk);
      calls++;
      const res = await llm.complete({
        system: def.system,
        user,
        maxTokens: EVAL_MAX_TOKENS,
        temperature: EVAL_TEMPERATURE,
      });
      if (typeof res.model === 'string' && res.model !== '') model = res.model;
      const parsed = salvageJson(res.content);
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('模型返回非法 JSON');
      }
      const normalized = def.normalize(parsed);
      merged = merged === null ? normalized : (mergeResults(merged, normalized) as Record<string, unknown>);
    }
    const result = def.normalize(merged ?? {});
    return {
      itemId: def.id,
      status: 'success',
      result,
      calls,
      durationMs: Date.now() - startedAt,
      ...(model !== undefined ? { model } : {}),
    };
  } catch (err) {
    return {
      itemId: def.id,
      status: 'error',
      result: null,
      error: safeErrorMessage(err),
      calls,
      durationMs: Date.now() - startedAt,
      ...(model !== undefined ? { model } : {}),
    };
  }
}

export async function runEvaluation(input: RunEvaluationInput): Promise<EvalSampleRun[]> {
  const { samples, llm, chunkChars } = input;
  const runs: EvalSampleRun[] = [];
  for (const sample of samples) {
    const chunks = segmentText(sample.markdown, chunkChars);
    const items: EvalItemResult[] = [];
    for (const itemId of BID_ITEM_IDS) {
      const def = BID_ITEM_BY_ID.get(itemId);
      if (!def) throw new Error(`BID_ITEMS 注册表缺少解析项：${itemId}`);
      items.push(await runItem(def, chunks, llm));
    }
    runs.push({
      sampleId: sample.sampleId,
      title: sample.title,
      markdownChars: sample.markdown.length,
      lineCount: sample.lineCount,
      chunksPerItem: chunks.length,
      parser: sample.parser,
      warnings: [...sample.warnings],
      items,
      // 保留解析出的 Markdown 原文，供 buildReport 判定每条金标检查的源文本可得性。
      sourceText: sample.markdown,
    });
  }
  return runs;
}
