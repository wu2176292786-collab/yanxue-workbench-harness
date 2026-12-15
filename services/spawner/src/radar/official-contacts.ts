import { shanghaiDate } from "./spec.ts";

export type ContactRole = "buyer" | "agency" | "project";
export interface PublicContact {
  role: ContactRole;
  organization: string | null;
  person: string | null;
  phone: string;
}

export interface ContactTarget {
  noticeId: string;
  version: number;
  title: string;
  buyer: string | null;
  projectNo: string | null;
  publishedAt: string | null;
}

export interface ContactResult {
  status: "verified" | "review" | "missing" | "unavailable";
  sourceUrl: string | null;
  contacts: PublicContact[];
}

// 仅接入已授权的数据源。企业版将来单独实现此契约，不能隐式触发付费兜底。
export interface ContactProvider {
  readonly id: "official" | "jianyu-enterprise";
  lookup(target: ContactTarget, signal: AbortSignal): Promise<ContactResult>;
}

export function emptyContacts(status: Exclude<ContactResult["status"], "verified">, sourceUrl: string | null = null): ContactResult {
  return { status, sourceUrl, contacts: [] };
}

/** 搜索结果和浏览器最终地址都要检查；不接受客户端指定的地址。 */
export function officialUrl(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > 1600) return null;
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:" || u.username || u.password || u.port) return null;
    if (!/\.(?:gov|edu)\.cn$/.test(u.hostname) || u.pathname === "/") return null;
    if (/(?:^|[?&])(?:url|redirect|returnUrl|target|token|callback)=/i.test(u.search)) return null;
    u.hash = "";
    return u.href;
  } catch { return null; }
}

function key(value: string) {
  return value.normalize("NFKC").replace(/[\s\p{P}]/gu, "").toLowerCase();
}

function labeled(line: string, name: string): string | null {
  const value = new RegExp("^(?:" + name + ")(?:\\s*[:|]\\s*|\\s+)(.+)$").exec(line)?.[1]?.trim();
  return value || null;
}

function matches(target: ContactTarget, lines: string[]): boolean {
  if (!target.buyer || !target.publishedAt || key(target.title).length < 8 || key(target.buyer).length < 3) return false;
  const header = lines.slice(0, 60);
  // 使用正文标题、采购单位和发布日期三重证据，不使用搜索摘要、报名日或截止日。
  const title = key(target.title);
  if (!header.slice(0, 24).some(line => key(line.replace(/^(?:公告标题|标题)\s*:/, "")) === title)) return false;
  const date = shanghaiDate(new Date(target.publishedAt));
  const dates = header.map(line => /^(?:(?:公告时间|发布日期|发布时间|发布于|时间|公告日期)[:\s|]*)?(\d{4})[年./-](\d{1,2})[月./-](\d{1,2})(?:日|\s|$)/.exec(line))
    .filter(m => m !== null).map(m => [m[1], m[2]!.padStart(2, "0"), m[3]!.padStart(2, "0")].join("-"));
  if (dates[0] !== date) return false;
  let buyer = false;
  let buyerBlock = false;
  const numbers = new Set<string>();
  for (const line of lines) {
    if (/^(?:\d+[.、]?\s*)?采购人信息/.test(line)) buyerBlock = true;
    else if (/代理机构信息|项目联系方式/.test(line)) buyerBlock = false;
    const name = labeled(line, "采购单位(?:名称)?|采购人(?:名称)?|招标人(?:名称)?") ?? (buyerBlock ? labeled(line, "名称") : null);
    if (name && key(name) === key(target.buyer)) buyer = true;
    const number = labeled(line, "采购项目编号|项目编号|采购编号|招标编号");
    if (number) numbers.add(number.normalize("NFKC").replace(/\s/g, "").toLowerCase());
  }
  if (!buyer || numbers.size > 1) return false;
  return !target.projectNo || numbers.has(target.projectNo.normalize("NFKC").replace(/\s/g, "").toLowerCase());
}

const PHONE = /^(?:(?:\+86|0086)[ -]?)?(?:1[3-9]\d{9}|(?:0\d{2,3}|\(0\d{2,3}\))[ -]?\d{7,8})(?:[-转]\d{1,6})?$/;
const PERSON = /^[\p{Script=Han}·]{2,10}(?:[、,][\p{Script=Han}·]{2,10}){0,3}$/u;

