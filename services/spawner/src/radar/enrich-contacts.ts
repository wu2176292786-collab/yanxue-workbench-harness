/**
 * 商机联系方式瀑布抓取器（PR3）：在积分解锁之外，用免费公开通道补齐联系方式。
 *
 * 背景（2026-12-16 实测）：
 * - 剑鱼列表摘要 ≈103 字符硬截断，800+ 条样本零明文电话命中——Layer -1 基本失效；
 * - 剑鱼系站点（www/省分站）对联系方式做服务端脱敏（***），抓回来也没用；
 * - 但公告原文是公开信息：采购人是学校/医院/机关时，其官网、教育局页面、
 *   本地生活目录（地图/黄页类）都公开单位办公电话，Bing 结果摘要里就能拿到
 *   （实测柳州六中：SERP 摘要直接出现「(0772)3834622」，与付费 detail 正文一致）。
 *
 * 瀑布层级：
 *   tier1  搜索引擎查「公告标题」→ 打开结果（官方交易平台/转载站）→ 正文提取；
 *   tier2  搜索引擎查「采购单位名 + 联系电话」→ 直接在结果摘要里提取（零抓取）→
 *          再开 1-2 个高可信域名验证。
 * 只提取机构公开办公电话，不碰个人信息；所有结果标注来源与可信度，供人工核对。
 */

import { extractContactsText } from "./extract-contacts.ts";
import { searchTjCcgp, fetchTjCcgpDetail, matchHitByTitle } from "./tj-ccgp.ts";
import { matchAgency, loadAgencies } from "./agencies.ts";
import { searchAgencySites } from "./agency-sites.ts";

const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const TIMEOUT_MS = 12_000;

export interface ContactHit {
  phones: string[];
  emails: string[];
  /** 命中来源（URL 或渠道名），便于人工核对 */
  source: string;
  /** 命中通道：serp=搜索结果摘要页、page=抓取的网页正文 */
  channel: "serp" | "page";
}

export interface EnrichResult {
  hits: ContactHit[];
  /** 尝试过的通道及失败原因，便于排查 */
  attempts: { channel: string; ok: boolean; note: string }[];
  fetchedAt: string;
  /** 瀑布中收集到的全文文本（tier0/官网详情页），供预算/截止时间二次提取；可能为空 */
  texts?: string[];
}

/** 与 official-contacts.ts 思路一致：剔除客服/监督/投诉类号码出现的行。 */
const BAD_LINE = /技术支持|客服|热线|投诉|举报|监督|售后|平台服务|网站维护|系统运维|广告|虚假信息|剑鱼标讯|千里马|采招网|bidcenter|qianlima/;

/** 从任意文本里提取候选电话/邮箱（复用 extract-contacts 的规则 + 上下文清洗）。 */
export function extractPhoneCandidates(text: string): { phones: string[]; emails: string[] } {
  const out = extractContactsText(text);
  if (!out) return { phones: [], emails: [] };
  const phones: string[] = [];
  for (const rawLine of text.split(/\n/)) {
    if (BAD_LINE.test(rawLine)) continue;
    for (const p of out.phones) {
      if (rawLine.includes(p) && !phones.includes(p)) phones.push(p);
    }
  }
  return { phones: phones.slice(0, 6), emails: out.emails.slice(0, 4) };
}

/** HTML → 粗文本（保留换行语义，够正则用）。 */
export function htmlToText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/[ \t]+/g, " ");
}

/** 解析 Bing 结果页：返回 [{url,title,snippet}]，url 为 ck/a 跳转链接里的真实目标（若可解）。 */
export function parseBingResults(html: string): { url: string; title: string; snippet: string }[] {
  const text = htmlToText(html);
  const results: { url: string; title: string; snippet: string }[] = [];
  // bing 结果块：h2 > a[href]，摘要常在后续段落。粗解析按 li 边界切。
  const liBlocks = html.split(/<li class="b_algo"/).slice(1);
  for (const block of liBlocks.slice(0, 8)) {
    const m = /<h2[^>]*><a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/.exec(block);
    if (!m) continue;
    const url = decodeBingUrl(m[1]!);
    const title = htmlToText(m[2]!).trim();
    const p = /<p[^>]*>([\s\S]*?)<\/p>/.exec(block);
    const snippet = p ? htmlToText(p[1]!).trim().slice(0, 300) : "";
    results.push({ url, title, snippet });
  }
  // 兜底：有的地区版结构不同，抓全页文本作为整体 snippet
  if (results.length === 0 && text.length > 200) {
    results.push({ url: "", title: "", snippet: text.slice(0, 3000) });
  }
  return results;
}

