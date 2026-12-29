/**
 * 后台复盘：排队、取任务、调便宜模型、逐条校验后写入、生成「我记住了」摘要。
 *
 * 实例里的插件在回合结束时（到节拍、有回复、未打断）把对话摘要发来；这里排队，后台逐个处理。
 * 用户全程不等待：入队立即返回，复盘失败也不影响对话。
 *
 * 规则取自 NousResearch/hermes-agent v1.0.8（a6a7059）agent/background_review.py：
 * - 复盘只能写学习库（_review_tool_whitelist / _run_review_fork 的调用约束，只取规则不取实现）；
 * - 同一会话同时只跑一个，排队中的同一会话任务只留最新一份（prepare_background_review_run 与延后队列）；
 * - 动作摘要（summarize_background_review_actions 及 L661–796 的辅助函数）：只报告真正写成功的操作。
 * Copyright (c) 2025 Nous Research，MIT 许可，全文见同目录 LICENSE-hermes.txt。
 *
 * 差异：一次调用返回一组 JSON 操作（最多两轮：第一轮可以要方法全文）；失败退避重试，最多 3 次；
 * 每租户每天有次数上限；记录每次复盘的 token 用量。
 */
import { proposeCandidate, previewCandidate, type CandidateInput } from './candidates.ts';
import { withMember } from './identity.ts';
import { recordMetric, type MetricEvent } from './metrics.ts';
import { memoryType, resolvePolicy } from './policy.ts';
import type { ContextStore } from '../context/store.ts';
import type { TextLlmResult } from '../plans/llm.ts';
import { mutate, newId, NO_CHANGE, type LearnCtx } from './ledger.ts';
import { applyMemoryOps, type MemoryOp } from './memory.ts';
import { applyMethodOp, getMethod, listMethods, renderMethodContent, type MethodOp } from './methods.ts';
import {
  LIMITS,
  LearningRefusal,
  MEMORY_TARGETS,
  SESSION_ID_RE,
  preview,
  type LearningConfig,
  type MemoryRecord,
  type MemoryTarget,
  type ReviewJob,
  type ReviewUsage,
} from './model.ts';
import { reviewSystemPrompt, reviewUserPrompt } from './prompts.ts';
import { readSettings, takeDailySlot } from './settings.ts';
import { boundaryViolation, redactPii } from './threats.ts';
import { failureCode, failureMessage } from './diagnostics.ts';

export const QUEUE_SCOPE = 'system:learning';
const LEASE_MS = 10 * 60_000;
const KEEP_MS = 30 * 86_400_000;
const MAX_MEMORY_OPS = 10;
const MAX_METHOD_OPS = 5;

interface QueuePointer {
  scope: string;
  jobId: string;
  sessionId: string;
  nextAttemptAt: number;
}

export type LlmFn = (opts: {
  reportTruncation?: boolean;
  system: string;
  user: string;
  maxTokens?: number;
  temperature?: number;
  timeoutMs?: number;
}) => Promise<TextLlmResult>;

export interface ReviewDeps {
  store: ContextStore;
  now: () => number;
  /** 平台密钥调的便宜模型；没配置时为 null（不入队）。 */
  llm: LlmFn | null;
  config: LearningConfig;
}

export interface EnqueueInput {
  settingsEpoch?: number;
  reviewToken?: string;
  sessionId: string;
  digest: string;
  loadedMethods: string[];
  reviewMemory: boolean;
  reviewSkills: boolean;
}

export interface EnqueueResult {
  queued: boolean;
  jobId?: string;
  superseded?: boolean;
  reason?: string;
  message?: string;
}

