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

/** 公告类型 → 剑鱼 info_type；多选或无对应时不传，由平台过滤。 */
const INFO_TYPE: Record<string, string> = {
  采购意向: "采购意向",
  招标公告: "招标",
  竞争性磋商: "竞谈",
  竞争性谈判: "竞谈",
  询价公告: "询价",
  单一来源: "单一",
  更正公告: "变更",
  中标成交: "结果",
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
  if (query.noticeTypes.length === 1 && INFO_TYPE[query.noticeTypes[0]!]) args.info_type = INFO_TYPE[query.noticeTypes[0]!];
  const page = query.cursor ? Number(query.cursor) : 1;
  if (page > 1) args.page = page;
  return args;
}

function shanghaiDay(at: Date): string {
  return new Date(at.getTime() + 8 * 3600_000).toISOString().slice(0, 10);
}

export class JianyuProvider implements TenderProvider {
  /** 联调确认返回格式后改为 true。 */
  static ready = false;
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
    return parseSearchResult(result.text, result.structured, query.cursor ? Number(query.cursor) : 1);
  }
}

/** 占位：联调后按真实返回实现。 */
export function parseSearchResult(_text: string, _structured: unknown, _page: number): ProviderPage {
  throw new ProviderError("format", "剑鱼返回格式尚未适配");
}
