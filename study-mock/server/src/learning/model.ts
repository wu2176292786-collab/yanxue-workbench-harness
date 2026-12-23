/**
 * 研学 Agent 学习引擎的数据契约与配置（计划：docs/plans/2026-12-21-learning-engine-graft.md）。
 *
 * 正式记录存在企业库泛型表里（context/store.ts），按成员私有库与组织共享库隔离：
 *   learning_memory    两条：user（偏好）和 memory（经验/备忘）
 *   learning_method    一个方法（对应 Hermes 的一个技能目录 + .usage.json 里的一行）
 *   learning_ledger    一次变更，只追加，可按条回滚
 *   learning_review    一次后台复盘任务
 * 另有 learning_settings（租户总开关、每日计数、生命周期日期）和系统作用域里的复盘队列指针。
 */

export type MemoryTarget = 'user' | 'memory';
export const MEMORY_TARGETS: readonly MemoryTarget[] = ['user', 'memory'];

/** 谁写的：前台 Agent、后台复盘、用户本人、每日生命周期。对应 Hermes 的 skill_provenance。 */
export type Origin = 'foreground' | 'background_review' | 'user' | 'lifecycle';

export interface MemoryRecord {
  target: MemoryTarget;
  entries: string[];
  /** 与 entries 同序。旧记录在首次修改时补齐，文字相同的重新添加也有新身份。 */
  entryIds?: string[];
  /** 仅原地补 ID 时设置。任何后续写操作均移除此标记，旧台账不能撤销同文的新条目。 */
  migratedIds?: boolean;
}

export type MethodState = 'active' | 'stale' | 'archived';

export interface MethodFile {
  original?: boolean;
  /** references/… 或 templates/…（方法只有文字，没有可执行脚本）。 */
  path: string;
  content: string;
  /** 资料来源，例如上传的制度文档名和章节（G5）。 */
  source?: string;
}

export interface MethodUsage {
  useCount: number;
  viewCount: number;
  patchCount: number;
  lastUsedAt: number | null;
  lastViewedAt: number | null;
  lastPatchedAt: number | null;
  archivedAt: number | null;
}

export interface MethodRecord {
  name: string;
  /** 给人看的中文名。 */
  title: string;
  /** 一句话：什么时候用这个方法。进技能目录。 */
  description: string;
  body: string;
  files: MethodFile[];
  /** 方法从哪里学来的，例如「对话 2026-12-21」「《研学工作手册》第三章」。 */
  source?: string;
  state: MethodState;
  /** 置顶：不参与自动陈旧/归档，不能被删除。 */
  pinned: boolean;
  /** 锁定：Agent（前台和后台）都不能改内容。 */
  locked: boolean;
  createdBy: Origin;
  createdAt: number;
  updatedAt: number;
  /** 内容版本，每次改正文或文件加一。 */
  version: number;
  usage: MethodUsage;
}

export type LedgerActor = 'user' | 'agent' | 'review' | 'lifecycle';

export interface LedgerEntry {
  id: string;
  at: number;
  actor: LedgerActor;
  action: string;
  target: { kind: 'memory' | 'method'; id: string };
  /** 改前和改后的完整记录；新建时 before 为 null。 */
  before: unknown;
  after: unknown;
  summary: string;
  jobId?: string;
  rollbackOf?: string;
  rollbackReason?: 'correction' | 'cleanup';
}

export type ReviewStatus = 'queued' | 'running' | 'done' | 'failed' | 'superseded' | 'expired';

export interface ReviewUsage {
  model: string;
  calls: number;
  promptTokens: number;
  completionTokens: number;
  durationMs: number;
}

