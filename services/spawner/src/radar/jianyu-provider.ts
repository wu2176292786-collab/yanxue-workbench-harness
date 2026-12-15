/**
 * 剑鱼标讯检索适配器：把监测规则翻译成一次 search_bidding 调用（计费），
 * 把返回的标讯列表标准化为 NormalizedNotice。
 *
 * 调用策略（2026-12-07 用户确认）：一条规则的多个关键词合并成一次模糊检索，
 * 平台再按规则精确匹配——最省剑鱼币，代价是可能漏掉少数结果。
 * 地区：剑鱼只支持省级；规则只涉及一个省时传 area，多省时不传、由平台匹配地区。
 *
 * ⚠️ 返回列表的字段结构需用真实密钥联调确认（tools/list 不含输出 schema），
 *    确认前 ready=false，管理台不允许启用付费检索。
 */

import { ProviderError, type NoticeDetail, type ProviderPage, type ProviderQuery, type TenderProvider } from "./provider.ts";
import type { NormalizedNotice } from "./spec.ts";
import { callTool } from "./jianyu.ts";

const PROVINCES = [
  "北京", "天津", "河北", "山西", "内蒙古", "辽宁", "吉林", "黑龙江", "上海", "江苏", "浙江", "安徽", "福建", "江西", "山东",
  "河南", "湖北", "湖南", "广东", "广西", "海南", "重庆", "四川", "贵州", "云南", "西藏", "陕西", "甘肃", "青海", "宁夏", "新疆",
  "香港", "澳门", "台湾",
] as const;

/** 规则地区 → 剑鱼省级 area；识别不出或跨多省时返回 null（不传 area）。 */
export function provinceOf(regions: string[]): string | null {
  const found = new Set<string>();
  for (const region of regions) {
    const hit = PROVINCES.find((p) => region.startsWith(p));
    if (!hit) return null;
    found.add(hit);
  }
  return found.size === 1 ? [...found][0]! : null;
}

/**
 * 公告类型 → 剑鱼 info_type（取值见 tools/list：一级 预告/招标/结果/其它/采购意向/拟建项目/产权交易，
 * 招标下二级 变更/邀标/询价/竞谈/单一/竞价/招标/其它）。
 * 全部所选类型映射到同一个值时才传给剑鱼（仅收窄、不改变正确性——平台仍按原规则精确过滤）；
 * 「招标公告」对应的二级名「招标」与一级重名、语义不明，为稳妥不传。
 * 金额不按 min/max_amount 传给剑鱼：列表结果不含预算，服务端过滤会把「未公布预算」的公告错误排除。
 */
const INFO_TYPE: Record<string, string> = {
  采购意向: "采购意向",
  竞争性磋商: "竞谈",
  竞争性谈判: "竞谈",
  询价公告: "询价",
  单一来源: "单一",
  更正公告: "变更",
  终止公告: "废标",
};

export function buildSearchArgs(query: ProviderQuery, now = new Date()): Record<string, unknown> {
  const words = [...query.requiredKeywords, ...query.keywords];
  const args: Record<string, unknown> = {
    keyword: words.join(" "),
    search_mode: 1,
    start_date: shanghaiDay(query.updatedSince),
    end_date: shanghaiDay(now),
  };
  const area = provinceOf(query.regions);
  if (area) args.area = area;
  const mapped = new Set(query.noticeTypes.map((t) => INFO_TYPE[t]).filter((v): v is string => Boolean(v)));
  if (query.noticeTypes.length > 0 && mapped.size === 1 && query.noticeTypes.every((t) => INFO_TYPE[t])) {
    args.info_type = [...mapped][0];
  }
  const page = query.cursor ? Number(query.cursor) : 1;
  if (page > 1) args.page = page;
  return args;
}

function shanghaiDay(at: Date): string {
  return new Date(at.getTime() + 8 * 3600_000).toISOString().slice(0, 10);
}

export class JianyuProvider implements TenderProvider {
  /** 2026-12-07 已按真实返回联调（文本格式，无 structuredContent）。 */
  static ready = true;
  readonly id = "jianyu";
  readonly label = "剑鱼标讯";
  readonly configured = true;
  readonly demo = false;
  readonly #apiKey: string;

  constructor(apiKey: string) {
    this.#apiKey = apiKey;
  }

