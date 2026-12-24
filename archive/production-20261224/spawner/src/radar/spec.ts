/**
 * 商机雷达：规则契约、校验、匹配与调度时间计算（纯函数，不连库、不发请求）。
 *
 * 口径来自 Study-Radar.md §03：
 * - 关键词任一匹配（OR）+ 必含词（AND）+ 排除词（默认只看标题，避免服务类招标
 *   因正文里的设备条款被误排除）；
 * - 金额未公布、截止日期缺失分别由 includeUnknownBudget / includeUnknownDeadline 决定，
 *   不当作 0 或已过期；
 * - 时区固定 Asia/Shanghai（北京时间，无夏令时）。
 */

import { AppError } from "../errors.ts";

export const SHANGHAI_OFFSET_MS = 8 * 3600_000;
const DAY_MS = 86_400_000;

/** 第一版支持的公告类型；实际可用类型以数据源为准，Provider 负责映射到这些名字。 */
export const NOTICE_TYPES = ["采购意向", "招标公告", "竞争性磋商", "竞争性谈判", "询价公告", "单一来源", "更正公告", "中标成交", "终止公告"] as const;

/** 新建规则与行业模板的默认类型：对投标决策有用的类型（采购意向=早期预警、更正=期限变更）。
 *  中标成交/终止公告默认不收——成交结果对投标无用，需要竞情分析时用户在编辑器里自行勾选。 */
export const BIDDABLE_NOTICE_TYPES: readonly string[] = ["采购意向", "招标公告", "竞争性磋商", "竞争性谈判", "询价公告", "单一来源", "更正公告"];

export interface FilterSpec {
  regions: string[];
  includeAny: string[];
  includeAll: string[];
  exclude: string[];
  /** 排除词作用范围：title = 只看标题；all = 标题 + 摘要 + 采购单位。 */
  excludeScope: "title" | "all";
  budgetMinCny: number | null;
  budgetMaxCny: number | null;
  includeUnknownBudget: boolean;
  noticeTypes: string[];
  minRemainingDays: number | null;
  includeUnknownDeadline: boolean;
}

export type ScheduleSpec =
  | { mode: "interval"; everyHours: number; timezone: "Asia/Shanghai" }
  | { mode: "daily"; time: string; timezone: "Asia/Shanghai" }
  | { mode: "weekly"; weekdays: number[]; time: string; timezone: "Asia/Shanghai" };

export interface NotificationSpec {
  mode: "instant" | "digest";
  channels: ["in_app"];
}

export interface RuleInput {
  name: string;
  filter: FilterSpec;
  schedule: ScheduleSpec;
  notification: NotificationSpec;
  enabled: boolean;
}

/** Provider 标准化后的公告（Adapter 只返回这个形状）。 */
export interface NormalizedNotice {
  sourceNoticeId: string;
  projectNo: string | null;
  title: string;
  buyer: string | null;
  regionCode: string | null;
  regionName: string | null;
  noticeType: string | null;
  budgetCny: number | null;
  publishedAt: Date | null;
  /** 有精确时刻时填；只有日期时为 null，日期放 deadlineDate。 */
  deadlineAt: Date | null;
  /** YYYY-MM-DD（北京时间）；有精确时刻时由 deadlineAt 推出。 */
  deadlineDate: string | null;
  sourceUrl: string | null;
  summary: string | null;
}

export interface MatchReason {
  keywords: string[];
  region: string | null;
  budget: "in_range" | "unknown" | "not_limited";
  deadline: "ok" | "unknown" | "not_limited";
}

export interface RuleLimits {
  /** 最快执行间隔（小时）；权益决定。 */
  minIntervalHours: number;
}

function invalid(message: string): never {
  throw new AppError("invalid_request", { message });
}

function words(value: unknown, label: string, max = 30): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) invalid(`${label}格式不正确。`);
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") invalid(`${label}只能填文字。`);
    const word = item.trim().replace(/\s+/g, " ");
    if (!word) continue;
    if (word.length > 40) invalid(`${label}「${word.slice(0, 12)}…」太长，单个词不超过 40 字。`);
    if (!out.includes(word)) out.push(word);
  }
  if (out.length > max) invalid(`${label}最多 ${max} 个。`);
  return out;
}

function money(value: unknown, label: string): number | null {
  if (value === undefined || value === null || value === "") return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n > 1e12) invalid(`${label}需要是 0 以上的金额（元）。`);
  return Math.round(n * 100) / 100;
}