export function parseEnqueue(body: Record<string, unknown>): EnqueueInput {
  const sessionId = typeof body.sessionId === 'string' && SESSION_ID_RE.test(body.sessionId) ? body.sessionId : '';
  if (!sessionId) throw new LearningRefusal('invalid_args', 'sessionId 不正确');
  const digest = typeof body.digest === 'string' ? redactPii(body.digest).slice(-LIMITS.digestMax) : '';
  if (!digest.trim()) throw new LearningRefusal('invalid_args', '需要对话摘要 digest');
  const loadedMethods = Array.isArray(body.loadedMethods)
    ? [...new Set(body.loadedMethods.filter((n): n is string => typeof n === 'string').slice(0, 20))]
    : [];
  const reviewMemory = body.reviewMemory === true;
  const reviewSkills = body.reviewSkills === true;
  if (!reviewMemory && !reviewSkills)
    throw new LearningRefusal('invalid_args', 'reviewMemory 和 reviewSkills 至少一个为 true');
  const settingsEpoch = body.settingsEpoch;
  if (
    settingsEpoch !== undefined &&
    (typeof settingsEpoch !== 'number' || !Number.isSafeInteger(settingsEpoch) || settingsEpoch < 0)
  ) {
    throw new LearningRefusal('invalid_args', 'settingsEpoch 不正确');
  }
  return {
    sessionId,
    digest,
    loadedMethods,
    reviewMemory,
    reviewSkills,
    settingsEpoch,
    reviewToken: typeof body.reviewToken === 'string' ? body.reviewToken : undefined,
  };
}

/** 入队。返回 queued=false 时带原因：租户关闭、自动复盘没打开、模型没配置、当天到上限。 */
export async function enqueueReview(ctx: LearnCtx, deps: ReviewDeps, input: EnqueueInput): Promise<EnqueueResult> {
  return withMember(ctx.store, ctx.principal ?? ctx.scope, async () => {
    const result = await enqueueLocked(ctx, deps, input);
    if (!result.queued && result.reason) await recordMetric(ctx, { type: 'denied', reason: result.reason });
    return result;
  });
}

async function enqueueLocked(ctx: LearnCtx, deps: ReviewDeps, input: EnqueueInput): Promise<EnqueueResult> {
  const settings = await readSettings(ctx);
  if (input.settingsEpoch !== undefined && input.settingsEpoch !== (settings.epoch ?? 0))
    return { queued: false, reason: 'disabled', message: '学习设置已变化，旧摘要已丢弃' };
  if (!settings.enabled) return { queued: false, reason: 'disabled', message: '企业已关闭学习功能' };
  if (!deps.config.autoReview)
    return {
      queued: false,
      reason: 'auto_review_off',
      message: '自动复盘没有打开（评测过线后才打开），前台工具照常可用',
    };
  if (!deps.llm) return { queued: false, reason: 'model_unconfigured', message: '复盘模型没有配置' };
  const { view } = await resolvePolicy(ctx, deps);
  if (!view.canSubmitReview || !view.enabled)
    return { queued: false, reason: view.enabled ? 'unauthorized' : 'disabled' };
  if (input.reviewToken !== view.reviewToken || input.settingsEpoch !== view.epoch)
    return { queued: false, reason: 'stale_context' };
  input = {
    ...input,
    reviewMemory: input.reviewMemory && view.allowedTypes.some((t) => t !== 'method'),
    reviewSkills: input.reviewSkills && view.allowedTypes.includes('method'),
  };
  if (!input.reviewMemory && !input.reviewSkills) return { queued: false, reason: 'type_forbidden' };
  if (!input.reviewSkills) input.loadedMethods = [];
  const now = deps.now();
  const jobs = await ctx.store.list<ReviewJob>(ctx.scope, 'learning_review');
  for (const row of jobs) {
    const job = row.record;
    if (job.status !== 'queued' && job.status !== 'running' && job.createdAt < now - KEEP_MS)
      await ctx.store.delete(ctx.scope, 'learning_review', job.id);
  }
  // 同一会话还在排队的那份被新摘要取代：新摘要已经包含旧摘要的内容，不另占名额。
  const waiting = jobs.find(
    (r) =>
      r.record.reviewToken === view.reviewToken &&
      (r.record.settingsEpoch ?? 0) === (settings.epoch ?? 0) &&
      r.record.sessionId === input.sessionId &&
      r.record.status === 'queued' &&
      r.record.attempts === 0,
  );
  if (waiting) {
    const replaced = await mutate<ReviewJob>(ctx.store, ctx.scope, 'learning_review', waiting.record.id, (job) => {
      if (!job || job.status !== 'queued' || job.attempts !== 0) return NO_CHANGE;
      return {
        ...job,
        digest: input.digest,
        loadedMethods: [...new Set([...job.loadedMethods, ...input.loadedMethods])],
        reviewMemory: job.reviewMemory || input.reviewMemory,
        reviewSkills: job.reviewSkills || input.reviewSkills,
      };
    });
    if (replaced.changed) {
      await ensurePointer(ctx, replaced.after!);
      return { queued: true, jobId: waiting.record.id, superseded: true };
    }
  }
  try {
    await takeDailySlot(ctx, deps.config.dailyCap);
  } catch (error) {
    if (error instanceof LearningRefusal && error.code === 'daily_cap')
      return { queued: false, reason: 'daily_cap', message: error.message };
    throw error;
  }
  const job: ReviewJob = {
    principal: ctx.principal ?? ctx.scope,
    reviewToken: view.reviewToken,
    mode: view.canAutoApply ? 'auto' : 'shadow',
    allowedTypes: view.allowedTypes,
    id: newId('rv', now),
    settingsEpoch: settings.epoch ?? 0,
    sessionId: input.sessionId,
    status: 'queued',
    reviewMemory: input.reviewMemory,
    reviewSkills: input.reviewSkills,
    digest: input.digest,
    loadedMethods: input.loadedMethods,
    attempts: 0,
    nextAttemptAt: now,
    createdAt: now,
    notified: false,
  };
  if ((await ctx.store.put(ctx.scope, 'learning_review', job.id, job, 0)) === null) throw new Error('复盘任务编号冲突');
  await ensurePointer(ctx, job);
  return { queued: true, jobId: job.id };
}

