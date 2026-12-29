import type { ReviewJob } from './model.ts';

const failures = {
  budget: '模型预算已用完',
  timeout: '模型调用超时',
  rate_limit: '模型请求过于频繁',
  unavailable: '模型服务暂时不可用',
  access: '模型服务拒绝访问',
  unconfigured: '复盘模型未配置',
  truncated: '模型回复不完整',
  invalid_response: '模型回复格式异常',
  rejected: '模型服务未接受请求',
  unknown: '复盘未完成',
};

export type Failure = keyof typeof failures;
export type Source = 'business' | 'test' | 'unknown';

export function safeFailure(value: unknown): Failure {
  return typeof value === 'string' && Object.hasOwn(failures, value) ? value as Failure : 'unknown';
}

export function failureCode(message?: string): Failure {
  if (message === 'model_unconfigured') return 'unconfigured';
  if (message === 'review_truncated') return 'truncated';
  return (Object.keys(failures) as Failure[]).find(code => failures[code] === message) ?? 'unknown';
}

export function failureMessage(error: unknown) {
  if (!(error instanceof Error)) return failures.unknown;
  const message = error.message;
  const response = /^文本模型服务返回 (\d{3})：/.exec(message);
  if (response) {
    const status = Number(response[1]);
    if (/\b(?:global_)?budget_(?:exceeded|exhausted)\b|budget exceeded|insufficient_quota/i.test(message)) return failures.budget;
    if (status === 408 || status === 504) return failures.timeout;
    if (status === 429) return failures.rate_limit;
    if (status === 401 || status === 403) return failures.access;
    return status >= 500 ? failures.unavailable : failures.rejected;
  }
  if (/超时|timeout/i.test(message) || error.name === 'AbortError') return failures.timeout;
  if (message.startsWith('文本模型服务连接失败')) return failures.unavailable;
  if (message === '文本模型服务未配置') return failures.unconfigured;
  if (['复盘模型没有返回 JSON', '复盘操作列表格式错误', '复盘缺少操作列表', '文本模型服务返回了空内容'].includes(message)) return failures.invalid_response;
  return failures.unknown;
}

export function reviewLabels() {
  let verified: Record<string, { reason?: unknown; source?: unknown; calls?: Record<string, unknown> }> = {};
  try {
    const labels = JSON.parse(process.env.YX_LEARNING_REVIEW_LABELS_JSON || '{}');
    if (labels && typeof labels === 'object' && !Array.isArray(labels)) verified = labels;
  } catch {
    verified = {};
  }
  return (job: ReviewJob) => {
    const label = Object.hasOwn(verified, job.id) ? verified[job.id] : undefined;
    const session = job.sessionId ?? '';
    let source: Source = 'unknown';
    if (label?.source === 'test' || label?.source === 'business' || label?.source === 'unknown') source = label.source;
    else if (/^(?:itest|codex-audit|test|e2e|smoke|qa|eval)[-_.:]/i.test(session)) source = 'test';
    else if (/^session-[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(session)) source = 'business';
    const reason = failureCode(job.error);
    const confirmed = reason === 'unknown' && safeFailure(label?.reason) !== 'unknown';
    const callReason = (attempt: number, round: number) => safeFailure(label?.calls?.[attempt + '.' + round]);
    return { source, reason: confirmed ? safeFailure(label?.reason) : reason, confirmed, callReason };
  };
}
