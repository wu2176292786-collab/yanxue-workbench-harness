/**
 * 代理机构官网解析器（tier1.5 的第二半）：有活站+公告栏目的代理，
 * 直接抓免费全文。2026-12-17 实测：
 * - bhib.cn（滨海国际招标）：/cggg /xmgg 列表 + /cggg/info/{id} 详情，
 *   磋商类全文免费公开，含手机号/联系人/采购人，无墙；
 * - tjjiantong.com（建通）：活站+栏目，结构待解析，留配置槽；
 * - 其余 21 家候选：死站 7、无公告栏目 10+——登记表联系方式兜底。
 */

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

export interface AgencySite {
  agency: string;
  base: string;
  /** 列表页路径（采购公告优先，招标公告次之） */
  listPaths: string[];
  /** 详情链接正则：从列表页提取详情 href */
  detailLinkRe: RegExp;
  /** 是否需要预热 cookie（先 GET 列表页再取详情） */
  warmup: boolean;
}

/** 已验证的站点注册表。新站点只要加配置。 */
export const AGENCY_SITES: AgencySite[] = [
  {
    agency: "天津滨海国际招标发展有限公司",
    base: "http://www.bhib.cn",
    listPaths: ["/cggg", "/xmgg"],
    detailLinkRe: /href="(\/(?:cggg|xmgg)\/info\/\d+)"/g,
    warmup: true,
  },
  // 建通待结构解析后启用：
  // { agency: "天津市建通工程招标咨询有限公司", base: "http://www.tjjiantong.com", ... },
];

export interface AgencyNotice {
  agency: string;
  url: string;
  title: string;
  text: string;
  phones: string[];
}

function unescapeHtml(s: string): string {
  return s.replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"');
}

export function htmlToText(html: string): string {
  return unescapeHtml(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(p|div|li|tr|h[1-6])>/gi, "\n")
      .replace(/<[^>]+>/g, " ")
      .replace(/[ \t]+/g, " "),
  );
}

const PHONE_RE = /(?<!\d)(?:1[3-9]\d{9}|0\d{2,3}[-—]?\d{7,8})(?!\d)/g;

async function fetchHtml(url: string, referer?: string): Promise<string | null> {
  try {
    const resp = await fetch(url, {
      headers: { "user-agent": UA, ...(referer ? { referer } : {}) },
      signal: AbortSignal.timeout(12_000),
      redirect: "follow",
    });
    if (resp.status !== 200) return null;
    const text = await resp.text();
    return text.length > 500 ? text : null;
  } catch {
    return null;
  }
}

/**
 * 在代理官网搜索标题关键词匹配的近期公告。
 * 策略：抓两个列表页的首页条目，标题包含 ≥4 个连续核心字即算候选，
 * 抓详情取全文+电话。每个站点 ≤4 请求，失败即降级。
 */
export async function searchAgencySites(titleCore: string): Promise<AgencyNotice[]> {
  const out: AgencyNotice[] = [];
  const keyChars = titleCore.replace(/[\s（）()【】\[\]：:，,。.、\-—]/g, "").slice(0, 16);
  if (keyChars.length < 6) return out;

  for (const site of AGENCY_SITES) {
    for (const listPath of site.listPaths) {
      const listUrl = site.base + listPath;
      const html = await fetchHtml(listUrl);
      if (!html) continue;

      // 提取详情链接与标题：链接前后 200 字符里找标题文本
      const linkMatches = [...html.matchAll(site.detailLinkRe)];
      const seen = new Set<string>();
      for (const m of linkMatches) {
        const href = m[1]!;
        if (seen.has(href)) continue;
        seen.add(href);
        // 从链接周围提取标题（a 标签文本或 title 属性）
        const ctxStart = Math.max(0, (m.index ?? 0) - 50);
        const ctx = html.slice(ctxStart, (m.index ?? 0) + 250);
        const titleM = ctx.match(/title="([^"]{8,120})"/) ?? /<a[^>]*>([^<]{8,120})<\/a>/.exec(ctx);
        const linkTitle = titleM?.[1]?.trim() ?? "";
        // 标题匹配：核心字的 6 字滑窗命中
        let hit = false;
        if (linkTitle) {
          const lt = linkTitle.replace(/[\s（）()【】\[\]：:，,。.、\-—]/g, "");
          for (let i = 0; i + 6 <= keyChars.length && !hit; i++) {
            if (lt.includes(keyChars.slice(i, i + 6))) hit = true;
          }
        }
        if (!hit) continue;

        // 抓详情
        const detailUrl = site.base + href;
        const detailHtml = await fetchHtml(detailUrl, site.warmup ? listUrl : undefined);
        if (!detailHtml) continue;
        const text = htmlToText(detailHtml);
        out.push({
          agency: site.agency,
          url: detailUrl,
          title: linkTitle,
          text,
          phones: [...new Set([...text.matchAll(PHONE_RE)].map((x) => x[0]))].slice(0, 8),
        });
      }
    }
  }
  return out;
}
