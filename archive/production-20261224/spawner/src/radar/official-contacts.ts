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

// 只接受发布字段，或紧跟标题且含时刻和来源的门户标准署名行。
const STAMP = /^(?:(公告时间|发布日期|发布时间|发布于|公告日期)[:\s|]*)?(\d{4})[年./-](\d{1,2})[月./-](\d{1,2})日?(?:\s+((?:[01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d)?))?(?:\s+(来源\s*:\s*.+))?$/;

// 只在读联系栏和编号字段时去掉列表序号，不改写标题或发布日期。
const ORDER = /^(?:\(\s*(?:\d{1,2}|[一二三四五六七八九十]{1,3})\s*\)\s*[.、]?|(?:\d{1,2}|[一二三四五六七八九十]{1,3})\s*[.、)])\s*/;
const BUYER_FIELD = "(?:采购单位|采购人|招标人)(?:名称)?";
const NAME_FIELD = "(?:单位)?名称";
const CONTACT_FIELD = /^(?:采购人|采购单位|招标人)?(?:地\s*址|邮编|传真|邮箱|电子邮箱|联系人|联系方式|联系电话|电话)/;

function heading(line: string): { role: ContactRole; organization: string | null } | null {
  if (/^项目联系方式\s*:?$/.test(line)) return { role: "project", organization: null };
  const match = /^((?:采购人|采购单位|招标人)|(?:采购|招标)?代理机构)信息(?=[:|(\s]|$)(.*)$/.exec(line);
  if (!match) return null;
  const role = match[1]!.endsWith("代理机构") ? "agency" : "buyer";
  const suffix = match[2]!.trim().replace(/^\(如有\)\s*/, "").replace(/^[:|]\s*/, "").replace(/^\((.*)\)$/, "$1");
  const organization = labeled(suffix, NAME_FIELD + "|" + BUYER_FIELD + "|(?:采购|招标)?代理机构(?:名称)?") ?? (suffix || null);
  return { role, organization };
}

function matches(target: ContactTarget, lines: string[]): boolean {
  if (!target.buyer || !target.publishedAt || key(target.title).length < 8 || key(target.buyer).length < 3) return false;
  const title = key(target.title);
  const titleAt = lines.slice(0, 24).findIndex(line => key(line.replace(/^(?:公告标题|标题)\s*:/, "")) === title);
  const published = new Date(target.publishedAt);
  if (titleAt < 0 || !Number.isFinite(published.getTime())) return false;
  const dates = new Set<string>();
  const buyers = new Set<string>();
  const numbers = new Set<string>();
  let buyerBlock = false;
  for (const [i, raw] of lines.entries()) {
    const stamp = i < 60 && STAMP.exec(raw);
    if (stamp && (stamp[1] || (i === titleAt + 1 && stamp[5] && stamp[6]))) {
      dates.add([stamp[2], stamp[3]!.padStart(2, "0"), stamp[4]!.padStart(2, "0")].join("-"));
    }
    const line = raw.replace(ORDER, "");
    const section = heading(line);
    const name = labeled(line, BUYER_FIELD) ?? (buyerBlock ? labeled(line, NAME_FIELD) : null);
    if (name) buyers.add(key(name));
    if (section?.role === "buyer" && section.organization) buyers.add(key(section.organization));
    if (section) buyerBlock = section.role === "buyer";
    else if (UNRELATED.test(line) || (line !== raw && !name && !CONTACT_FIELD.test(line))) buyerBlock = false;
    const number = labeled(line, "采购项目编号|项目编号|采购编号|招标编号");
    if (number) numbers.add(number.replace(/\s/g, "").toLowerCase());
  }
  return dates.size === 1 && dates.has(shanghaiDate(published)) && buyers.size === 1 && buyers.has(key(target.buyer)) &&
    numbers.size <= 1 && (!target.projectNo || numbers.has(target.projectNo.normalize("NFKC").replace(/\s/g, "").toLowerCase()));
}

const PHONE = /^(?:(?:\+86|0086)[ -]?)?(?:1[3-9]\d{9}|(?:0\d{2,3}|\(0\d{2,3}\))[ -]?\d{7,8})(?:[-转]\d{1,6})?$/;
const PERSON = /^[\p{Script=Han}·]{2,10}(?:[、,][\p{Script=Han}·]{2,10}){0,3}$/u;
const UNRELATED = /技术支持|技术咨询|技术服务|客服|热线|服务热线|平台服务|咨询服务台|网站维护|系统运维|监督|投诉|举报|售后|供应商信息|中标人信息|报名系统/;

/** 只在明确的采购联系栏内取值。读完同一角色的所有电话，冲突时整页交给用户核对。 */
function extract(lines: string[], buyer: string): PublicContact[] | null {
  const found = new Map<ContactRole, PublicContact>();
  let role: ContactRole | null = null;
  let person: string | null = null;
  let organization: string | null = null;
  let remaining = 0;
  for (const raw of lines) {
    const line = raw.replace(ORDER, "");
    if (UNRELATED.test(line)) { role = null; continue; }
    const section = heading(line);
    if (section) {
      role = section.role; remaining = 8; person = null; organization = section.organization;
      continue;
    }
    const explicit: ContactRole | null = /^(?:采购人|采购单位|招标人)(?:联系人|联系电话|联系方式|电话)/.test(line) ? "buyer"
      : /^(?:采购|招标)?代理机构(?:联系人|联系电话|联系方式|电话)/.test(line) ? "agency"
      : /^项目(?:联系人|联系电话|联系方式|电话)/.test(line) ? "project" : null;
    if (--remaining < 0) role = null;
    if (explicit && explicit !== role) {
      role = explicit; remaining = 3; person = null; organization = null;
    }
    if (!role) continue;
    const org = labeled(line, NAME_FIELD);
    if (org) {
      if (role === "buyer" && key(buyer) !== key(org)) return null;
      if (organization && key(organization) !== key(org)) return null;
      organization = org.slice(0, 80);
      continue;
    }
    if (labeled(line, "地\\s*址|邮编|传真|邮箱|电子邮箱")) continue;
    const stripped = line.replace(/^(?:采购人|采购单位|招标人|(?:采购|招标)?代理机构|项目)(?=联系人|联系电话|联系方式|电话)/, "");
    const who = labeled(stripped, "联系人");
    const value = labeled(stripped, "(?:联系方式|联系电话|电话)(?:\\s*(?:\\([一二三四五六七八九十0-9]{1,3}\\)|[一二三四五六七八九十0-9]{1,2}))?");
    // 并列数字可能按区号、四位分组书写，只用于拒绝歧义，绝不拼成可复制的号码。
    const field = value ?? who ?? stripped;
    if ((value || who || /^[(+\d]/.test(field)) && !PHONE.test(field) &&
        /\d{7}.*\d{7}/.test(field.replace(/[ ()-]/g, ""))) return null;
    if (who) {
      const next = PERSON.test(who) && !/查看|脱敏|未公开|详见|暂无|未知|保密|咨询/.test(who) ? who : null;
      if (next && person && next !== person) return null;
      person = next;
      continue;
    }
    const prior = found.get(role);
    // 无标签续行只用于发现冲突；其余未识别的行结束当前栏。
    if (!value) {
      if (prior && PHONE.test(line) && line.replace(/[() -]/g, "") !== prior.phone.replace(/-/g, "")) return null;
      role = null;
      continue;
    }
    if (!PHONE.test(value)) continue;
    const phone = value.replace(/[() ]/g, "");
    const orgName = role === "buyer" ? buyer : organization;
    if (prior && (prior.phone.replace(/-/g, "") !== phone.replace(/-/g, "") ||
        (prior.person && person && prior.person !== person) ||
        (prior.organization && orgName && key(prior.organization) !== key(orgName)))) return null;
    found.set(role, { role, organization: orgName ?? prior?.organization ?? null, person: person ?? prior?.person ?? null, phone });
  }
  return [...found.values()];
}

export function verifyOfficialPage(target: ContactTarget, url: string, content: string): ContactResult {
  const source = officialUrl(url);
  if (!source || !content || /访问过于频繁|请输入验证码|访问受限|频繁访问|安全验证|请求被阻断/.test(content)) return emptyContacts("unavailable");
  if (content.length >= 200_000) return emptyContacts("review", source);
  const lines = content.normalize("NFKC").split(/\r?\n/)
    .map(line => line.trim().replace(/\s+/g, " ").replace(/名\s+称/g, "名称").replace(/电\s+话/g, "电话")).filter(Boolean);
  if (!matches(target, lines)) return emptyContacts("review", source);
  const contacts = extract(lines, target.buyer!);
  if (!contacts) return emptyContacts("review", source);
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