async function ensurePointer(ctx: LearnCtx, job: ReviewJob) {
  await mutate<QueuePointer>(ctx.store, QUEUE_SCOPE, 'learning_queue', `${ctx.scope}|${job.id}`, (current) =>
    current
      ? NO_CHANGE
      : { scope: ctx.scope, jobId: job.id, sessionId: job.sessionId, nextAttemptAt: job.nextAttemptAt },
  );
}

async function cancellation(ctx: LearnCtx, deps: ReviewDeps) {
  const { view } = await resolvePolicy(ctx, deps);
  return view.reasonCodes.includes('expired') ? ('expired' as const) : ('superseded' as const);
}

async function stillEnabled(ctx: LearnCtx, deps: ReviewDeps, job: ReviewJob) {
  if (!job.principal || !job.reviewToken) return false;
  const { view } = await resolvePolicy(ctx, deps);
  return (
    view.canSubmitReview &&
    view.reviewToken === job.reviewToken &&
    view.epoch === job.settingsEpoch &&
    view.effectiveMode === job.mode
  );
}

interface ModelPlan {
  memory: (MemoryOp & { target: MemoryTarget })[];
  methods: MethodOp[];
  needFull: string[];
  note: string;
}

/** 校验模型输出的形状；不合规的单条丢弃并记录，整体不是 JSON 才算失败（会重试）。 */
export function parsePlan(content: string, rejected: string[]): ModelPlan {
  // 只解析完整对象，禁止从截断的操作数组中捞出单项提交。
  const text = content
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '');
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error('复盘模型没有返回 JSON');
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('复盘模型没有返回 JSON');
  const obj = raw as Record<string, unknown>;
  for (const key of ['memory', 'methods', 'need_full']) {
    if (key in obj && !Array.isArray(obj[key])) throw new Error('复盘操作列表格式错误');
  }
  if (!['memory', 'methods', 'need_full'].some((key) => key in obj)) throw new Error('复盘缺少操作列表');
  const memory: ModelPlan['memory'] = [];
  for (const item of Array.isArray(obj.memory) ? obj.memory : []) {
    if (!item || typeof item !== 'object') continue;
    const op = item as Record<string, unknown>;
    if (!MEMORY_TARGETS.includes(op.target as MemoryTarget) || typeof op.action !== 'string') {
      rejected.push(`记忆操作格式不对：${preview(JSON.stringify(op), 80)}`);
      continue;
    }
    memory.push({
      target: op.target as MemoryTarget,
      action: op.action,
      ...(typeof op.content === 'string' ? { content: op.content } : {}),
      ...(typeof op.old_text === 'string' ? { old_text: op.old_text } : {}),
    });
  }
  const methods: MethodOp[] = [];
  for (const item of Array.isArray(obj.methods) ? obj.methods : []) {
    if (!item || typeof item !== 'object' || typeof (item as Record<string, unknown>).action !== 'string') continue;
    const op = item as MethodOp;
    if (
      [op.body, op.new_string, op.file_content].some(
        (value) => value !== undefined && (typeof value !== 'string' || value.length > 600),
      )
    ) {
      rejected.push('后台方法单次写入内容超过 600 字或格式错误，已跳过');
      continue;
    }
    methods.push(op);
  }
  const needFull = (Array.isArray(obj.need_full) ? obj.need_full : [])
    .filter((n): n is string => typeof n === 'string')
    .slice(0, 5);
  if (memory.length > MAX_MEMORY_OPS) rejected.push(`记忆操作超过 ${MAX_MEMORY_OPS} 条，多出的没有执行`);
  if (methods.length > MAX_METHOD_OPS) rejected.push(`方法操作超过 ${MAX_METHOD_OPS} 条，多出的没有执行`);
  return {
    memory: memory.slice(0, MAX_MEMORY_OPS),
    methods: methods.slice(0, MAX_METHOD_OPS),
    needFull,
    note: typeof obj.note === 'string' ? obj.note.slice(0, 300) : '',
  };
}