function clock(value: unknown): string {
  if (typeof value !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) invalid("执行时间需要是 HH:MM（北京时间）。");
  return value;
}

/** 把客户端提交的规则规范化；任何不合法的字段都以中文提示拒绝，不静默修正。 */
export function parseRuleInput(raw: unknown, limits: RuleLimits): RuleInput {
  if (!raw || typeof raw !== "object") invalid("监测规则不完整。");
  const body = raw as Record<string, any>;
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name) invalid("请给监测起个名字，例如「天津中小学研学项目」。");
  if (name.length > 40) invalid("监测名称不超过 40 字。");

  const f = (body.filter ?? {}) as Record<string, unknown>;
  const filter: FilterSpec = {
    regions: words(f.regions, "地区", 40),
    includeAny: words(f.includeAny, "关键词"),
    includeAll: words(f.includeAll, "必含词", 10),
    exclude: words(f.exclude, "排除词"),
    excludeScope: f.excludeScope === "all" ? "all" : "title",
    budgetMinCny: money(f.budgetMinCny, "最低预算"),
    budgetMaxCny: money(f.budgetMaxCny, "最高预算"),
    includeUnknownBudget: f.includeUnknownBudget !== false,
    noticeTypes: words(f.noticeTypes, "公告类型", NOTICE_TYPES.length),
    minRemainingDays: null,
    includeUnknownDeadline: f.includeUnknownDeadline !== false,
  };
  if (filter.includeAny.length === 0 && filter.includeAll.length === 0) invalid("至少填写一个关键词，否则监测范围过大。");
  if (filter.budgetMinCny !== null && filter.budgetMaxCny !== null && filter.budgetMinCny > filter.budgetMaxCny) {
    invalid("最低预算不能高于最高预算。");
  }
  for (const type of filter.noticeTypes) {
    if (!(NOTICE_TYPES as readonly string[]).includes(type)) invalid(`不支持的公告类型「${type}」。`);
  }
  if (f.minRemainingDays !== undefined && f.minRemainingDays !== null && f.minRemainingDays !== "") {
    const days = Number(f.minRemainingDays);
    if (!Number.isInteger(days) || days < 0 || days > 365) invalid("最少剩余天数需要是 0–365 的整数。");
    filter.minRemainingDays = days;
  }
  const overlap = filter.exclude.find((word) => filter.includeAny.includes(word) || filter.includeAll.includes(word));
  if (overlap) invalid(`「${overlap}」同时出现在关键词和排除词里。`);

  const s = (body.schedule ?? {}) as Record<string, unknown>;
  let schedule: ScheduleSpec;
  if (s.mode === "interval") {
    const everyHours = Number(s.everyHours);
    if (!Number.isInteger(everyHours) || everyHours < 1 || everyHours > 168) invalid("执行间隔需要是 1–168 小时的整数。");
    if (everyHours < limits.minIntervalHours) invalid(`当前权益最快每 ${limits.minIntervalHours} 小时执行一次。`);
    schedule = { mode: "interval", everyHours, timezone: "Asia/Shanghai" };
  } else if (s.mode === "weekly") {
    const weekdays = Array.isArray(s.weekdays) ? [...new Set(s.weekdays.map(Number))].sort() : [];
    if (weekdays.length === 0 || weekdays.some((d) => !Number.isInteger(d) || d < 1 || d > 7)) invalid("请选择每周执行的星期（周一到周日）。");
    schedule = { mode: "weekly", weekdays, time: clock(s.time), timezone: "Asia/Shanghai" };
  } else {
    if (limits.minIntervalHours > 24) invalid(`当前权益最快每 ${limits.minIntervalHours} 小时执行一次。`);
    schedule = { mode: "daily", time: clock(s.time ?? "09:00"), timezone: "Asia/Shanghai" };
  }

  const n = (body.notification ?? {}) as Record<string, unknown>;
  const notification: NotificationSpec = { mode: n.mode === "digest" ? "digest" : "instant", channels: ["in_app"] };
  return { name, filter, schedule, notification, enabled: body.enabled !== false };
}

// ── 匹配 ──────────────────────────────────────────────────────────

const normalizeText = (value: string | null | undefined) => (value ?? "").toLowerCase().replace(/\s+/g, "");

/** 北京时间自然日 YYYY-MM-DD。 */
export function shanghaiDate(at: Date): string {
  return new Date(at.getTime() + SHANGHAI_OFFSET_MS).toISOString().slice(0, 10);
}