/** Bing ck/a 跳转链接里 u= 参数是 a1+base64 的真实 URL。 */
export function decodeBingUrl(href: string): string {
  try {
    const u = new URL(href).searchParams.get("u");
    if (u && u.startsWith("a1")) {
      return Buffer.from(u.slice(2), "base64").toString("utf8");
    }
  } catch { /* 保持原样 */ }
  return href;
}

interface Fetcher {
  (url: string): Promise<{ status: number; body: string; finalUrl: string }>;
}

/**
 * 默认抓取实现。
 * 2026-12-17 实测：360/必应等对腾讯云数据中心 IP 先验风控（"访问异常页面"+滑块），
 * 浏览器指纹无用——只有出口 IP 属性是关键。配置 YX_RADAR_PROXY（住宅代理，
 * 形如 http://user:pass@host:port）后所有搜索/抓取走代理出口；未配置时直连降级
 * （tier0 政采网/tier1.5 代理库不受影响，它们不风控数据中心 IP）。
 * 代理验证：65.195.37.106 出口实测 360 完整结果页、知识卡片命中。
 */
let proxyDispatcher: import("undici").ProxyAgent | null | undefined;
async function getDispatcher(): Promise<import("undici").ProxyAgent | null> {
  if (proxyDispatcher !== undefined) return proxyDispatcher;
  const proxyUrl = process.env.YX_RADAR_PROXY ?? "";
  if (!proxyUrl) {
    proxyDispatcher = null;
    return null;
  }
  try {
    const { ProxyAgent } = await import("undici");
    const allowInsecure = process.env.YX_RADAR_INSECURE_TLS === "1";
    proxyDispatcher = new ProxyAgent({ uri: proxyUrl, requestTls: { rejectUnauthorized: !allowInsecure } });
  } catch {
    proxyDispatcher = null;
  }
  return proxyDispatcher;
}

async function defaultFetch(url: string): Promise<{ status: number; body: string; finalUrl: string }> {
  const dispatcher = await getDispatcher();
  const resp = await fetch(url, {
    headers: { "user-agent": UA, "accept-language": "zh-CN,zh;q=0.9" },
    redirect: "follow",
    signal: AbortSignal.timeout(TIMEOUT_MS),
    ...(dispatcher ? { dispatcher } : {}) as RequestInit,
  });
  const body = await resp.text();
  return { status: resp.status, body, finalUrl: resp.url };
}

const SEARCH_ENGINES = [
  // 360 对国内数据中心 IP 最稳定（2026-12-16 腾讯云实测：连续 3 次命中、无风控墙），
  // 且结果摘要直接包含机构电话（0772-3834622 实测命中）。百度偶发风控，必应
  // 对数据中心 IP 返回精简页（无富摘要）。搜狗有验证墙不可用。
  { name: "so360", url: (q: string) => `https://www.so.com/s?q=${encodeURIComponent(q)}` },
  { name: "baidu", url: (q: string) => `https://www.baidu.com/s?wd=${encodeURIComponent(q)}` },
  { name: "bing", url: (q: string) => `https://cn.bing.com/search?q=${encodeURIComponent(q)}&count=10` },
];