  async search(query: ProviderQuery, signal?: AbortSignal): Promise<ProviderPage> {
    if (!JianyuProvider.ready) throw new ProviderError("not_configured", "剑鱼检索适配器尚未完成联调");
    const result = await callTool(this.#apiKey, "search_bidding", buildSearchArgs(query), { signal });
    return parseSearchResult(result.text, query.cursor ? Number(query.cursor) : 1);
  }

  /** 付费详情（每次约 100 剑鱼币，是检索的 5 倍）——调用方必须先查缓存与平台日限。 */
  async detail(sourceNoticeId: string, signal?: AbortSignal): Promise<NoticeDetail> {
    const id = sourceNoticeId.replace(/^jy-/, "");
    const result = await callTool(this.#apiKey, "get_bidding_detail", { id }, { signal });
    return parseDetailResult(result.text);
  }
}

/** 金额形如「98000.00 元」/「- 元」/可能带「万」；解析不了一律 null，不猜。 */
function parseAmount(raw: string | undefined): number | null {
  if (!raw) return null;
  const m = /^(?:人民币|[￥¥])?\s*((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)\s*(万)?\s*元?$/.exec(raw);
  if (!m) return null;
  const amount = Number(m[1]!.replace(/,/g, "")) * (m[2] ? 10_000 : 1);
  const cents = Math.round(amount * 100);
  return Number.isSafeInteger(cents) ? cents / 100 : null;
}

/** 不把仅有日期的截止日误报成当天零点；拒绝会被 Date 自动进位的非法日期。 */
function parseNode(raw: string | undefined) {
  const m = raw && /^(\d{4}-\d{2}-\d{2})(?:[ T]([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?)?$/.exec(raw);
  if (!m) return null;
  const day = new Date(m[1]!);
  if (!Number.isFinite(day.getTime()) || day.toISOString().slice(0,10) !== m[1]) return null;
  if (!m[2]) return { date: m[1]!, at: null };
  return { date: null, at: new Date(`${m[1]}T${m[2]}:${m[3]}:${m[4] ?? "00"}+08:00`).toISOString() };
}

/** 公告正文的 HTML 转纯文本：<br/> 换行、去标签、解常见实体。 */
const NOTICE_TAGS = new Set(["p", "br", "b", "strong", "i", "em", "u", "table", "thead", "tbody", "tr", "td", "th", "ul", "ol", "li", "h1", "h2", "h3", "h4", "h5", "h6", "div", "blockquote", "hr"]);

/**
 * 把公告正文的 HTML 清洗成可以安全展示的排版：
 * 白名单之外的标签一律去掉（内容保留），script/style 连内容一起去掉，
 * 所有属性都丢弃（只给单元格保留数字的 colspan/rowspan），文字全部转义。
 * 输出里不可能出现事件处理器、链接、图片、样式或脚本。
 */
export function sanitizeNoticeHtml(html: string): string {
  const source = html.replace(/<(script|style|iframe|object|embed)\b[\s\S]*?<\/\1\s*>/gi, "").replace(/<!--[\s\S]*?-->/g, "");
  const text = (raw: string) => raw
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"')
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  let out = "";
  let last = 0;
  for (const match of source.matchAll(/<(\/?)([a-zA-Z][a-zA-Z0-9]*)\b([^>]*)>/g)) {
    out += text(source.slice(last, match.index));
    last = match.index + match[0].length;
    const tag = match[2]!.toLowerCase();
    if (!NOTICE_TAGS.has(tag)) continue;
    if (match[1]) { if (tag !== "br" && tag !== "hr") out += `</${tag}>`; continue; }
    let attrs = "";
    if (tag === "td" || tag === "th") {
      for (const span of ["colspan", "rowspan"]) {
        const value = new RegExp(`\\b${span}\\s*=\\s*["']?(\\d{1,2})`, "i").exec(match[3] ?? "")?.[1];
        if (value) attrs += ` ${span}="${value}"`;
      }
    }
    out += `<${tag}${attrs}>`;
  }
  return (out + text(source.slice(last))).trim();
}

export function htmlToText(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * 解析 get_bidding_detail 的文本返回（2026-12-07 实测：分区【基本信息】【金额信息】
 * 【关键时间节点】【采购单位】【公告内容】，字段「名: 值」对齐，正文以 # END # 收尾）。
 * 联系人/电话是「请前往剑鱼标讯官网查看」的脱敏占位，不解析、不展示。
 */
export function parseDetailResult(text: string): NoticeDetail {
  if (/调用未执行|_auth_token/.test(text)) throw new ProviderError("auth", "剑鱼接口要求额外的调用授权，请联系平台管理员");
  if (!text.includes("【基本信息】")) throw new ProviderError("format", "剑鱼详情返回格式无法识别");
  const header = text.split("【公告内容】",1)[0]!;
  const field = (name: string): string | undefined => {
    const m = new RegExp(`^\\s{2}${name}[:：][ \\t]*(.+)$`, "m").exec(header);
    const v = m?.[1]?.trim();
    return v && v !== "-" ? v : undefined;
  };
  const contentStart = text.indexOf("【公告内容】");
  let contentText = "";
  if (contentStart >= 0) {
    contentText = htmlToText(
      text.slice(contentStart + "【公告内容】".length)
        .replace(/# END #[\s\S]*$/, "")
        .replace(/={5,}[\s\S]*$/, ""),
    );
  }
  const parseWarnings: string[] = [];
  function read<T>(key: string, parse: (raw: string | undefined) => T | null) {
    const raw = field(key);
    const value = parse(raw);
    if (value === null && raw && !/^(?:-\s*元|未知|未公布|暂无)$/.test(raw)) parseWarnings.push(key);
    return value;
  }
  const signup = read("报名截止", parseNode);
  const bid = read("投标截止", parseNode);
  const open = read("开标日期", parseNode);
  const contract = read("合同签订", parseNode);
  return {
    projectNo: field("项目编号") ?? null,
    signupDeadlineDate: signup?.date ?? null,
    bidDeadlineDate: bid?.date ?? null,
    parseWarnings,
    projectName: field("项目名称") ?? null,
    projectScope: field("项目范围") ?? null,
    sourceUrl: field("剑鱼链接") ?? null,
    budgetCny: read("预算金额", parseAmount),
    winAmountCny: read("中标金额", parseAmount),
    signupDeadlineAt: signup?.at ?? null,
    bidDeadlineAt: bid?.at ?? null,
    openAt: open?.at ?? null,
    openDate: open?.date ?? null,
    contractAt: contract?.at ?? null,
    contractDate: contract?.date ?? null,
    buyerType: field("单位类型") ?? null,
    buyerAddress: field("单位地址") ?? null,
    contentText,
    contentHtml: contentStart >= 0 ? sanitizeNoticeHtml(text.slice(contentStart + "【公告内容】".length).replace(/# END #[\s\S]*$/, "").replace(/={5,}[\s\S]*$/, "")) : "",
  };
}

/** 剑鱼二级类型 → 平台公告类型；竞谈无法区分磋商/谈判，归入竞争性磋商（剑鱼不提供更细粒度）。 */
const TYPE_FROM_JIANYU: Record<string, string> = {
  采购意向: "采购意向",
  招标: "招标公告",
  竞谈: "竞争性磋商",
  询价: "询价公告",
  单一: "单一来源",
  变更: "更正公告",
  中标: "中标成交",
  成交: "中标成交",
  废标: "终止公告",
  流标: "终止公告",
};

/**
 * 解析 search_bidding 的纯文本返回（2026-12-07 实测：单文本块、每页 50 条、无 structuredContent）。
 * 列表不含预算/截止时间/原文链接——一律置空，界面显示「未公布 / 待核实」，不用详情接口补（每次 20 剑鱼币）。
 * 页眉「共找到 N 页，当前第 P 页」决定翻页；页脚消耗行与提示行不进公告。
 */
export function parseSearchResult(text: string, page: number): ProviderPage {
  if (/调用未执行|_auth_token/.test(text)) throw new ProviderError("auth", "剑鱼接口要求额外的调用授权，请联系平台管理员");
  const totalPages = Number(/共找到\s*(\d+)\s*页/.exec(text)?.[1] ?? 0);
  const items: NormalizedNotice[] = [];
  for (const match of text.matchAll(/^【(\d+)】(.+?)\n((?:^    .+\n?)+)/gm)) {
    const title = match[2]!.trim();
    const fields = new Map<string, string>();
    for (const line of match[3]!.split("\n")) {
      const kv = /^    (ID|发布时间|地区|类型|采购单位|摘要)[:：]\s*(.*)$/.exec(line);
      if (!kv) continue;
      fields.set(kv[1]!, kv[2]!.trim());
      // 摘要是列表的最后一个字段，正文续行可能也以「地区：」开头。
      if (kv[1] === "摘要") break;
    }
    const id = fields.get("ID");
    if (!id || !title) continue;
    const region = fields.get("地区") ?? "";
    const regionParts = (/^(?:-|未知|未公布|暂无)$/.test(region) ? "" : region).split(/\s+/).filter(Boolean)
      // 剑鱼地区是「省 市 区」空格三段；市名常含省名前缀（天津 + 天津市），
      // 直接拼接会出「天津天津市」。前段是后段前缀时弃前段。
      .filter((part, i, all) => { const next = all[i + 1]; return !(next && next.startsWith(part)); });
    const typeSub = (fields.get("类型") ?? "").split("/").map((v) => v.trim())[1] ?? "";
    const publishedRaw = fields.get("发布时间") ?? "";
    items.push({
      sourceNoticeId: `jy-${id}`,
      projectNo: null,
      title,
      buyer: fields.get("采购单位") || null,
      regionCode: null,
      regionName: regionParts.length > 0 ? regionParts.join("") : null,
      noticeType: TYPE_FROM_JIANYU[typeSub] ?? null,
      budgetCny: null,
      publishedAt: /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(publishedRaw) ? new Date(`${publishedRaw.replace(" ", "T")}+08:00`) : null,
      deadlineAt: null,
      deadlineDate: null,
      sourceUrl: null,
      summary: fields.get("摘要") || null,
    });
  }
  if (items.length === 0 && totalPages === 0 && !/共找到|没有找到|无结果|0\s*页/.test(text)) {
    throw new ProviderError("format", "剑鱼返回格式无法识别");
  }
  return { items, nextCursor: page < totalPages ? String(page + 1) : null };
}
