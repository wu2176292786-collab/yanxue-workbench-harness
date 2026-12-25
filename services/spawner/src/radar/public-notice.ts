/**
 * 全国公共资源交易平台公开采购公告。只处理服务端检索命中的记录，禁止客户端指定 URL。
 * 参考 yanxue-daily-insight v3.0.0（yanxue-insight-team, CC BY 4.0）的选题与去重方法。
 * 此处独立实现采购检索、原文匹配和联系方式提取，不依赖其平台、凭证或报告脚本。
 */
import { schoolLink } from "./public-schools.ts";
import { provinceOf } from "./public-regions.ts";
import type { PublicContact } from "./official-contacts.ts";

export const PORTAL = "https://www.ggzy.gov.cn";
const PATH = /^\/information\/deal\/html\/a\/(\d{6})\/(\d{4,6})\/(\d{8})\/([a-zA-Z0-9_-]{12,80})\.s?html$/;

export type Section = "政策风向" | "行业动态" | "招标商机" | "基地营地" | "安全警示" | "数据与观点";
export type Kind = Exclude<Section, "招标商机"> | "交易进展" | "招标采购" | "采购意向" | "更正公告" | "中标成交" | "采购合同" | "终止公告";
export interface PublicNotice {
  section: Section;
  summary?: string;
  school?: boolean;
  discovery?: boolean;
  retainedAt?: string;
  id: string;
  title: string;
  url: string;
  province: string;
  published: string;
  source: string;
  kind: Kind;
  keyword: string;
}
export interface PublicDetail {
  id: string;
  status: "verified" | "review" | "unavailable";
  buyer: string | null;
  project: string | null;
  budget: number | null;
  deadline: string | null;
  amount?: number;
  amountBasis?: string;
  scale?: string;
  signup?: string | null;
  documentsUntil?: string;
  documentsRule?: string;
  grade?: string;
  contacts: PublicContact[];
}

const clean = (s: string) => s.normalize("NFKC").replace(/\s+/g, " ").trim();
const normalize = (s: string) => clean(s).replace(/[\s\p{P}]/gu, "").toLowerCase();
const field = (s: unknown) => typeof s === "string" ? s.trim() : "";
const EXCLUDE = /考研(?!学)|保研|研究生|推免|复试|硕士|博士|实训(室|基地|设备|项目)|职业(技术)?学院|专科学校|招生|大学生|高校|课题|论文|考察团|培训班|留学|雅思|托福|纯玩|度假|招商加盟|团建|工会会员|退休|职工疗养|党校|企业家|[一二三四五]期工程|营销|知网|CNKI|数据库|成果汇报|活动简报|圆满结束|成功举办|研学(中心|研究院)培训|办公用品|餐饮|宿舍|食堂|食材|耗材|物资|设备|家具|空调|提升改造|基地改造|维修改造|建设项目|建设工程|中心建设|基础设施|展陈|系统提升|修缮|施工|工程项目|造价|教室|图文展货物|座椅|审计|教学楼|装修|厨房|劳务托管|活动室|体育器材|课程平台建设/i;

export function related(title: string): boolean {
  const t = clean(title).replace(/\s/g, "");
  if (/工会|职工春秋游/.test(t)) return false;
  if (EXCLUDE.test(t)) return false;
  if (/大学(?!附属|实验|附中|附小)/.test(t) && !/中小学生|小学生|中学生|青少年/.test(t)) return false;
  return /研学|综合实践活动|校外实践|春秋游|春游|秋游|社会大课堂|行走的思政课|学农实践|远足实践|校外活动|学生社会实践|社会实践(课程|基地|教育|活动)|劳动教育|冬令营|夏令营/.test(t);
}