const memoryLines = (target: MemoryTarget, r: Awaited<ReturnType<typeof applyMemoryOps>>): string[] => {
  const label = target === 'user' ? '偏好' : '企业备忘';
  return [
    ...r.outcome.added.map((e) => `${label}：${preview(e, 80)}`),
    ...r.outcome.patched.map((p) => `${label}（更新）：${preview(p.after, 80)}`),
    ...r.outcome.removed.map((e) => `删去了过时的${label}：${preview(e, 60)}`),
  ];
};

interface Gathered {
  fullMethods: { name: string; content: string }[];
  readSet: Set<string>;
  versions: Map<string, number>;
  memoryRevs: Record<MemoryTarget, number>;
}

/** 按名字（或「名字:文件路径」）取全文，记入「已读」集合。归档的、不存在的跳过。 */
async function gather(ctx: LearnCtx, refs: string[], into: Gathered): Promise<void> {
  for (const ref of refs) {
    const [name, path] = ref.split(/:(.+)/) as [string, string | undefined];
    const method = await getMethod(ctx, name);
    if (!method || method.state === 'archived') continue;
    // 两轮之间若版本改变，保留最早读到的版本，写回时拒绝混合快照。
    if (!into.versions.has(name)) into.versions.set(name, method.version);
    if (path) {
      const file = method.files.find((f) => f.path === path);
      if (!file || into.readSet.has(`${name}\u0000${path}`)) continue;
      into.fullMethods.push({ name: `${name}:${path}`, content: file.content });
      into.readSet.add(`${name}\u0000${path}`);
    } else if (!into.readSet.has(name)) {
      into.fullMethods.push({ name, content: renderMethodContent(method) });
      into.readSet.add(name);
    }
  }
}

