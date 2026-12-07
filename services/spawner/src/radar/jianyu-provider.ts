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

import { ProviderError, type ProviderPage, type ProviderQuery, type TenderProvider } from "./provider.ts";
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
  if (/授权|_auth_token|调用未执行/.test(text)) throw new ProviderError("auth", "剑鱼接口要求额外的调用授权，请联系平台管理员");
  const totalPages = Number(/共找到\s*(\d+)\s*页/.exec(text)?.[1] ?? 0);
  const items: NormalizedNotice[] = [];
  for (const match of text.matchAll(/^【(\d+)】(.+?)\n((?:^    .+\n?)+)/gm)) {
    const title = match[2]!.trim();
    const fields = new Map<string, string>();
    for (const line of match[3]!.split("\n")) {
      const kv = /^    (ID|发布时间|地区|类型|采购单位|摘要)[:：]\s*(.*)$/.exec(line);
      if (kv) fields.set(kv[1]!, kv[2]!.trim());
    }
    const id = fields.get("ID");
    if (!id || !title) continue;
    const regionParts = (fields.get("地区") ?? "").split(/\s+/).filter(Boolean);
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
