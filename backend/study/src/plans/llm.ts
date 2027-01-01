/**
 * Shared text-LLM client for the plan-parsing / material-suggestion layer.
 * Same endpoint shape as enhance.ts (MiniMax /text/chatcompletion_v2 or
 * OpenAI-compatible /chat/completions) but factored so both plan endpoints
 * share one implementation, and tests stub globalThis.fetch.
 */
import { config } from '../config.ts';

export class TextLlmError extends Error {
  readonly kind: 'config' | 'upstream' | 'empty';
  /** HTTP status from the upstream gateway, when the failure was an HTTP response. */
  readonly status?: number;
  /** True only for transient failures that a bounded retry may safely repeat. */
  readonly retryable: boolean;
  constructor(message: string, kind: 'config' | 'upstream' | 'empty', opts: { status?: number; retryable?: boolean } = {}) {
    super(message);
    this.kind = kind;
    if (opts.status !== undefined) this.status = opts.status;
    this.retryable = opts.retryable ?? false;
  }
}

export interface TextLlmConfig {
  apiKey: string | null;
  baseUrl: string;
  model: string;
}

/**
 * 图像工作台的画面构思默认复用这里的文字模型（同一个网关里的 MiniMax），
 * 也可以通过 studio 配置单独指定模型——留出「之后换 DeepSeek 并用真实出图对比」的余地。
 */
export function studioLlmConfig(): TextLlmConfig {
  return config.studio.apiKey ? config.studio : config.enhance;
}

export function textLlmConfigured(cfg: TextLlmConfig = config.enhance): boolean {
  return Boolean(cfg.apiKey);
}

export interface TextLlmResult {
  truncated?: boolean;
  content: string;
  model: string;
  durationMs: number;
  /** 上游返回的 token 用量；没有返回时为 null（学习引擎用它记录每次复盘的费用）。 */
  usage: { promptTokens: number; completionTokens: number } | null;
}

export async function callTextLlm(opts: {
  /** 后台复盘自行处理截断，并保留上游用量。 */
  reportTruncation?: boolean;
  system: string;
  user: string;
  /** 不传则请求体里不带 max_tokens，由上游按模型自身能力写完；显式传了就按传的限。 */
  maxTokens?: number;
  temperature?: number;
  timeoutMs?: number;
  /** 缺省用 enhance（方案解析 / 物料建议）；画面构思传 studioLlmConfig()。 */
  cfg?: TextLlmConfig;
}): Promise<TextLlmResult> {
  const cfg = opts.cfg ?? config.enhance;
  if (!cfg?.apiKey) throw new TextLlmError('文本模型服务未配置', 'config');
  const baseUrl = cfg.baseUrl.replace(/\/$/, '');
  const chatUrl = /minimax/i.test(baseUrl) ? `${baseUrl}/text/chatcompletion_v2` : `${baseUrl}/chat/completions`;
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 30_000);
  let resp: Response;
  try {
    resp = await fetch(chatUrl, {
      method: 'POST',
      headers: { authorization: `Bearer ${cfg.apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        model: cfg.model,
        messages: [
          { role: 'system', content: opts.system },
          { role: 'user', content: opts.user },
        ],
        // maxTokens 不传就不带这个字段：先推理后作答的模型撞上任何人为上限都可能正文未起就被掐断，
        // 而按量计费用多少花多少，设上限买不到任何东西（2026-12-22 用户决策，原 printpipe6 热修复入库）。
        ...(opts.maxTokens === undefined ? {} : { max_tokens: opts.maxTokens }),
        temperature: opts.temperature ?? 0.2,
      }),
      signal: controller.signal,
    });
  } catch (err) {
    // 超时是 AbortController 主动断的，浏览器/Node 给的英文消息（This operation was aborted）不能给用户看。
    if ((err as Error).name === 'AbortError') throw new TextLlmError('文字模型这次想得太久，超时了，请再试一次', 'upstream');
    // Connection resets and refused sockets are usually transient; the bid adapter retries them a bounded number of times.
    throw new TextLlmError(`文本模型服务连接失败：${(err as Error).message}`, 'upstream', { retryable: true });
  } finally {
    clearTimeout(timer);
  }
  if (!resp.ok) {
    const text = (await resp.text().catch(() => '')).slice(0, 160);
    const retryable = resp.status === 408 || resp.status === 425 || resp.status === 429 || resp.status >= 500;
    throw new TextLlmError(`文本模型服务返回 ${resp.status}：${text}`, 'upstream', { status: resp.status, retryable });
  }
  const data = (await resp.json().catch(() => null)) as {
    choices?: { finish_reason?: string; message?: { content?: string } }[];
    usage?: { prompt_tokens?: number; completion_tokens?: number };
  } | null;
  const choice = data?.choices?.[0];
  const content = choice?.message?.content?.trim() ?? '';
  const truncated = opts.reportTruncation && choice?.finish_reason === 'length';
  if (!content && !truncated) {
    // 先推理后作答的模型撞上 max_tokens 时正文是空的；这时说「没写完」比「空内容」有用。
    const message = choice?.finish_reason === 'length' ? '文字模型这次没写完就断了，请再试一次' : '文本模型服务返回了空内容';
    throw new TextLlmError(message, 'upstream');
  }
  const u = data?.usage;
  const usage = u && Number.isFinite(u.prompt_tokens) && Number.isFinite(u.completion_tokens)
    ? { promptTokens: Number(u.prompt_tokens), completionTokens: Number(u.completion_tokens) } : null;
  return { content, ...(truncated ? { truncated: true } : {}), model: cfg.model, durationMs: Date.now() - started, usage };
}

/** Extract the first JSON object from model output — tolerates prose wrapping and code fences. */
export function salvageJson(content: string): unknown {
  const stripped = content.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
  try {
    return JSON.parse(stripped);
  } catch {
    const m = stripped.match(/\{[\s\S]*\}/);
    if (m) {
      try {
        return JSON.parse(m[0]);
      } catch {
        /* fall through */
      }
    }
  }
  return null;
}