async function runModel(
  ctx: LearnCtx,
  deps: ReviewDeps,
  job: ReviewJob,
  usage: ReviewUsage,
  rejected: string[],
): Promise<{ plan: ModelPlan; gathered: Gathered }> {
  const memory = (target: MemoryTarget) => ctx.store.get<MemoryRecord>(ctx.scope, 'learning_memory', target);
  const [userRow, memoryRow, methods] = await Promise.all([memory('user'), memory('memory'), listMethods(ctx)]);
  const userEntries = job.allowedTypes?.includes('preference') ? (userRow?.record.entries ?? []) : [];
  const memoryEntries = job.allowedTypes?.includes('insight') ? (memoryRow?.record.entries ?? []) : [];
  const catalog = (job.reviewSkills ? methods : []).map((m) => ({
    name: m.name,
    title: m.title,
    description: m.description,
    locked: m.locked,
  }));
  const gathered: Gathered = {
    fullMethods: [],
    readSet: new Set(),
    versions: new Map(methods.map((m) => [m.name, m.version])),
    memoryRevs: { user: userRow?.rev ?? 0, memory: memoryRow?.rev ?? 0 },
  };
  await gather(ctx, job.loadedMethods, gathered);
  const system = reviewSystemPrompt({ memory: job.reviewMemory, skills: job.reviewSkills });
  let plan: ModelPlan | null = null;
  let compactRetry = false;
  for (let round = 1; round <= 2; round += 1) {
    const permitted = await withMember(ctx.store, job.principal!, async () => {
      const current = await ctx.store.get<ReviewJob>(ctx.scope, 'learning_review', job.id);
      return (
        current?.record.status === 'running' &&
        current.record.attempts === job.attempts &&
        (await stillEnabled(ctx, deps, job))
      );
    });
    if (!permitted) throw new LearningRefusal('learning_disabled', '学习开关已变化');
    const maxTokens = compactRetry ? 8192 : 4000;
    const at = deps.now();
    const event = {
      type: 'call' as const,
      jobId: job.id,
      attempt: job.attempts,
      round,
      at,
      purpose: (round === 1 ? 'initial' : compactRetry ? 'rescue' : 'read') as 'initial' | 'read' | 'rescue',
    };
    const receipt = async (metric: MetricEvent) => {
      // 清除和在途响应并发时，清除后的个人空间不能被迟到回执重新创建。
      try {
        await ctx.store.transaction(ctx.scope, async () => {
          if (await ctx.store.get(ctx.scope, 'learning_review', job.id)) await recordMetric(ctx, metric);
        });
      } catch {
        /* 统计异常不改变学习结果 */
      }
    };
    usage.calls += 1;
    let result: TextLlmResult;
    try {
      result = await deps.llm!({
        system: compactRetry
          ? system + '\n上次输出被截断。只返回最重要的一项，步骤压缩至 100 字内，不写解释。'
          : system,
        user: reviewUserPrompt({
          userEntries,
          memoryEntries,
          catalog,
          fullMethods: gathered.fullMethods,
          digest: job.digest,
          round: compactRetry ? 1 : round,
        }),
        maxTokens,
        temperature: 0.1,
        timeoutMs: 90_000,
        reportTruncation: true,
      });
    } catch (err) {
      await receipt({ ...event, failed: true, failure: failureCode(failureMessage(err)),
        model: 'unknown', usage: null, durationMs: deps.now() - at });
      throw err;
    }
    await receipt({
      ...event,
      model: result.model,
      usage: result.usage,
      durationMs: result.durationMs,
      truncated: !!result.truncated || (result.usage?.completionTokens ?? 0) >= maxTokens,
    });
    usage.model = result.model;
    usage.durationMs += result.durationMs;
    usage.promptTokens += result.usage?.promptTokens ?? 0;
    usage.completionTokens += result.usage?.completionTokens ?? 0;
    if (result.truncated || (result.usage?.completionTokens ?? 0) >= maxTokens) {
      if (round === 2) throw new LearningRefusal('review_truncated', '复盘输出仍被截断，未写入，不继续重试');
      compactRetry = true;
      continue;
    }
    plan = parsePlan(result.content, rejected);
    const missing = plan.needFull.filter((ref) => !gathered.readSet.has(ref.replace(':', '\u0000')));
    if (!job.reviewSkills || round === 2 || !missing.length) break;
    const before = gathered.fullMethods.length;
    await gather(ctx, missing, gathered);
    if (gathered.fullMethods.length === before) break; // 要的都不存在：按第一轮的结果执行
  }
  // 只给了经营数字或档期，不能从用户没有传授的内容推导企业方法。
  const userLines = job.digest.split('\n').filter((line) => /^(?:【用户】|用户[：:])/.test(line));
  if (
    userLines.length &&
    userLines.every((line) => boundaryViolation(line)) &&
    !userLines.some((line) => /(?:先|之前|每次|务必|必须).{0,8}(?:核对|确认|查询|检查|查验|复核)/.test(line))
  ) {
    if (plan!.memory.length || plan!.methods.length) rejected.push('仅有经营事实，未保存推断出的偏好或方法');
    return { plan: { memory: [], methods: [], needFull: [], note: '' }, gathered };
  }
  return { plan: plan!, gathered };
}