/** 引擎结果页结构不同：360/百度直接转文本整体扫（结构复杂但文本里有），bing 用 b_algo 分块。 */
function parseSerp(html: string, engineName: string): { url: string; title: string; snippet: string }[] {
  if (engineName === "bing") return parseBingResults(html);
  // 360/百度：结构化分块不稳定（类名常变），但电话本来就以明文躺在 HTML 文本里。
  // 返回单条「全页文本」让提取器扫——上下文按行过滤（剔除客服/转载站热线）。
  const text = htmlToText(html);
  if (text.length < 300) return [];
  return [{ url: "", title: "", snippet: text }];
}

/**
 * 360 搜索的机构知识卡片：结果页内嵌 JSON 里有结构化电话（"tels":["(022)27483391"]）。
 * 这是搜索引擎自己核实过的机构联系方式，可信度高于散装文本扫描，单独提取。
 */
export function extractKnowledgeCardTels(html: string): { phones: string[]; names: string[] } {
  const phones: string[] = [];
  const names: string[] = [];
  for (const m of html.matchAll(/"tels":\s*\[((?:"[^"]*"\s*,?\s*)+)\]/g)) {
    for (const t of m[1]!.matchAll(/"([^"]+)"/g)) {
      const cleaned = t[1]!.replace(/\s/g, "");
      if (/(?:\(?0\d{2,3}\)?[-—]?\d{7,8}|1[3-9]\d{9})/.test(cleaned) && !phones.includes(cleaned)) phones.push(cleaned);
    }
  }
  // 卡片机构名，便于比对是不是目标单位
  for (const m of html.matchAll(/"name":"((?:[^"\\]|\\.){2,40}?)"[\s\S]{0,200}?"tels"/g)) {
    try { names.push(JSON.parse(`"${m[1]}"`)); } catch { names.push(m[1]!); }
  }
  return { phones: phones.slice(0, 4), names: names.slice(0, 3) };
}

/** 从 SERP 全文本中提取结果链接（360/百度的真实目标常包在跳转里，尽力而为）。 */
function extractSerpLinks(html: string, engineName: string): string[] {
  const links = new Set<string>();
  if (engineName === "bing") {
    for (const r of parseBingResults(html)) if (r.url) links.add(r.url);
    return [...links];
  }
  // 360: data-mdurl / href 直链；百度: mu= 属性。抓候选外链域名。
  for (const m of html.matchAll(/(?:data-mdurl|data-landurl|mu)=["'](https?:\/\/[^"']+)["']/g)) links.add(m[1]!);
  for (const m of html.matchAll(/href="(https?:\/\/(?:www\.)?(?!so\.com|baidu\.com|360\.cn)[^"']*(?:gov\.cn|edu\.cn|ggzy|jianyu360|bidcenter|qianlima|zhaobiao|1688|sohu|163\.com)[^"']*)"/g)) links.add(m[1]!);
  return [...links].slice(0, 6);
}

/** 高可信域名优先打开（官方交易平台/政府/教育机构），转载站次之。 */
const PREFERRED_HOST = /gov\.cn|edu\.cn|ggzy|cebpubservice|chinabidding|jianyu360/;
const BLOCKED_HOST = /bidcenter|qianlima|HumanMachineVerification/;

export interface EnrichInput {
  title: string;
  buyerName: string | null;
  regionName?: string | null;
  /** 公告摘要/正文等补充文本，用于代理机构匹配（代理名常出现在摘要而非标题） */
  extraText?: string | null;
}

/**
 * 联系方式瀑布抓取。fetcher 可注入（测试用）。
 * 保守策略：每个 tier 最多打开 2 个页面，总耗时预算 ~40s。
 */
