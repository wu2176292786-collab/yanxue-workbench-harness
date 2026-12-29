/**
 * 招投标数据源适配层（Study-Radar.md §06）。
 *
 * Adapter 只返回 NormalizedNotice；密钥只在本进程内存里，不下发浏览器或实例。
 * 第三方聚合 API 文档尚未提供：生产默认 `none`（界面显示「数据源未配置」），
 * 不伪造任何公告。`fixture` 只供隔离测试 / 本机开发，生产环境禁止启用，
 * 且公告来源统一标记为 fixture，界面会显示「演示数据」。
 */

import type { NormalizedNotice } from "./spec.ts";

export type ProviderErrorKind = "auth" | "rate_limited" | "timeout" | "network" | "format" | "insufficient_balance" | "not_configured";

export class ProviderError extends Error {
  readonly kind: ProviderErrorKind;
  /** 供应商要求的等待时间（Retry-After，毫秒）；没有时为 null。 */
  readonly retryAfterMs: number | null;
  constructor(kind: ProviderErrorKind, message: string, retryAfterMs: number | null = null) {
    super(message);
    this.name = "ProviderError";
    this.kind = kind;
    this.retryAfterMs = retryAfterMs;
  }
}

/** 可重试的错误类型；鉴权失败、余额不足、格式变化需要人工处理，不自动重试。 */
export const RETRYABLE: ReadonlySet<ProviderErrorKind> = new Set(["rate_limited", "timeout", "network"]);

export interface ProviderQuery {
  regions: string[];
  keywords: string[];
  requiredKeywords: string[];
  noticeTypes: string[];
  /** 增量窗口起点（已含重叠时间窗）。 */
  updatedSince: Date;
  cursor: string | null;
}

export interface ProviderPage {
  items: NormalizedNotice[];
  nextCursor: string | null;
}

/** 公告详情（付费接口）；列表没有的字段在这里补齐。未知一律 null，不猜。 */
export interface NoticeDetail {
  projectNo?: string | null;
  signupDeadlineDate?: string | null;
  bidDeadlineDate?: string | null;
  parseWarnings?: string[];
  projectName: string | null;
  projectScope: string | null;
  sourceUrl: string | null;
  budgetCny: number | null;
  winAmountCny: number | null;
  signupDeadlineAt: string | null;
  bidDeadlineAt: string | null;
  openAt: string | null;
  openDate?: string | null;
  contractDate?: string | null;
  contractAt: string | null;
  buyerType: string | null;
  buyerAddress: string | null;
  /** 公告全文（HTML 已转纯文本）。 */
  contentText: string;
  /** 公告全文的排版版本：只保留段落、换行、加粗、列表、表格等白名单标签，没有任何属性和脚本。旧缓存没有这个字段。 */
  contentHtml?: string;
}

export interface TenderProvider {
  readonly id: string;
  /** 界面展示的数据源名称。 */
  readonly label: string;
  readonly configured: boolean;
  /** 是否为演示/测试数据（界面必须明示，不能冒充真实公告）。 */
  readonly demo: boolean;
  search(query: ProviderQuery, signal?: AbortSignal): Promise<ProviderPage>;
  /** 付费详情；没有详情能力的数据源不实现此方法。 */
  detail?(sourceNoticeId: string, signal?: AbortSignal): Promise<NoticeDetail>;
}

export class UnconfiguredProvider implements TenderProvider {
  readonly id = "none";
  readonly label = "未配置";
  readonly configured = false;
  readonly demo = false;
  async search(): Promise<ProviderPage> {
    throw new ProviderError("not_configured", "招投标数据源尚未配置");
  }
}

/**
 * 测试/开发用的内存数据源。公告由调用方注入，可模拟分页、失败与公告更正。
 */
export class FixtureProvider implements TenderProvider {
  readonly id = "fixture";
  readonly label = "演示数据源";
  readonly configured = true;
  readonly demo = true;
  notices: NormalizedNotice[];
  pageSize: number;
  calls = 0;
  /** 依次弹出的故障，用于故障注入测试。 */
  failures: ProviderError[] = [];