export interface ReviewJob {
  settingsEpoch?: number;
  principal?: string;
  reviewToken?: string;
  mode?: 'shadow' | 'auto';
  allowedTypes?: string[];
  note?: string;
  id: string;
  sessionId: string;
  status: ReviewStatus;
  reviewMemory: boolean;
  reviewSkills: boolean;
  /** 实例里生成的对话摘要（已抹掉手机号、身份证号）。 */
  digest: string;
  /** 这次对话里加载过的方法名。 */
  loadedMethods: string[];
  attempts: number;
  nextAttemptAt: number;
  createdAt: number;
  startedAt?: number;
  finishedAt?: number;
  /** 写给用户看的「我记住了」条目。 */
  lines?: string[];
  rejected?: string[];
  error?: string;
  usage?: ReviewUsage;
  notified: boolean;
}

export interface LearningSettings {
  /** 租户总开关：关掉后前台工具和后台复盘都不写，已学内容也不进提示词。 */
  enabled: boolean;
  epoch?: number;
  daily: { day: string; count: number };
  lifecycleDay?: string;
  contentRevision?: string;
}

export const LIMITS = {
  /** 照 Hermes user_char_limit / memory_char_limit。 */
  userChars: 1375,
  memoryChars: 2200,
  entryDelimiter: '\n§\n',
  nameMax: 64,
  titleMax: 40,
  descriptionMax: 200,
  bodyMax: 20_000,
  fileMax: 50_000,
  filesMax: 30,
  digestMax: 40_000,
  ledgerList: 200,
} as const;

/** Hermes 的技能名规则：小写字母、数字、点、下划线、连字符，字母或数字开头。 */
export const METHOD_NAME_RE = /^[a-z0-9][a-z0-9._-]*$/;
export const METHOD_FILE_DIRS = ['references', 'templates'] as const;
export const SESSION_ID_RE = /^[A-Za-z0-9_.:-]{1,128}$/;

const intEnv = (name: string, fallback: number, min = 0): number => {
  const raw = process.env[name]?.trim();
  const value = raw ? Number(raw) : fallback;
  return Number.isSafeInteger(value) && value >= min ? value : fallback;
};

export interface LearningConfig {
  /** 自动复盘开关：评测过线前默认关，关闭时只有前台工具能写（计划 §6）。 */
  autoReview: boolean;
  /** 每租户每天复盘次数上限（计划 §6.1，暂定 20）。 */
  dailyCap: number;
  staleAfterDays: number;
  archiveAfterDays: number;
  maxAttempts: number;
  workerIntervalMs: number;
}

export function learningConfig(): LearningConfig {
  return {
    autoReview: process.env.YX_LEARNING_AUTO_REVIEW === 'on',
    dailyCap: intEnv('YX_LEARNING_DAILY_CAP', 20),
    staleAfterDays: intEnv('YX_LEARNING_STALE_DAYS', 14, 1),
    archiveAfterDays: intEnv('YX_LEARNING_ARCHIVE_DAYS', 30, 1),
    maxAttempts: intEnv('YX_LEARNING_MAX_ATTEMPTS', 3, 1),
    workerIntervalMs: intEnv('YX_LEARNING_WORKER_MS', 5000, 200),
  };
}

export const emptyUsage = (): MethodUsage => ({ useCount: 0, viewCount: 0, patchCount: 0, lastUsedAt: null, lastViewedAt: null, lastPatchedAt: null, archivedAt: null });

export const charLimit = (target: MemoryTarget): number => (target === 'user' ? LIMITS.userChars : LIMITS.memoryChars);

export const beijingDay = (now: number): string => new Date(now + 8 * 3_600_000).toISOString().slice(0, 10);

export const preview = (text: string, limit: number): string => (text.length > limit ? `${text.slice(0, limit)}…` : text);

/** 规则校验失败：路由层回 422，复盘里记为「没有写入」。 */
export class LearningRefusal extends Error {
  readonly code: string;
  readonly extra: Record<string, unknown>;
  constructor(code: string, message: string, extra: Record<string, unknown> = {}) {
    super(message);
    this.code = code;
    this.extra = extra;
  }
}