// 兼收直接为研学基地配套的项目，单独标记，避免误作带团或课程业务。
export function relevantBid(title: string) {
  if (/职工秋游|职工春游|新春游园|干部培训|工会会员|工会.{0,10}(?:春秋游|疗养|职工)|企业家培训|培训班研学|出国培训|科研学术|调研学[校习生院]|调研学前/.test(title)) return false;
  if (/我的韶山行|我的沙洲行|酒泉学子研酒泉|走出阿坝看世界|石榴籽.{0,5}祖国行|青少年双向交流|实践教育(?:营地|基地)|学生课外活动|中小学生.{0,10}实践教育/.test(title)) return true;
  return related(title) || (/(?:研学(?!术|校|院|科学|生考试|习)|学生校外实践|研旅融合|研学旅行)/.test(title) &&
    !/保研|研究生|考研学(?:生|员|子)|教研学(?:习|校|院|科)|科教研学|实训室|党校|论文|保研|大学生暑期|学术研讨/.test(title));
}
export function classify(stage: string, title: string): Kind {
  if (/终止|废标|流标|取消采购|暂停公告|采购失败|中止/.test(title)) return "终止公告";
  if (stage === "0204" || /更正|变更|澄清|延期|补充公告/.test(title)) return "更正公告";
  if (stage === "0203" || /采购合同|合同公告/.test(title)) return "采购合同";
  if (/中标候选人|评标公示|评标结果公示|定标候选人|招标文件提前公示/.test(title)) return "交易进展";
  if (stage === "0202" || /中标|成交|入选单位|入围公示|结果(公示|公告)|遴选结果|招标结果|中选结果|比选结果/.test(title)) return "中标成交";
  if (/采购意向|招标计划|采购计划公示|拟采购公示/.test(title)) return "采购意向";
  if (/开标记录|开标情况|招标文件下载|资格预审结果|交易公开|其他公告|单一来源公示|征求意见/.test(title)) return "交易进展";
  return stage.startsWith("02") || /招标|抽取公告|磋商|谈判|比选|询价|询比|采购公告|资审公告|征集公告|招选公告|征选公告|方案征集|项目需求|选聘公告|遴选公告|邀请公告/.test(title) ? "招标采购" : "交易进展";
}

export function dateOK(ymd: string): boolean {
  const ms = Date.parse(ymd + "T00:00:00Z");
  return Number.isFinite(ms) && new Date(ms).toISOString().startsWith(ymd);
}

export function publicNotice(input: unknown, from: string, to: string, keyword: string): PublicNotice | null {
  if (!input || typeof input !== "object") return null;
  const r = input as Record<string, unknown>;
  const title = field(r.title).replace(/<\/?(?:em|span|font)\b[^>]*>/gi, "").trim();
  const published = field(r.publishTime).slice(0, 10);
  const path = field(r.url).replace(/^https:\/\/www\.ggzy\.gov\.cn\//, "/");
  const m = PATH.exec(path);
  if (!m || (field(r.id) && field(r.id) !== m[4]) || (field(r.informationType) && m[2] !== r.informationType)) return null;
  if (!/^\d{4}-\d\d-\d\d$/.test(published) || !dateOK(published) || published < from || published > to) return null;
  if (title.length < 5 || title.length > 320 || /[<>]/.test(title) || !relevantBid(title)) return null;
  const source = field(r.transactionSourcesPlatformText).slice(0, 70) || "全国公共资源交易平台";
  const province = provinceOf(field(r.provinceText).slice(0, 24));
  return { section: "招标商机", id: m[4]!, title, url: PORTAL + path, province, published, source, kind: classify(m[2]!, title + " " + field(r.informationTypeText)), keyword };
}

export function dedupeKey(n: PublicNotice): string {
  const location = n.section!=="招标商机" && n.title.length>=14 && !/^关于|通知|公示/.test(n.title) ? "" : n.province;
  return [location, n.published, n.kind, normalize(n.title)].join("|");
}

export const ccgpPath = /^https:\/\/www\.ccgp\.gov\.cn\/cggg\/(?:zygg|dfgg)\/[a-z]+\/\d{6}\/t\d{8}_(\d{6,12})\.htm$/;
export function canVerify(n: PublicNotice) {
  return n.section === "招标商机" && ((n.school && schoolLink(n.url)) || ccgpPath.test(n.url) || (n.url.startsWith(PORTAL + "/") && PATH.test(n.url.slice(PORTAL.length))));
}

export function detailURL(n: PublicNotice): string {
  if (ccgpPath.test(n.url) || (n.school && schoolLink(n.url))) return n.url;
  const path = n.url.slice(PORTAL.length);
  if (!n.url.startsWith(PORTAL + "/") || !PATH.test(path)) throw new Error("公告地址不在平台目录内");
  return PORTAL + path.replace("/html/a/", "/html/b/");
}

function plainLines(html: string): string[] {
  return html.replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style|noscript)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "")
    .replace(/<\/?(?:p|div|br|tr|li|section|h[1-6])\b[^>]*>/gi, "\n")
    .replace(/<\/(?:td|th)>/gi, " ").replace(/<[^>]{1,1800}>/g, "")
    .replace(/&(?:nbsp|ensp|emsp|#160|#x[aA]0);/gi, " ").replace(/&amp;/g, "&")
    .replace(/&#(x[\da-f]{1,6}|\d{1,7});/gi, (_, n: string) => {
      const cp = n[0]?.toLowerCase() === "x" ? parseInt(n.slice(1), 16) : Number(n);
      return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : " ";
    })
    .split(/\r?\n/).map(clean).filter(Boolean);
}
const ORDER = /^(?:\([一二三四五六七八九十\d]{1,3}\)|[一二三四五六七八九十\d]{1,3}[.、)])\s*/;
const ymd = (m: RegExpMatchArray) => [m[1], m[2]!.padStart(2,"0"),m[3]!.padStart(2,"0")].join("-");
const DATE = /(\d{4})[年./-]\s*(\d{1,2})[月./-]\s*(\d{1,2})日?(?:\s*(\d{1,2})\s*[:时点]\s*(\d{1,2}))?/;
function deadlineOf(lines: string[], published: string): string | null {
  const values = new Set<string>();
  for (const [i,line] of lines.entries()) {
    if (line.length > 165 || /获取|报名|售卖|质疑|下载|更正前|原截止/.test(line)) continue;
    const match = /^(?:提交|递交|上传|接收)?(?:投标|竞选|响应|报价|磋商|谈判|申请|投标响应)?(?:文件)?(?:提交|递交|上传)?截止(?:时间|日期)/.exec(line);
    if (!match) continue;
    const tail = line.slice(match[0].length);
    const stamp = tail.match(DATE) ?? (tail.length < 22 ? lines[i + 1]?.match(DATE) : null);
    if (!stamp) continue;
    const day = ymd(stamp);
    if (!dateOK(day) || day < published || +(stamp[4] ?? 0) > 23 || +(stamp[5] ?? 0) > 59) continue;
    values.add(day + (stamp[4] ? " " + stamp[4].padStart(2, "0") + ":" + stamp[5]!.padStart(2, "0") : ""));
  }
  return values.size === 1 ? [...values][0]! : null;
}

