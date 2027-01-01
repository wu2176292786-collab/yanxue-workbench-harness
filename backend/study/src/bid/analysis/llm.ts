/**
 * BidLlm seam (DESIGN §7): the only way bid analysis talks to a model.
 *  - MockBidLlm (default): deterministic, zero external requests.
 *  - LiveBidLlm: wraps the platform text-llm client; only selected when the
 *    task record was frozen with llmMode 'live' (which itself requires the
 *    process env BID_LLM_MODE=live).
 */
import { callTextLlm } from '../../plans/llm.ts';
import { mockItemResult, parseMockItemId } from './mock.ts';

export interface BidLlmRequest {
  system: string;
  user: string;
  maxTokens?: number;
  temperature?: number;
}

export interface BidLlmResult {
  content: string;
  model: string;
  durationMs: number;
}

export interface BidLlm {
  complete(req: BidLlmRequest): Promise<BidLlmResult>;
}

export class MockBidLlm implements BidLlm {
  async complete(req: BidLlmRequest): Promise<BidLlmResult> {
    const itemId = parseMockItemId(req.system);
    if (!itemId) throw new Error('Mock 模型无法从系统提示首行识别任务标识');
    const result = mockItemResult(itemId);
    return { content: JSON.stringify(result), model: 'mock-bid-llm', durationMs: 0 };
  }
}

const LIVE_TIMEOUT_MS = 120_000;

export class LiveBidLlm implements BidLlm {
  async complete(req: BidLlmRequest): Promise<BidLlmResult> {
    // Live models may be reasoning models whose visible answer starts only after
    // hidden reasoning. A fixed output cap lets reasoning consume the budget and
    // truncates the JSON, so leave max_tokens to the upstream model's own limit.
    const res = await callTextLlm({
      system: req.system,
      user: req.user,
      temperature: req.temperature ?? 0.1,
      timeoutMs: LIVE_TIMEOUT_MS,
    });
    return { content: res.content, model: res.model, durationMs: res.durationMs };
  }
}

/**
 * Resolve the model for a frozen task mode. Returns null for a missing or
 * unknown mode — callers must refuse to call any model in that case.
 */
export function resolveBidLlm(mode: unknown, override?: BidLlm): BidLlm | null {
  if (mode === 'mock') return override ?? new MockBidLlm();
  if (mode === 'live') return override ?? new LiveBidLlm();
  return null;
}
