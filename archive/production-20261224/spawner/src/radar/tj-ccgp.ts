/**
 * 天津政府采购网（ccgp-tianjin.gov.cn）直连客户端 —— 瀑布管线 tier0。
 *
 * 2026-12-16 实测结论：
 * - 数据中心 IP 直连可用（注意是 ccgp-tianjin.gov.cn，tjgp.cz.tj.gov.cn 连接级被掐）；
 * - 站内标题搜索：POST /portal/topicView.do {method:findAllTitle, name:关键词}，
 *   无需验证码，覆盖全部历史时期（实测 2025-03 ~ 2026-10 研学公告均可命中）；
 * - 详情页必须用 ver=1（ver=2 返回 192 字节出错页）；全文含明文联系方式
 *   （采购人/代理机构/项目联系人三组电话+姓名），实测当日 15/15 全覆盖；
 * - 反爬红线：不翻页（翻页是 JS 渲染的）、每条间隔 ≥0.8s、失败即降级不硬刚。
 */

const BASE = "http://www.ccgp-tianjin.gov.cn";
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";
const LIST_REFERER = `${BASE}/portal/topicView.do?method=view&view=Infor&id=1665&ver=2&st=1`;

export interface TjCcgpHit {
  viewerId: string;
  title: string;
}

export interface TjCcgpDetail {
  viewerId: string;
  text: string;
  phones: string[];
  fetchedAt: string;
}

interface FetchLike {
  (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }): Promise<{
    status: number;
    text(): Promise<string>;
    headers: { get(name: string): string | null };
  }>;
}

function defaultFetch(url: string, init?: Parameters<FetchLike>[1]): ReturnType<FetchLike> {
  return fetch(url, {
    method: init?.method,
    headers: init?.headers,
    body: init?.body,
    signal: AbortSignal.timeout(20_000),
    // node fetch 不自动管 cookie；本站 cookie 非必需（首页/搜索/详情实测均不需要）
    redirect: "follow",
  }) as ReturnType<FetchLike>;
}

/** 解码 HTML 实体（只覆盖详情页常见的几个，够用）。 */
function unescapeHtml(s: string): string {
  return s
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
}

export function htmlToPlainText(html: string): string {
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

/** 从搜索结果页提取 (viewerId, title) 列表。 */
export function parseSearchResults(html: string): TjCcgpHit[] {
  const hits: TjCcgpHit[] = [];
  for (const m of html.matchAll(/href="\/viewer\.do\?id=(\d+)[^"]*"[^>]*>([^<]{4,120})/g)) {
    if (!hits.some((h) => h.viewerId === m[1])) {
      hits.push({ viewerId: m[1]!, title: m[2]!.trim() });
    }
  }
  return hits;
}

/** 判断是否为出错页（固定错误模板，标题为「出错信息」，或被风控截断的超短页）。 */
export function isErrorPage(html: string): boolean {
  return html.includes("出错信息") || html.length < 300;
}

const PHONE_RE = /(?<!\d)(?:1[3-9]\d{9}|0\d{2,3}[-—]?\d{7,8})(?!\d)/g;

export function extractPhonesFromText(text: string): string[] {
  return [...new Set([...text.matchAll(PHONE_RE)].map((m) => m[0]))].slice(0, 8);
}

/**
 * 按标题关键词搜索天津政采网。命中即返回候选列表。
 * 关键词建议用公告标题的核心片段（前 6-12 字），过长反而漏。
 */
export async function searchTjCcgp(keyword: string, fetcher: FetchLike = defaultFetch): Promise<TjCcgpHit[]> {
  const body = `method=findAllTitle&name=${encodeURIComponent(keyword)}`;
  const resp = await fetcher(`${BASE}/portal/topicView.do`, {
    method: "POST",
    headers: {
      "user-agent": UA,
      "content-type": "application/x-www-form-urlencoded",
      "referer": `${BASE}/`,
    },
    body,
  });
  if (resp.status !== 200) throw new Error(`tj-ccgp search HTTP ${resp.status}`);
  const html = await resp.text();
  if (isErrorPage(html)) throw new Error("tj-ccgp search error page");
  return parseSearchResults(html);
}

/**
 * 取详情全文（必须 ver=1）。返回纯文本与提取到的电话；出错页抛错。
 */
export async function fetchTjCcgpDetail(viewerId: string, fetcher: FetchLike = defaultFetch): Promise<TjCcgpDetail> {
  const resp = await fetcher(`${BASE}/viewer.do?id=${viewerId}&ver=1`, {
    headers: { "user-agent": UA, "referer": LIST_REFERER },
  });
  if (resp.status !== 200) throw new Error(`tj-ccgp detail HTTP ${resp.status}`);
  const html = await resp.text();
  if (isErrorPage(html)) throw new Error("tj-ccgp detail error page (ver=2 gated or rate limited)");
  const text = htmlToPlainText(html);
  return {
    viewerId,
    text,
    phones: extractPhonesFromText(text),
    fetchedAt: new Date().toISOString(),
  };
}

/** 标题相似度：提取标题核心词（去公告类型后缀），看搜索命中里有无覆盖度 ≥60% 的条目。 */
export function matchHitByTitle(noticeTitle: string, hits: TjCcgpHit[]): TjCcgpHit | null {
  const core = noticeTitle.replace(/(公开招标公告|竞争性磋商公告|竞争性谈判公告|成交公告|中标公告|合同公告|结果公告|更正公告|询价公告|招标公告|公告)\s*$/g, "").trim();
  const keyChars = new Set(core.replace(/[\s（）()【】\[\]：:，,。.、\-—]/g, "").slice(0, 20));
  if (keyChars.size === 0) return null;
  let best: TjCcgpHit | null = null;
  let bestScore = 0;
  for (const hit of hits) {
    const hitChars = new Set(hit.title.replace(/[\s（）()【】\[\]：:，,。.、\-—]/g, ""));
    let overlap = 0;
    for (const c of keyChars) if (hitChars.has(c)) overlap++;
    const score = overlap / keyChars.size;
    if (score > bestScore) { bestScore = score; best = hit; }
  }
  return bestScore >= 0.6 ? best : null;
}