/** 北京时间今天 00:00 对应的 UTC 时刻。 */
export function shanghaiDayStart(now: Date): Date {
  return new Date(Date.parse(`${shanghaiDate(now)}T00:00:00Z`) - SHANGHAI_OFFSET_MS);
}

/** 截止日与今天相差的自然日数（北京时间）；无截止信息返回 null。 */
export function remainingDays(notice: Pick<NormalizedNotice, "deadlineAt" | "deadlineDate">, now: Date): number | null {
  const date = notice.deadlineDate ?? (notice.deadlineAt ? shanghaiDate(notice.deadlineAt) : null);
  if (!date) return null;
  return Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${shanghaiDate(now)}T00:00:00Z`)) / DAY_MS);
}

/** 公告是否命中规则；命中时返回可展示的匹配理由，否则 null。 */
export function matchNotice(filter: FilterSpec, notice: NormalizedNotice, now: Date): MatchReason | null {
  const title = normalizeText(notice.title);
  const body = normalizeText([notice.title, notice.summary, notice.buyer].join(" "));
  const hits = filter.includeAny.filter((word) => body.includes(normalizeText(word)));
  if (filter.includeAny.length > 0 && hits.length === 0) return null;
  if (!filter.includeAll.every((word) => body.includes(normalizeText(word)))) return null;
  const excludeHay = filter.excludeScope === "all" ? body : title;
  if (filter.exclude.some((word) => excludeHay.includes(normalizeText(word)))) return null;

  let region: string | null = null;
  if (filter.regions.length > 0) {
    const place = normalizeText(`${notice.regionName ?? ""}${notice.regionCode ?? ""}`);
    region = filter.regions.find((r) => place.includes(normalizeText(r).replace(/(省|市|自治区|特别行政区)$/, ""))) ?? null;
    if (!region) return null;
  }

  if (filter.noticeTypes.length > 0 && !(notice.noticeType && filter.noticeTypes.includes(notice.noticeType))) return null;

  let budget: MatchReason["budget"] = "not_limited";
  if (filter.budgetMinCny !== null || filter.budgetMaxCny !== null) {
    if (notice.budgetCny === null) {
      if (!filter.includeUnknownBudget) return null;
      budget = "unknown";
    } else {
      if (filter.budgetMinCny !== null && notice.budgetCny < filter.budgetMinCny) return null;
      if (filter.budgetMaxCny !== null && notice.budgetCny > filter.budgetMaxCny) return null;
      budget = "in_range";
    }
  }

  let deadline: MatchReason["deadline"] = "not_limited";
  if (filter.minRemainingDays !== null) {
    const left = remainingDays(notice, now);
    if (left === null) {
      if (!filter.includeUnknownDeadline) return null;
      deadline = "unknown";
    } else {
      if (left < filter.minRemainingDays) return null;
      deadline = "ok";
    }
  }
  return { keywords: hits.length ? hits : filter.includeAll, region, budget, deadline };
}

// ── 调度 ──────────────────────────────────────────────────────────

/** 计算严格晚于 after 的下一次执行时刻。 */
export function nextRunAt(schedule: ScheduleSpec, after: Date): Date {
  if (schedule.mode === "interval") return new Date(after.getTime() + schedule.everyHours * 3600_000);
  const [hh, mm] = schedule.time.split(":").map(Number) as [number, number];
  const local = new Date(after.getTime() + SHANGHAI_OFFSET_MS);
  for (let offset = 0; offset <= 8; offset += 1) {
    const candidateLocal = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() + offset, hh, mm);
    const candidate = new Date(candidateLocal - SHANGHAI_OFFSET_MS);
    if (candidate.getTime() <= after.getTime()) continue;
    if (schedule.mode === "weekly") {
      const weekday = new Date(candidateLocal).getUTCDay() || 7;
      if (!schedule.weekdays.includes(weekday)) continue;
    }
    return candidate;
  }
  return new Date(after.getTime() + 7 * DAY_MS);
}

/**
 * 查询指纹：相同地区 + 关键词 + 公告类型的规则共享抓取游标（授权允许时可合并请求）。
 * 金额/截止/排除词在内部匹配，不进指纹。
 */
export function queryFingerprint(providerId: string, filter: FilterSpec): string {
  const sorted = (list: string[]) => [...list].map((w) => w.toLowerCase()).sort().join("|");
  return [providerId, sorted(filter.regions), sorted(filter.includeAny), sorted(filter.includeAll), sorted(filter.noticeTypes)].join("#");
}