/** 把模型给出的操作逐条校验后写入。复盘不删除方法、不删参考文件。 */
async function applyPlan(
  ctx: LearnCtx,
  job: ReviewJob,
  plan: ModelPlan,
  gathered: Gathered,
  rejected: string[],
): Promise<string[]> {
  const lines: string[] = [];
  let count = 0;
  // 只有通过与 Auto 相同的校验后，观察模式才保存差异，正式库不参与试写。
  const observe = async (input: CandidateInput, index: string) => {
    if (job.mode !== 'shadow') {
      await previewCandidate(ctx, input);
      return false;
    }
    await proposeCandidate(ctx, input, {
      scope: 'personal',
      source: '后台复盘 · 任务 ' + job.id,
      operationId: job.id + ':' + index,
      reviewToken: job.reviewToken!,
      allowedTypes: job.allowedTypes!,
    });
    count++;
    return true;
  };
  if (plan.memory.length && !job.reviewMemory) rejected.push('这次只复盘方法，记忆操作没有执行');
  if (job.reviewMemory) {
    for (const target of MEMORY_TARGETS) {
      const ops = plan.memory.filter((op) => op.target === target);
      if (!ops.length) continue;
      if (!job.allowedTypes?.includes(memoryType(target))) {
        rejected.push('未授权的记忆类型');
        continue;
      }
      const row = await ctx.store.get<MemoryRecord>(ctx.scope, 'learning_memory', target);
      if ((row?.rev ?? 0) !== gathered.memoryRevs[target]) {
        rejected.push(`${target} 在复盘期间有新版本，本次跳过`);
        continue;
      }
      try {
        if (!(await observe({ kind: 'memory', target, ops }, target)))
          lines.push(...memoryLines(target, await applyMemoryOps(ctx, target, ops)));
      } catch (error) {
        if (!(error instanceof LearningRefusal)) throw error;
        rejected.push(`${target === 'user' ? '偏好' : '备忘'}没有写入：${error.message}`);
      }
    }
  }
  if (plan.methods.length && !job.reviewSkills) rejected.push('这次只复盘记忆，方法操作没有执行');
  if (job.reviewSkills) {
    for (const [index, op] of plan.methods.entries()) {
      if (!job.allowedTypes?.includes('method') || typeof op.name !== 'string' || op.name.startsWith('shared.')) {
        rejected.push('方法不在允许范围内');
        continue;
      }
      if (op.action === 'delete' || op.action === 'remove_file') {
        rejected.push(`复盘不删除方法内容（${op.name ?? '?'}）`);
        continue;
      }
      if (!['create', 'patch', 'write_file'].includes(op.action)) {
        rejected.push('后台只允许新建方法、局部修改和写参考文件');
        continue;
      }
      try {
        if (op.name && op.action !== 'create') {
          const method = await getMethod(ctx, op.name);
          if (!method || method.version !== gathered.versions.get(op.name)) {
            rejected.push(`方法 ${op.name} 版本已变化，本次跳过`);
            continue;
          }
        }
        if (await observe({ kind: 'method', op, readSet: gathered.readSet }, 'method:' + index)) continue;
        const result = await applyMethodOp(ctx, op, { readSet: gathered.readSet });
        if (result.method) gathered.versions.set(result.name, result.method.version);
        if (result.line) lines.push(result.line);
      } catch (error) {
        if (!(error instanceof LearningRefusal)) throw error;
        rejected.push(`方法 ${op.name ?? '?'} 没有写入：${error.message}`);
      }
    }
  }
  if (count) lines.push('有待核实建议（' + count + ' 项），请到企业空间查看。');
  return lines;
}

const backoff = (attempts: number) => 30_000 * 4 ** Math.max(0, attempts - 1);