export async function enrichContacts(input: EnrichInput, fetcher: Fetcher = defaultFetch): Promise<EnrichResult> {
  const attempts: EnrichResult["attempts"] = [];
  const hits: ContactHit[] = [];
  const seenPhones = new Set<string>();

  const texts: string[] = [];
  const collect = (text: string, source: string, channel: "serp" | "page") => {
    if (channel === "page" && text.length > 500) texts.push(text.slice(0, 30000));
    const { phones, emails } = extractPhoneCandidates(text);
    const fresh = phones.filter((p) => !seenPhones.has(p));
    if (fresh.length === 0) return;
    fresh.forEach((p) => seenPhones.add(p));
    hits.push({ phones: fresh, emails, source, channel });
  };

  // ---------- tier0：天津政采网直连（2026-12-16 实测：详情全文 100% 含明文联系方式） ----------
  // 只对天津公告启用（按标题里的地域线索/采购人判断，宁缺毋滥）。
  const looksTianjin = /天津|津南|滨海|和平区|河西区|南开区|河东区|河北区|红桥区|东丽区|西青区|北辰区|武清区|宝坻区|宁河区|静海区|蓟州区/.test(
    `${input.title} ${input.buyerName ?? ""} ${input.regionName ?? ""}`,
  );
  if (looksTianjin && input.title) {
    try {
      // 搜索关键词取标题核心（去掉采购人名前缀更易命中），长度截到 12 字
      const kw = input.title.replace(/(公开招标公告|竞争性磋商公告|竞争性谈判公告|成交公告|中标公告|合同公告|结果公告|更正公告|询价公告|招标公告|公告)$/g, "").slice(-12);
      const searchHits = await searchTjCcgp(kw);
      const hit = matchHitByTitle(input.title, searchHits);
      attempts.push({ channel: "tier0-tjccgp", ok: true, note: hit ? `命中 viewer=${hit.viewerId}` : `搜索 ${searchHits.length} 条无匹配` });
      if (hit) {
        try {
          const detail = await fetchTjCcgpDetail(hit.viewerId);
          collect(detail.text, `ccgp-tianjin viewer=${hit.viewerId}`, "page");
          attempts.push({ channel: "tier0-tjccgp-detail", ok: true, note: `${detail.text.length} 字符 ${detail.phones.length} 电话` });
          if (seenPhones.size > 0) {
            // tier0 命中即返回——这是最权威的原发渠道，没必要再烧搜索引擎
            return { hits, attempts, texts, fetchedAt: new Date().toISOString() };
          }
        } catch (e) {
          attempts.push({ channel: "tier0-tjccgp-detail", ok: false, note: (e as Error).message.slice(0, 80) });
        }
      }
    } catch (e) {
      attempts.push({ channel: "tier0-tjccgp", ok: false, note: (e as Error).message.slice(0, 80) });
    }
  }

  // ---------- tier1.5：代理机构库（登记表通讯录 + 官网全文） ----------
  // 登记表：detail/summary 里出现的代理名 → 免费公开的电话/地址/法人。
  {
    const regText = `${input.title} ${input.extraText ?? ""}`;
    const agency = matchAgency(regText);
    if (agency?.phone) {
      collect(
        `代理机构 ${agency.name} 电话 ${agency.phone}${agency.legal ? ` 法人 ${agency.legal}` : ""}${agency.address ? ` 地址 ${agency.address}` : ""}`,
        `chinabidding 登记表`,
        "page",
      );
      attempts.push({ channel: "tier1.5-agency-registry", ok: true, note: `${agency.name} ${agency.phone}` });
    }
  }
  // 官网全文：标题核心字在代理官网列表里命中 → 免费磋商全文（滨海国际招标已验证）。
  if (looksTianjin && input.title) {
    try {
      const titleCore = input.title.replace(/(公开招标公告|竞争性磋商公告|竞争性谈判公告|成交公告|中标公告|合同公告|结果公告|更正公告|询价公告|招标公告|公告)$/g, "").trim();
      const agencyHits = await searchAgencySites(titleCore);
      if (agencyHits.length > 0) {
        for (const n of agencyHits) {
          collect(n.text, `${n.agency} ${n.url}`, "page");
        }
        attempts.push({ channel: "tier1.5-agency-sites", ok: true, note: `${agencyHits.length} 条全文` });
        if (seenPhones.size > 0) {
          return { hits, attempts, texts, fetchedAt: new Date().toISOString() };
        }
      } else {
        attempts.push({ channel: "tier1.5-agency-sites", ok: true, note: "代理官网无匹配" });
      }
    } catch (e) {
      attempts.push({ channel: "tier1.5-agency-sites", ok: false, note: (e as Error).message.slice(0, 80) });
    }
  }

  // ---------- tier1：公告标题搜索，打开结果页提取正文 ----------
  if (input.title) {
    const query = `${input.title} 联系电话`;
    let serpOk = false;
    for (const engine of SEARCH_ENGINES) {
      try {
        const serp = await fetcher(engine.url(query));
        if (serp.status !== 200) { attempts.push({ channel: `tier1-${engine.name}`, ok: false, note: `HTTP ${serp.status}` }); continue; }
        const results = parseSerp(serp.body, engine.name);
        if (results.length === 0) { attempts.push({ channel: `tier1-${engine.name}`, ok: false, note: "结果页解析为空（可能风控）" }); continue; }
        serpOk = true;
        // 知识卡片的结构化机构电话优先（搜索引擎核实的公开数据）
        const card = extractKnowledgeCardTels(serp.body);
        if (card.phones.length > 0) {
          const fresh = card.phones.filter((p) => !seenPhones.has(p));
          if (fresh.length > 0) {
            fresh.forEach((p) => seenPhones.add(p));
            hits.push({ phones: fresh, emails: [], source: `${engine.name}知识卡片(${card.names[0] ?? "机构"})`, channel: "serp" });
          }
        }
        for (const r of results) {
          collect(`${r.title}\n${r.snippet}`, r.url || engine.name, "serp");
        }
        // 打开最多 2 个高可信非拦截结果页
        const links = (engine.name === "bing" ? results.map((r) => r.url).filter(Boolean) : extractSerpLinks(serp.body, engine.name))
          .filter((u) => u && !BLOCKED_HOST.test(u))
          .sort((a, b) => Number(PREFERRED_HOST.test(b)) - Number(PREFERRED_HOST.test(a)))
          .slice(0, 2);
        for (const u of links) {
          try {
            const page = await fetcher(u);
            if (page.status === 200) {
              collect(htmlToText(page.body), u, "page");
              attempts.push({ channel: "tier1-page", ok: true, note: u.slice(0, 120) });
            }
          } catch (e) {
            attempts.push({ channel: "tier1-page", ok: false, note: `${u.slice(0, 60)}: ${(e as Error).message.slice(0, 60)}` });
          }
        }
        break;
      } catch (e) {
        attempts.push({ channel: `tier1-${engine.name}`, ok: false, note: (e as Error).message.slice(0, 80) });
      }
    }
    if (!serpOk) attempts.push({ channel: "tier1", ok: false, note: "搜索引擎全部不可达或被风控" });
  }

  // ---------- tier2：采购单位官网电话（机构公开信息） ----------
  if (input.buyerName && hits.length === 0) {
    const short = input.buyerName.replace(/(有限公司|有限责任公司|股份有限公司|集团有限公司)$/, "");
    const query = `${short} 联系电话 官网`;
    for (const engine of SEARCH_ENGINES.slice(0, 1)) {
      try {
        const serp = await fetcher(engine.url(query));
        if (serp.status !== 200) { attempts.push({ channel: "tier2-serp", ok: false, note: `HTTP ${serp.status}` }); break; }
        const results = parseSerp(serp.body, engine.name);
        const card = extractKnowledgeCardTels(serp.body);
        if (card.phones.length > 0) {
          const fresh = card.phones.filter((p) => !seenPhones.has(p));
          if (fresh.length > 0) {
            fresh.forEach((p) => seenPhones.add(p));
            hits.push({ phones: fresh, emails: [], source: `${engine.name}知识卡片(${card.names[0] ?? "机构"})`, channel: "serp" });
          }
        }
        for (const r of results) {
          collect(`${r.title}\n${r.snippet}`, r.url || engine.name, "serp");
        }
        attempts.push({ channel: "tier2-serp", ok: true, note: `${results.length} 条结果` });
        break;
      } catch (e) {
        attempts.push({ channel: "tier2-serp", ok: false, note: (e as Error).message.slice(0, 80) });
      }
    }
  }

  return { hits, attempts, texts, fetchedAt: new Date().toISOString() };
}
