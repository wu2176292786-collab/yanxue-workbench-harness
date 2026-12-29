/**
 * 天津代理机构库（tier1.5）：磋商类公告的代理机构联系方式情报。
 *
 * 2026-12-17 调查结论：
 * - 天津民营代理基本没有可用的官网发布页（域名全灭或已死），磋商公告原文
 *   的免费公开通道在产业链上被人为消灭（转载站全部会员墙）；
 * - 但 chinabidding.com 的「机电产品国际招标代理机构登记表」强制公开了
 *   每家代理的法人/电话/地址/资质——这是稳定的情报源；
 * - 用户的真实需求是「学校要招研学服务」：联系学校用 tier1 知识卡片；
 *   决定投标后才需要联系代理要招标文件——本库解决后者。
 *
 * 数据文件 agencies-tianjin.json：一次性收割快照 + 运行时可选在线刷新。
 */

import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

export interface AgencyRecord {
  name: string;
  /** chinabidding 登记表详情页 */
  url: string;
  phone: string | null;
  address: string | null;
  website: string | null;
  legal: string | null;
  /** 是否具备政府采购代理资格 */
  govQual: boolean;
}

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DATA_FILE = path.join(HERE, "agencies-tianjin.json");

let cache: AgencyRecord[] | null = null;

/** 加载天津代理机构注册表（快照）。文件缺失时返回空表，管线自动降级。 */
export function loadAgencies(): AgencyRecord[] {
  if (cache) return cache;
  if (!existsSync(DATA_FILE)) {
    cache = [];
    return cache;
  }
  const raw = JSON.parse(readFileSync(DATA_FILE, "utf8")) as Record<string, unknown>[];
  cache = raw
    .filter((r) => typeof r.name === "string" && r.name)
    .map((r) => ({
      name: String(r.name),
      url: String(r.url ?? ""),
      phone: cleanPhone(r.phone),
      address: typeof r.address === "string" ? r.address : null,
      website: typeof r.website === "string" && r.website && !/姓名|法定/.test(r.website) ? r.website : null,
      legal: typeof r.legal === "string" ? r.legal : null,
      govQual: r.govQual === true,
    }));
  return cache;
}

/** 清洗 chinabidding 的电话字段（博汇那条抓到 "022-022-24340980" 双区号粘连）。 */
function cleanPhone(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw) return null;
  const s = raw.trim().replace(/\s+/g, "");
  // 双区号粘连 022-022-XXXXXXXX → 022-XXXXXXXX
  const dup = s.match(/^(\d{3,4})[-—]?\1[-—]?(\d{7,8})$/);
  if (dup?.[1] && dup[2]) return `${dup[1]}-${dup[2]}`;
  const normal = s.match(/^(0\d{2,3}[-—]?\d{7,8}|1[3-9]\d{9})$/);
  if (normal?.[1]) return normal[1];
  // 括号区号 (022)27314271
  const paren = s.match(/^\((0\d{2,3})\)(\d{7,8})$/);
  if (paren?.[1] && paren[2]) return `(${paren[1]})${paren[2]}`;
  return s.length >= 8 ? s : null;
}

/**
 * 在公告文本/标题里识别代理机构。
 * 公告里代理机构的出现形式：「代理机构：天津XX有限公司」「招标代理：XX公司」
 * 或单位名直接出现在 detail/summary 文本中。
 */
export function matchAgency(text: string): AgencyRecord | null {
  const agencies = loadAgencies();
  if (!text || agencies.length === 0) return null;
  for (const a of agencies) {
    if (text.includes(a.name)) return a;
    // 去掉「天津/天津市」前缀的短名匹配（公告里常写简称）
    const short = a.name.replace(/^天津市?/, "").replace(/(有限公司|有限责任公司)$/, "");
    if (short.length >= 4 && text.includes(short)) return a;
  }
  return null;
}

/** 按名称模糊查找（ enrich 时公告 detail 里提到代理名）。 */
export function findAgencyByName(name: string): AgencyRecord | null {
  return matchAgency(name);
}