/** 处理一个到期的任务。抢不到（别处已在处理、已完成）直接返回 false。 */
export async function processPointer(deps: ReviewDeps, pointer: QueuePointer): Promise<boolean> {
  const now = deps.now();
  const pointerId = `${pointer.scope}|${pointer.jobId}`;
  if (!deps.config.autoReview) return false;
  const original = await deps.store.get<ReviewJob>(pointer.scope, 'learning_review', pointer.jobId);
  const principal = original?.record.principal ?? pointer.scope;
  const ctx: LearnCtx = {
    store: deps.store,
    scope: pointer.scope,
    principal,
    now: deps.now,
    actor: 'review',
    origin: 'background_review',
    jobId: pointer.jobId,
  };
  const job = await withMember(
    deps.store,
    principal,
    async () => {
      const claimed = await mutate<ReviewJob>(
        deps.store,
        pointer.scope,
        'learning_review',
        pointer.jobId,
        (current) => {
          if (!current || current.nextAttemptAt > now) return NO_CHANGE;
          const stuck = current.status === 'running' && (current.startedAt ?? 0) <= now - LEASE_MS;
          if (current.status !== 'queued' && !stuck) return NO_CHANGE;
          return { ...current, status: 'running', startedAt: now, attempts: current.attempts + 1 };
        },
      );
      if (!claimed.changed) {
        if (!claimed.after || !['queued', 'running'].includes(claimed.after.status))
          await deps.store.delete(QUEUE_SCOPE, 'learning_queue', pointerId);
        return null;
      }
      if (!(await stillEnabled(ctx, deps, claimed.after!))) {
        const status = await cancellation(ctx, deps);
        await mutate<ReviewJob>(deps.store, pointer.scope, 'learning_review', pointer.jobId, (j) =>
          j ? { ...j, status, digest: '', loadedMethods: [], finishedAt: now, notified: true } : NO_CHANGE,
        );
        await deps.store.delete(QUEUE_SCOPE, 'learning_queue', pointerId);
        return null;
      }
      await mutate<QueuePointer>(deps.store, QUEUE_SCOPE, 'learning_queue', pointerId, (p) =>
        p ? { ...p, nextAttemptAt: now + LEASE_MS } : NO_CHANGE,
      );
      return claimed.after;
    },
    [pointer.scope],
  );
  if (!job) return false;
  const usage: ReviewUsage = { model: '', calls: 0, promptTokens: 0, completionTokens: 0, durationMs: 0, ...job.usage };
  const rejected: string[] = [];
  const finish = async (patch: Partial<ReviewJob>, keepPointer = false) => {
    await mutate<ReviewJob>(deps.store, pointer.scope, 'learning_review', job.id, (j) =>
      j ? { ...j, ...patch, usage, ...(keepPointer ? {} : { digest: '', loadedMethods: [] }) } : NO_CHANGE,
    );
    if (keepPointer)
      await mutate<QueuePointer>(deps.store, QUEUE_SCOPE, 'learning_queue', pointerId, (p) =>
        p ? { ...p, nextAttemptAt: patch.nextAttemptAt ?? now } : NO_CHANGE,
      );
    else await deps.store.delete(QUEUE_SCOPE, 'learning_queue', pointerId);
  };
  // 模型调用在事务外。提交前重新验证开关世代与租约，过期的 worker 不得覆盖新任务。
  const settle = (write: () => Promise<void>) =>
    withMember(
      deps.store,
      principal,
      async () => {
        const row = await deps.store.get<ReviewJob>(ctx.scope, 'learning_review', job.id);
        if (row?.record.status !== 'running' || row.record.attempts !== job.attempts) return;
        if (!(await stillEnabled(ctx, deps, job))) {
          await finish({
            status: await cancellation(ctx, deps),
            finishedAt: deps.now(),
            error: '学习开关已变化',
            notified: true,
          });
          return;
        }
        await write();
      },
      [pointer.scope],
    );
  try {
    if (!deps.llm) throw new LearningRefusal('model_unconfigured', '复盘模型没有配置');
    const { plan, gathered } = await runModel(ctx, deps, job, usage, rejected);
    await settle(async () => {
      const lines = await applyPlan(ctx, job, plan, gathered, rejected);
      if (rejected.length)
        await recordMetric(ctx, { type: 'rejection', jobId: job.id, attempt: job.attempts, count: rejected.length });
      await finish({
        status: 'done',
        note: plan.note,
        error: undefined,
        finishedAt: deps.now(),
        lines,
        rejected,
        notified: lines.length === 0,
      });
    });
  } catch (error) {
    await settle(async () => {
      const message = error instanceof LearningRefusal ? error.code : failureMessage(error);
      const permanent =
        error instanceof LearningRefusal && ['model_unconfigured', 'review_truncated'].includes(error.code);
      if (!permanent && job.attempts < deps.config.maxAttempts) {
        await finish({ status: 'queued', error: message, nextAttemptAt: deps.now() + backoff(job.attempts) }, true);
      } else {
        await finish({ status: 'failed', finishedAt: deps.now(), error: message, rejected, notified: true });
      }
    });
  }
  return true;
}