/** 只在显式采购联系栏提取。没有角色的电话、客服热线、掩码和拼接号码均不推断。 */
function extract(lines: string[], buyer: string): PublicContact[] {
  const found = new Map<ContactRole, PublicContact>();
  const ambiguous = new Set<ContactRole>();
  let role: ContactRole | null = null;
  let person: string | null = null;
  let organization: string | null = null;
  let remaining = 0;
  for (const raw of lines) {
    const line = raw.replace(/^\d+[.、]\s*/, "").replace(/名\s+称/g, "名称").replace(/电\s+话/g, "电话");
    if (/^(?:附件|相关公告|其他补充事宜|免责声明|技术支持|平台客服|供应商信息|中标人信息|监督部门|[一二三四五六七八九十]+、)/.test(line) || --remaining < 0) {
      role = null; person = null; organization = null;
    }
    const heading: ContactRole | null = /^(?:采购人|采购单位|招标人)信息/.test(line) ? "buyer"
      : /^(?:采购|招标)?代理机构信息/.test(line) ? "agency"
      : /^项目联系方式\s*:?$/.test(line) ? "project" : null;
    if (heading) {
      role = heading; remaining = 6; person = null; organization = null;
      continue;
    }
    const explicit: ContactRole | null = /^(?:采购人|采购单位|招标人)(?:联系人|联系电话|联系方式|电话)/.test(line) ? "buyer"
      : /^(?:采购|招标)?代理机构(?:联系人|联系电话|联系方式|电话)/.test(line) ? "agency"
      : /^项目(?:联系人|联系电话|联系方式|电话)/.test(line) ? "project" : null;
    if (explicit && explicit !== role) {
      role = explicit; remaining = 2; person = null; organization = null;
    }
    if (!role) continue;
    const org = labeled(line, "名称");
    if (org) {
      if (role === "buyer" && key(org) !== key(buyer)) { role = null; continue; }
      organization = org.slice(0, 80);
      continue;
    }
    const stripped = line.replace(/^(?:采购人|采购单位|招标人|(?:采购|招标)?代理机构|项目)(?=联系人|联系电话|联系方式|电话)/, "");
    const who = labeled(stripped, "联系人");
    if (who) {
      person = PERSON.test(who) && !/查看|脱敏|未公开|详见|暂无|未知|保密|咨询|客服/.test(who) ? who : null;
      continue;
    }
    const value = labeled(stripped, "联系方式|联系电话|电话");
    if (!value || !PHONE.test(value)) continue;
    const phone = value.replace(/[() ]/g, "");
    const prior = found.get(role);
    if (prior && prior.phone.replace(/-/g, "") !== phone.replace(/-/g, "")) ambiguous.add(role);
    found.set(role, { role, organization: role === "buyer" ? buyer : organization, person, phone });
    role = null; person = null; organization = null;
  }
  return [...found.values()].filter(contact => !ambiguous.has(contact.role));
}

export function verifyOfficialPage(target: ContactTarget, url: string, content: string): ContactResult {
  const source = officialUrl(url);
  if (!source || !content || /访问过于频繁|请输入验证码|访问受限|频繁访问|安全验证/.test(content)) return emptyContacts("unavailable");
  const lines = content.slice(0, 160000).normalize("NFKC").split(/\r?\n/)
    .map(line => line.trim().replace(/\s+/g, " ")).filter(Boolean);
  if (!matches(target, lines)) return emptyContacts("review", source);
  const contacts = extract(lines, target.buyer!);
  return contacts.length ? { status: "verified", sourceUrl: source, contacts } : emptyContacts("missing", source);
}

/** 复用内网搜索和浏览器代理。查询仅由公开标题构造，浏览器必须返回最终地址。 */
export class OfficialContactProvider implements ContactProvider {
  readonly id = "official";
  readonly #base: string;
  readonly #token: string;
  readonly #request: typeof fetch;

  constructor(base: string, token: string, request: typeof fetch = fetch) {
    this.#base = base;
    this.#token = token;
    this.#request = request;
  }

  async #post(path: "search" | "fetch", body: object, signal: AbortSignal) {
    const response = await this.#request(this.#base + "/" + path, {
      method: "POST", redirect: "error", signal,
      headers: { authorization: "Bearer " + this.#token, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!response.ok) throw new Error("公开公告服务暂不可用");
    return await response.json() as Record<string, unknown>;
  }

  async lookup(target: ContactTarget, signal: AbortSignal): Promise<ContactResult> {
    const title = target.title.trim().slice(0, 100);
    if (key(title).length < 8 || !this.#token) return emptyContacts("unavailable");
    const data = await this.#post("search", { query: title + " 政府采购 公告", count: 10, need_content: false }, signal);
    if (!Array.isArray(data.results)) return emptyContacts("unavailable");
    const urls = new Set<string>();
    for (const item of data.results) {
      const url = officialUrl(item?.url);
      if (!url || typeof item?.title !== "string" || !key(item.title).includes(key(title))) continue;
      urls.add(url);
    }
    let pending: ContactResult | undefined;
    for (const url of [...urls].slice(0, 2)) {
      try {
        const page = await this.#post("fetch", { url, engine: "browser" }, signal);
        const final = officialUrl(page.finalUrl);
        if (!final || typeof page.content !== "string") {
          pending ??= emptyContacts("review", url);
          continue;
        }
        const result = verifyOfficialPage(target, final, page.content);
        if (result.status === "verified") return result;
        if (!pending || result.status === "missing") pending = result.status === "unavailable" ? emptyContacts("review", url) : result;
      } catch {
        return pending ?? emptyContacts("review", url);
      }
    }
    return pending ?? emptyContacts("missing");
  }
}