  constructor(notices: NormalizedNotice[] = [], pageSize = 20) {
    this.notices = notices;
    this.pageSize = pageSize;
  }

  async detail(sourceNoticeId: string): Promise<NoticeDetail> {
    const notice = this.notices.find((n) => n.sourceNoticeId === sourceNoticeId) ?? this.notices[0];
    return {
      projectName: notice?.title ?? null,
      projectScope: "演示项目范围（演示数据）",
      sourceUrl: null,
      budgetCny: notice?.budgetCny ?? null,
      winAmountCny: null,
      signupDeadlineAt: null,
      bidDeadlineAt: null,
      openAt: null,
      contractAt: null,
      buyerType: "演示单位类型",
      buyerAddress: null,
      contentText: `【演示】${notice?.title ?? sourceNoticeId} 的公告全文（演示数据，非真实公告）。`,
    };
  }

  async search(query: ProviderQuery): Promise<ProviderPage> {
    this.calls += 1;
    const failure = this.failures.shift();
    if (failure) throw failure;
    const keywords = [...query.keywords, ...query.requiredKeywords];
    const hits = this.notices.filter((notice) => {
      const hay = `${notice.title}${notice.summary ?? ""}`;
      return keywords.length === 0 || keywords.some((word) => hay.includes(word));
    });
    const start = query.cursor ? Number(query.cursor) : 0;
    const items = hits.slice(start, start + this.pageSize);
    const next = start + this.pageSize < hits.length ? String(start + this.pageSize) : null;
    return { items, nextCursor: next };
  }
}

/** 本机开发用的演示公告：标题明确写「演示」，不含真实单位名称。 */
export function demoNotices(now = new Date()): NormalizedNotice[] {
  const day = (offset: number) => new Date(now.getTime() + offset * 86_400_000);
  const date = (offset: number) => new Date(now.getTime() + 8 * 3600_000 + offset * 86_400_000).toISOString().slice(0, 10);
  return [
    { sourceNoticeId: "demo-001", projectNo: "DEMO-2026-001", title: "【演示】某区中小学研学实践活动服务采购项目", buyer: "演示区教育局", regionCode: "120116", regionName: "天津市滨海新区", noticeType: "招标公告", budgetCny: 800000, publishedAt: day(-1), deadlineAt: null, deadlineDate: date(11), sourceUrl: null, summary: "研学旅行、综合实践活动组织与课程服务（演示数据）" },
    { sourceNoticeId: "demo-002", projectNo: null, title: "【演示】某市中学综合实践与研学课程服务采购意向", buyer: "演示第一中学", regionCode: "110000", regionName: "北京市", noticeType: "采购意向", budgetCny: 350000, publishedAt: day(-2), deadlineAt: null, deadlineDate: null, sourceUrl: null, summary: "研学课程设计与活动组织（演示数据）" },
    { sourceNoticeId: "demo-003", projectNo: "DEMO-2026-003", title: "【演示】青少年劳动教育实践基地运营服务项目", buyer: "演示市教育局", regionCode: "130100", regionName: "河北省石家庄市", noticeType: "竞争性磋商", budgetCny: null, publishedAt: day(-3), deadlineAt: null, deadlineDate: date(2), sourceUrl: null, summary: "劳动教育、研学实践基地运营（演示数据，预算未公布）" },
    { sourceNoticeId: "demo-004", projectNo: "DEMO-2026-004", title: "【演示】研学基地道路施工工程", buyer: "演示文旅局", regionCode: "120000", regionName: "天津市", noticeType: "招标公告", budgetCny: 2600000, publishedAt: day(-1), deadlineAt: null, deadlineDate: date(20), sourceUrl: null, summary: "道路施工（演示数据，应被排除词过滤）" },
  ];
}

export interface ProviderSettings {
  kind: "none" | "fixture";
}

export function createProvider(settings: ProviderSettings): TenderProvider {
  if (settings.kind === "fixture") return new FixtureProvider(demoNotices());
  return new UnconfiguredProvider();
}