// 仅汇总标明币种单位的项目级金额。单价和规模仅作说明，不推算总额。
function disclosure(n:PublicNotice,lines:string[]):Pick<PublicDetail,"amount"|"amountBasis"|"scale"> {
  const entries=new Map<string,Set<number>>();
  const notes=new Set<string>();
  const stage=n.kind;
  for(const [i,l] of lines.entries()){
    const line=(l.endsWith(":")?l+(lines[i+1]||""):l).replace(/\s+/g,"");
    if(line.length>260 || /保证金|代理服务费|服务收费|报名费|每包|第[一二三四五六七八九\d]+包|包组\d/.test(line))continue;
    const rateNote=line.match(/^(?:生均|每生)(?:不超过|最高|不高于|控制在)[\d.]{1,8}元(?:\/(?:人|生|日|天)){0,2}$/);
    if(rateNote)notes.add(rateNote[0]);
    if(/^(?:[^。]{0,15}年级,)?学生约\d{2,5}人/.test(line))notes.add(line.match(/学生约\d{2,5}人/)![0]);
    if(/^(?:项目开展对象|项目规模|活动人数|参加人数|服务对象|参加对象|预计人数|参与人数|采购数量|服务人数|研学人数|服务规模|学生人数|服务内容)[:为]/.test(line)){
      const count=line.match(/(?:共计|合计|总计)(?:约)?[\d,]{1,7}人(?:次)?/)||line.match(/(?:学生|师生|约)?[\d,]{1,7}(?:人次|人|名学生|名师生|所学校|个班级)/);
      if(count)notes.add(count[0]);
    }
    const m=line.match(/^(?:本项目|本次|项目|采购项目|采购)?(中标\(成交\)金额|中标总金额|总中标金额|总成交金额|成交总金额|中标价|成交价|成交金额|中标金额|合同总?金额|总?预算(?:总?金额|价)?|最高限价|总投资(?:额)?|估算投资|投资估算)(?:\((?:人民币)?(万元|元|亿元)\))?[:为]?(?:约为|约|人民币|￥|¥|为)*([\d,]+(?:\.\d+)?)(亿元|万元|元)?(.*)$/);
    if(!m || (!m[2]&&!m[4]) || (m[2]&&m[4]&&m[2]!==m[4]))continue;
    const unit=m[4]||m[2], price=Number(m[3]!.replaceAll(",",""));
    if(!Number.isFinite(price)||price<=0)continue;
    const basis=/中标|成交/.test(m[1]!)?"成交价":/合同/.test(m[1]!)?"合同金额":/投资/.test(m[1]!)?"投资估算":/限价/.test(m[1]!)?"最高限价":"预算";
    const tail=m[5]||"";
    const rate=tail.match(/^(?:\/|每)(人次|人|生|名|天|次|套|年|团|日|课时|个)(?:\/(?:人|天|次|日))?/);
    if(rate){notes.add(basis+price+unit+rate[0]);continue;}
    if((tail&&!/^[,;。(、]/.test(tail))||/每[人名生]|单价|人均|人次|元\//.test(tail))continue;
    const v=Math.round(price*(unit==="亿元"?1e8:unit==="万元"?10000:1)*100)/100;
    if(v>=1e12)continue;
    if(!entries.has(basis))entries.set(basis,new Set());
    entries.get(basis)!.add(v);
  }
  const out:Pick<PublicDetail,"amount"|"amountBasis"|"scale">={};
  if(notes.size)out.scale=[...notes].slice(0,4).join(" · ");
  const order=stage==="中标成交"?["成交价"]:stage==="采购合同"?["合同金额"]:stage==="终止公告"?[]:["预算","最高限价","投资估算"];
  for(const k of order){
    const values=entries.get(k);
    if(!values)continue;
    if(values.size===1){out.amount=[...values][0]!;out.amountBasis=k;}
    else out.amountBasis="多项金额待核";
    break;
  }
  return out;
}

function budgetOf(lines: string[]): number | null {
  for (const line of lines) {
    const m = /^(?:项目|采购|项目采购)?(?:总)?预算(?:总?金额|价)?\s*(?:\(\s*(?:人民币)?(万元|元)\s*\))?\s*[: ]\s*(?:人民币|￥|¥)?\s*([\d,]+(?:\.\d+)?)\s*(万元|元)?(?:[ (，,。;、]|$)/.exec(line);
    if (!m || (!m[1] && !m[3]) || (m[1] && m[3] && m[1] !== m[3])) continue;
    const value = Number(m[2]!.replaceAll(",","")) * ((m[3] || m[1]) === "万元" ? 10000 : 1);
    if (Number.isFinite(value) && value > 0 && value < 1e12) return Math.round(value * 100) / 100;
  }
  return null;
}

// 只接受已匹配原文中有明确角色、字段和完整号码的采购联系栏，不扫描正文散落的数字。
const NOT_BUSINESS = /监督|投诉|热线|质疑|监管|举报|平台客服|技术咨询|售后|技术支持|服务台|运维|传真|供应商信息|中标人信息|成交人信息|其他补充|附件信息|代理服务收费|电子交易系统|咨询服务|开户银行/;
const PHONE = /^(?:(?:\+86|0086)[ -]?)?(?:1[3-9]\d{9}|(?:0\d{2,3}|\(0\d{2,3}\))[- ]?\d{7,8})(?:[-转]\d{1,6})?$/;
function businessContacts(lines: string[], allowPairedLocal=false) {
  const contacts: PublicContact[] = [];
  const buyers = new Set<string>();
  let role: PublicContact["role"] | null = null;
  let organization: string | null = null;
  let person: string | null = null;
  let limit = 0;
  for (const raw of lines) {
    const s = raw.replace(/名\s+称/g,"名称").replace(/电\s+话/g,"电话").replace(/地\s+址/g,"地址");
    if (/^传\s*真\s*:/.test(s)) continue;
    if (s.length > 160 || NOT_BUSINESS.test(s)) { role = null; continue; }
    const block = /^(采购人|采购单位|招标人|采购代理机构|招标代理机构|代理机构|项目联系(?:方式|人))(?:信息)?(?:\(如有\))?\s*[: ]?\s*$/.exec(s);
    if (block) {
      role = block[1]!.includes("代理") ? "agency" : block[1]!.startsWith("项目") ? "project" : "buyer";
      organization = person = null;
      limit = 9;
      continue;
    }
    if (--limit < 0) role = null;
    const who = /^(采购人|采购单位|招标人|采购代理机构|招标代理机构|代理机构|项目)(?=联系人|电话|联系方式|联系电话)/.exec(s)?.[1];
    if (who && (!role || who !== "项目")) {
      const nextRole = who === "项目" ? "project" : who.includes("代理") ? "agency" : "buyer";
      if (role !== nextRole) { organization = person = null; role = nextRole; }
      limit = 4;
    }
    const org = /^(采购人|采购单位|招标人|采购代理机构|招标代理机构|代理机构)?(?:名称)?\s*:\s*(.{2,80})$/.exec(s);
    if (org && (org[1] || s.startsWith("名称"))) {
      if (org[1]) { role = org[1].includes("代理") ? "agency" : "buyer"; limit = 6; person = null; }
      organization = org[2]!.trim();
      if (role === "buyer" && !/[*＊]|详见|待定/.test(organization)) buyers.add(organization);
      continue;
    }
    if (!role) continue;
    const row = who ? s.slice(who.length) : s;
    const name = /^联系人(?:\(询问\))?\s*[: ]\s*([\p{Script=Han}·]{2,9}(?:[、,][\p{Script=Han}·]{2,9})?)$/u.exec(row)?.[1];
    if (name && !/不公开|未公开|详见|暂无|未知|咨询/.test(name)) { person = name; continue; }
    if (/^(?:地址|邮编|电子邮箱|邮箱|项目联系人|采购项目联系人)/.test(row)) continue;
    const value = /^(?:电话|联系方式|联系电话)(?:\(询问\))?\s*[: ]\s*(.{7,82})$/.exec(row)?.[1];
    if (!value) { role = null; continue; }
    for (const item of value.split(/[,;、/]/)) {
      const named = item.trim().match(/^([\p{Script=Han}·]{1,4}(?:老师|女士|先生|主任|经理))\s*[: ]?\s*((?:\+86|0086|1|0|\(0).+)$/u);
      const number = (named ? named[2]! : item.trim()).replace(/-(?= \d)/, "");
      // 只保留项目电话行明确并列的第二个本地号码，不推定区号。
      const paired=allowPairedLocal && role==="project" && /^电话:\s*0\d{2,3}-\d{7,8}\s*、\s*[1-9]\d{7}$/.test(s) && /^[1-9]\d{7}$/.test(number);
      if (!PHONE.test(number)&&!paired) continue;
      const phone = number.replace(/[() ]/g, "");
      if (contacts.some(c => c.phone === phone && c.role === role)) continue;
      if (contacts.length < 8) contacts.push({ role, person: named?.[1] ?? person, organization, phone });
    }
  }
  return { buyer: buyers.size === 1 ? [...buyers][0]! : null, contacts };
}

export function unavailable(id: string, status: "unavailable" | "review" = "unavailable"): PublicDetail {
  return { id, status, buyer: null, project: null, deadline: null, budget: null, contacts: [] };
}

// 只认领标专节，严格区分领标、参会和递交响应。工作日条款保留原话，不推算节假日。
function procurementWindow(lines:string[],published:string,deadline:string|null):Pick<PublicDetail,"documentsUntil"|"documentsRule"> {
  const blocks=lines.map(s=>s.replace(/\s/g,"")).flatMap((s,i,a)=>{
    const heading=s.match(/^获取(?:招标|采购|磋商)文件(?:时间)?(.*)$/);
    if(!heading)return [];
    return [(heading[1]!+a.slice(i+1,i+4).join("")).slice(0,180).replace(/^[:]?时间:?|^:/,"")];
  });
  const dates=new Set<string>(),rules=new Set<string>();
  for(const text of blocks){
    const window=text.match(/^自(?:本)?(?:招标文件|采购文件|磋商文件|公告|本公告)(?:公告)?发布之日起[1-9一二三四五六七八九十]\d?个工作日/);
    if(window)rules.add(window[0]);
    const m=text.match(/^20\d\d年\d{1,2}月\d{1,2}日(?:至|到)(20\d\d)年(\d{1,2})月(\d{1,2})日,?每天上午\d{1,2}:\d\d至\d{1,2}:\d\d,?下午\d{1,2}:\d\d至(1\d|2[0-3]):([0-5]\d)(?=[(,。]|$)/);
    if(!m)continue;
    const date=ymd(m);
    const limit=date+" "+m[4]+":"+m[5];
    if(dateOK(date) && date>=published && (!deadline||limit<deadline))dates.add(limit);
  }
  if(dates.size===1)return {documentsUntil:[...dates][0]!};
  if(!dates.size&&rules.size===1)return {documentsRule:[...rules][0]!};
  return {};
}

// 仅对标题和发布日期已经核准的校方正文补充字段，排除页脚、监督和报名表中的示例。
function schoolDetails(n:PublicNotice, lines:string[]):PublicDetail {
  const end=lines.findIndex((l,i)=>i>0 && /^(?:上一篇|下一篇|返回顶部|网站导航|版权所有|办公室电话|Copyright|校长信箱|招生热线|友情链接|浏览本网|友情链接|网站标识码|承办单位:|网站服务电话|隐私声明)/i.test(l));
  const main=lines.slice(0,end<0?lines.length:end);
  const normalizeLines=main.map(l=>l.replace(/(?<=\d)\s+(?=[年月日时点分])/g,"")
    .replace(/^预算金额:\s*本项目预算金额为/,"预算金额:").replace(/文件接收截止时间/,"文件截止时间"));
  const info=businessContacts(normalizeLines);
  const contacts=info.contacts;
  const add=(role:PublicContact["role"],person:string,phone:string)=>{
    if(!PHONE.test(phone) && !/^[1-9]\d{7}$/.test(phone))return;
    if(contacts.length<8&&!contacts.some(c=>c.phone.replace(/[- ]/g,"")===phone.replace(/[- ]/g,""))) {
      contacts.push({role,person,phone,organization:role==="buyer"?info.buyer:null});
    }
  }
  const bid=n.kind==="招标采购";
  const grade=normalizeLines.slice(0,35).find(l=>/^(?:项目名称|项目概况|服务对象|采购需求|服务内容)[: ]/.test(l)&&/(?:初|高)[一二三]|[一二三四五六七八九]年级/.test(l))?.match(/(?:初|高)[一二三]|[一二三四五六七八九]年级/)?.[0];
  let signup:string|null=null;
  const explicit=new Set<string>();
  const direct=!/教育局|教育云|招标采购中心|招标投标|教育和体育局|交易中心|政府|自行采购/.test(n.source);
  for(const [i,s] of normalizeLines.entries()){
    if(!bid || s.length>310 || NOT_BUSINESS.test(s) || /传真|招生|入学咨询|校长|法定代表人|填报示例|表格示例|热线|咨询服务台/.test(s))continue;
    const prev=normalizeLines[i-1]||"";
    const next=normalizeLines[i+1]||"";
    const person=s.match(/(?:^|[。;])(?:本项目)?联系(?:人|老师):\s*([\p{Script=Han}·]{1,4}(?:老师|女士|先生|主任))\s*(?:[,; ]*(?:电话|联系电话|联系方式):?\s*)?([0-9-]{8,15})?$/u);
    if(direct && person && !NOT_BUSINESS.test(prev)){
      const phone=person[2]||next.match(/^(?:联系电话|电话|联系方式):\s*([0-9-]{8,15})$/)?.[1];
      if(phone)add("project",person[1]!,phone);
    }
    if(direct && /^(?:有疑问请咨询|项目咨询|咨询老师|项目联系人|联系电话|联系人|联系方式):$/.test(s)){
      for(const value of next.split(/[;、,]/)){
        const m=value.trim().match(/^([\p{Script=Han}·]{1,4}(?:老师|主任|女士|先生))\s*:?\s*([0-9-]{8,15})$/u);
        if(m)add("project",m[1]!,m[2]!);
      }
    }
    const consult=s.match(/^联系人:\s*([\p{Script=Han}·]{1,4}(?:老师|女士|先生|主任))\s*\(项目咨询\)\s*联系电话:\s*([\d-]{8,15})(?=\s*(?:邮箱[: ]|电子邮箱[: ]|$))/u);
    if(consult&&!NOT_BUSINESS.test(prev))add("project",consult[1]!,consult[2]!);
    // 公告同月且日期不早于发布日，才补上正文省略的年份。
    const short=s.match(/^(?:递交截止时间。)?(?:投标|响应)文件递交截止(?:时间)?[: ]*(\d\d?)月(\d\d?)日\s*(\d\d?):(\d\d)(?:\(北京时间\)|[。,;]|$)/);
    if(short){
      const date=n.published.slice(0,4)+"-"+short[1]!.padStart(2,"0")+"-"+short[2]!.padStart(2,"0");
      if(dateOK(date)&&date>=n.published&&date.slice(0,7)===n.published.slice(0,7)&&+short[3]!<24&&+short[4]!<60)explicit.add(date+" "+short[3]!.padStart(2,"0")+":"+short[4]);
    }
    const specified=s.match(/^采购人联系人:\s*([\p{Script=Han}·]{1,4}(?:老师|女士|主任|先生))\s*联系方式:\s*([0-9-]{8,15})(?=$|\(工作日)/u);
    if(specified)add("buyer",specified[1]!,specified[2]!);
    const teaching=s.match(/^联系人及联系电话:\s*(?:政教处|教务处)?([\p{Script=Han}·]{1,4}老师)\s*([0-9-]{8,15})$/u);
    if(direct&&teaching)add("project",teaching[1]!,teaching[2]!);
    if(s==="采购人联系方式:"){
      for(const value of normalizeLines.slice(i+1,i+5)){
        const m=value.match(/^([0-9-]{8,15})\s*([\p{Script=Han}·]{1,4}(?:老师|主任|女士|先生))$/u);
        if(!m)break;
        add("buyer",m[2]!,m[1]!);
      }
    }
    // 区分报名、参会资料提交和投标文件递交。活动日期、开标时间不推定为截止日期。
    const window=s.match(/^报名时间(?:为)?:\s*(20\d\d)年(\d\d?)月(\d\d?)日\s*\d{1,2}:\d\d\s*[-至—~]\s*(\d\d?):(\d\d)(?:[; ,。]|$)/);
    if(window&&dateOK(ymd(window))&&ymd(window)>=n.published&&Number(window[4])<24&&Number(window[5])<60)signup=ymd(window)+" "+window[4]!.padStart(2,"0")+":"+window[5];
    const a=s.match(/^(?:(?:材料提交时间|报名时间|报名截止时间|招标时间|报名截止|提交时间):\s*)?(?:请于)?(20\d\d)年\s*(\d\d?)月\s*(\d\d?)日\s*(上午|下午)?\s*(\d\d?)(?:点|时|:)(\d\d?)?分?/);
    if(!a)continue;
    const day=ymd(a);
    let h=Number(a[5]),m=Number(a[6]||0);
    if(a[4]==="下午"&&h<12)h+=12;
    if(!dateOK(day)||day<n.published||h>23||m>59)continue;
    const when=day+" "+String(h).padStart(2,"0")+":"+String(m).padStart(2,"0");
    if(/^(?:报名时间|报名截止)/.test(s)&&/前|截止|逾期/.test(s)||/与会人员信息表|参会回执|参会人员信息表/.test(s))signup=when;
    else if(/^材料提交时间:/.test(s)&&/前|截止/.test(s) || (/日前|分前|点前|\d前/.test(s)&&/标书|响应文件|投标文件/.test(s)&&/提交|递交|送交/.test(s))
        || (s.startsWith("招标时间:")&&/招标截止时间/.test(prev)))explicit.add(when);
  }
  const deadline=bid?(deadlineOf(normalizeLines,n.published)??(explicit.size===1?[...explicit][0]!:null)):null;
  return {...unavailable(n.id),...disclosure(n,normalizeLines),status:"verified",buyer:info.buyer||(direct?n.source:null),contacts,grade,
    ...(bid?procurementWindow(normalizeLines,n.published,deadline):{}),
    budget:bid?budgetOf(normalizeLines):null,deadline,signup:signup&&(!deadline||signup<deadline)?signup:null};
}

export function parsePublicDetail(n: PublicNotice, html: string): PublicDetail {
  if (!html || html.length > 1_500_000) return unavailable(n.id);
  // 校方公开文章页可能带有独立搜索框的校验文案。只读取无需验证已返回的文章，忽略页脚和搜索控件。
  if(n.school && schoolLink(n.url)) {
    const article=html.match(/<article\b[^>]*>[\s\S]*?<\/article>/i)?.[0];
    const head=html.match(/<head\b[^>]*>[\s\S]*?<\/head>/i)?.[0];
    if(article && head)html=head+article;
  }
  if (/频繁访问|请输入验证码|访问受限|安全验证|请求被阻断/.test(html)) return unavailable(n.id);
  if(n.school && schoolLink(n.url)){
    const head=plainLines(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]||"").join("");
    const metaTitle=plainLines(html.match(/<meta\s+name=["']ArticleTitle["']\s+content=["']([^"'<>]{1,360})["']/i)?.[1]||"").join("");
    const dates=html.match(/<meta\b[^>]*(?:PublishDate|ArticleDate|PubDate|publishdate|DateTime)[^>]*>/ig)??[];
    const mark=plainLines(html).slice(0,240).filter(s=>/发布日期|发布时间|发表时间|发文日期|信息时间|更新时间|日期\s*:/.test(s) ||
      (n.url.startsWith("https://bhsy.buaa.edu.cn/")&&/^作者:\s*20\d\d-/.test(s)) ||
      (n.url.startsWith("https://pjzx.csu.edu.cn/")&&/^时间:\s*20\d\d-/.test(s)));
    const stamp=[...dates,...mark].map(s=>s.match(DATE)).find(Boolean);
    if((!normalize(head).includes(normalize(n.title)) && normalize(metaTitle)!==normalize(n.title)) || !stamp || ymd(stamp)!==n.published)return unavailable(n.id,"review");
    const articleLines=plainLines(html);
    const pub=articleLines.findIndex(l=>/发布日期|发布时间|发表时间|发文日期|信息时间|日期\s*:/.test(l)&&l.match(DATE));
    return schoolDetails(n,articleLines.slice(Math.max(0,pub)).map(l=>l.replace(ORDER,"").trim()));
  }
  if (ccgpPath.test(n.url)) {
    const pos = html.indexOf("vF_detail_header");
    if (pos < 0) return unavailable(n.id, "review");
    html = html.slice(pos).replace(/<span[^>]*id=["']pubTime["'][^>]*>/i, "发布时间：")
      .split(/<!--\s*(?:footer|tail)|<(?:h\d|p)[^>]*>\s*相关公告/i)[0]!;
  }
  const text = plainLines(html);
  const header = text.slice(0, 9);
  const stamp = header.find(l => /^(?:发布时间|发布日期|公告时间)\s*:/.test(l) || (n.kind === "采购合同" && /^签署时间\s*:/.test(l)))?.match(DATE);
  if (!stamp || ymd(stamp) !== n.published || !header.some(l => normalize(l) === normalize(n.title))) {
    return unavailable(n.id, "review");
  }
  const lines = text.map(l => l.replace(ORDER,"").trim());
  const project = lines.map(l => /^(?:采购)?项目编号\s*:\s*(.{2,65})$/.exec(l)?.[1]).find(Boolean) ?? null;
  if (n.kind === "采购合同") {
    const buyer = lines.map((l, i) => /^采购人名称[: ]+(.{2,80})$/.exec(l)?.[1] ??
      (l === "采购人名称" && /^.{2,80}$/.test(lines[i+1] || "") ? lines[i+1] : null)).find(Boolean) ?? null;
    return { ...unavailable(n.id), ...disclosure(n,lines), status: "verified", buyer, project };
  }
  if (lines.length <= 5) return unavailable(n.id, "review");
  const { buyer, contacts } = businessContacts(lines);
  const tender = n.kind === "招标采购";
  const deadline=tender?deadlineOf(lines, n.published):null;
  return { id: n.id, ...disclosure(n,lines), status: "verified", buyer, project, contacts,
    ...(tender?procurementWindow(lines,n.published,deadline):{}),
    budget: tender || n.kind === "采购意向" ? budgetOf(lines) : null,
    deadline };
}


// 校级采购站公开的嵌入式附件。只允许原文中唯一且同日的本站 PDF 路径。
export const schoolPDF = /^https:\/\/zbcg\.buaa\.edu\.cn\/_mediafile\/zbcg_new\/20\d{2}\/\d\d\/\d\d\/[A-Za-z0-9_-]{4,64}\.vsb$/;
export function attachmentOf(n:PublicNotice, html:string) {
  if(!n.school || !n.url.startsWith("https://zbcg.buaa.edu.cn/") || !schoolLink(n.url) || n.kind!=="招标采购") return null;
  const entries=Array.from(html.matchAll(/<iframe\b[^>]{0,400}?\ssrc=["'](\/_mediafile\/zbcg_new\/[^"']{1,140})["']/gi));
  if(entries.length!==1) return null;
  const path=entries[0]![1]!;
  const url="https://zbcg.buaa.edu.cn"+path;
  return schoolPDF.test(url) && path.startsWith("/_mediafile/zbcg_new/"+n.published.replaceAll("-","/")+"/") ? url:null;
}
export function parseSchoolPDF(n:PublicNotice, base:PublicDetail, text:string) {
  if (base.status!=="verified" || !n.school || n.id!==base.id || !text || text.length>100000) return base;
  const lines=text.replace(/(名|地|电)[ \t]*[\r\n\f]+\s*(?=称[：:]|址[：:]|话[：:])/g,"$1").split(/[\n\r\f]+/).map(clean).filter(Boolean);
  if(!normalize(lines.slice(0,4).join("")).startsWith(normalize(n.title))) return base;
  const parts=lines.map(l=>l.replace(ORDER,"").trim()
    .replace(/([0-9])\s+(?=[年月日点时分])/g,"$1").replace(/(0\d{2,3})-\s+(?=\d{7,8})/g,"$1-")
    .replace(/^联系方式\s*:\s*[\p{Script=Han}·]{1,8},\s*电话\s*:?\s*/u,"联系方式:"));
  const pos=parts.findIndex(l=>/^采购人信息$/.test(l));
  const fields=pos<0 ? [] : parts.slice(pos,pos+40);
  // 仅合并明确标注的联系人姓名续行，避开监督和投诉号码。
  const section=fields.filter((l,i)=>!(i>0 && /^[\p{Script=Han}、,]{2,90}$/u.test(l) &&
    !/信息$|项目联系方式|监督|投诉|举报/.test(l) && fields.slice(Math.max(0,i-2),i).some(p=>p.startsWith("项目联系人:"))));
  // 过长且分行的多名项目联系人只保留项目角色，不把整串人名关联到某一个号码。
  const typed=section.map(l=>/^项目联系人:\s*[\p{Script=Han}·]{1,9}(?:[、,][\p{Script=Han}·]{1,9}){2,}[、,]?$/u.test(l) && !NOT_BUSINESS.test(l) ? "项目联系方式" : l);
  const info=businessContacts(typed,true);
  const deadline=deadlineOf(parts,n.published)??base.deadline;
  const project=parts.map(l=>l.match(/^项目编号\s*:\s*([A-Za-z0-9_-]{5,48})(?=\s|\(|$)/)?.[1]).find(Boolean);
  return {...base,buyer:info.buyer||base.buyer,contacts:info.contacts.length?info.contacts:base.contacts,
    ...procurementWindow(parts,n.published,deadline),
    project: project || base.project, budget:budgetOf(parts)??base.budget,deadline};
}