/** 后台循环调用：按到期时间顺序逐个处理，一次最多 limit 个。 */
export async function runDueReviews(deps: ReviewDeps, limit = 5): Promise<number> {
  const now = deps.now();
  if (!deps.config.autoReview) return 0;
  const due = (await deps.store.list<QueuePointer>(QUEUE_SCOPE, 'learning_queue'))
    .map((r) => r.record)
    .filter((p) => p.nextAttemptAt <= now)
    .sort((a, b) => a.nextAttemptAt - b.nextAttemptAt);
  let processed = 0;
  for (const pointer of due) {
    if (processed >= limit) break;
    if (await processPointer(deps, pointer)) processed += 1;
  }
  return processed;
}

export function startReviewWorker(deps: ReviewDeps): () => void {
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  const tick = async () => {
    try {
      await runDueReviews(deps);
    } catch (error) {
      console.warn('[learning] review worker:', (error as Error).message);
    }
    if (!stopped) timer = setTimeout(tick, deps.config.workerIntervalMs).unref();
  };
  timer = setTimeout(tick, deps.config.workerIntervalMs).unref();
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
  };
}

/** 复盘写成功、还没告诉用户的条目。 */
export async function pendingNotices(
  ctx: Pick<LearnCtx, 'store' | 'scope'>,
  sessionId: string,
  reviewToken?: string,
): Promise<{ jobId: string; mode?: ReviewJob['mode']; lines: string[]; finishedAt: number }[]> {
  const settings = await readSettings(ctx);
  const rows = await ctx.store.list<ReviewJob>(ctx.scope, 'learning_review');
  return rows
    .map((r) => r.record)
    .filter(
      (j) =>
        j.reviewToken === reviewToken &&
        (j.settingsEpoch ?? 0) === (settings.epoch ?? 0) &&
        j.sessionId === sessionId &&
        j.status === 'done' &&
        !j.notified &&
        (j.lines?.length ?? 0) > 0,
    )
    .sort((a, b) => (a.finishedAt ?? 0) - (b.finishedAt ?? 0))
    .map((j) => ({ jobId: j.id, mode: j.mode, lines: j.lines!, finishedAt: j.finishedAt ?? 0 }));
}

export async function ackNotices(ctx: Pick<LearnCtx, 'store' | 'scope'>, jobIds: string[]): Promise<number> {
  let count = 0;
  for (const id of jobIds.slice(0, 50)) {
    if (!/^rv_[a-z0-9]+$/.test(id)) continue;
    const r = await mutate<ReviewJob>(ctx.store, ctx.scope, 'learning_review', id, (j) =>
      j && !j.notified ? { ...j, notified: true } : NO_CHANGE,
    );
    if (r.changed) count += 1;
  }
  return count;
}

/** 给企业空间看的复盘记录（不含对话摘要原文）。 */
export async function listReviews(ctx: Pick<LearnCtx, 'store' | 'scope'>, limit = 50) {
  const rows = await ctx.store.list<ReviewJob>(ctx.scope, 'learning_review');
  return rows
    .map((r) => r.record)
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, limit)
    .map(({ digest: _digest, reviewToken: _token, principal: _principal, ...rest }) => rest);
}
