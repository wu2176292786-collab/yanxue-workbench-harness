/**
 * 联系方式明文提取与桩详情识别（纯函数，不连库、不发请求）。
 *
 * 依据（2026-12-16 付费 API 实测）：
 * - 剑鱼列表「摘要」是正文开头的定长截断，电话偶尔落在截断窗口内（实测命中
 *   手机号 15910978355）；列表数据入库时提取是零成本收益。
 * - 详情正文分为两种形态：代理机构/企业自发公告是完整全文（内含明文电话）；
 *   政采/合同/信用信息类只有「所属地区 + 点击查看公告来源 + 标题」一行桩文本，
 *   没有任何实质内容——桩详情不应消耗用户积分。
 *
 * 与 official-contacts.ts 的分工：那边是「官方公告页内按角色栏位严格取号」，
 * 宁可 missing 不错拼；这里是「已购/已有文本里宽松捞号」，只做提示线索，
 * 标注来源，不与核验结果混同。
 */

/** 手机号（1[3-9] 开头 11 位）或座机（0 开头区号 + 7-8 位，可带分机）。 */
const MOBILE = /(?<!\d)1[3-9]\d{9}(?!\d)/g;
const LANDLINE = /(?<![\d(])(?:\(?0\d{2,3}\)?[-—]?\d{7,8})(?:[-转]\d{1,6})?(?!\d)/g;
// 无区号的本地 7-8 位号码：真实公告里「联系电话：3834622」这种很常见（实测柳州六中）。
// 为避免误抓日期/编号，只认紧跟在电话关键词后的数字。
const BARE_LOCAL = /(?:电话|热线|联系方式|联系人|致电|报名)[：:\s]*[^\d\n]{0,20}?(?<!\d)(\d{7,8})(?!\d)/g;
const EMAIL = /[\w.+-]+@[\w-]+\.(?:com|cn|net|org|edu|gov|com\.cn|net\.cn|org\.cn)\b/gi;

/** 脱敏占位或无关热线的行直接跳过，避免把「请前往官网查看」的上下文号码当线索。 */
const SKIP_LINE = /请前往剑鱼标讯官网查看|\*{3,}|技术支持|客服|热线|投诉|举报|监督|售后|平台服务|网站维护|系统运维/;

export interface ExtractedContacts {
  phones: string[];
  emails: string[];
}

const CAP = { phones: 6, emails: 4 };

/** 从任意文本里宽松提取电话/邮箱。无命中返回 null。 */
export function extractContactsText(text: string | null | undefined): ExtractedContacts | null {
  if (!text) return null;
  const phones = new Set<string>();
  const emails = new Set<string>();
  for (const rawLine of text.split("\n")) {
    const line = rawLine.trim();
    if (!line || SKIP_LINE.test(line)) continue;
    for (const m of line.matchAll(MOBILE)) phones.add(m[0]);
    for (const m of line.matchAll(LANDLINE)) phones.add(m[0]);
    for (const m of line.matchAll(BARE_LOCAL)) if (m[1]) phones.add(m[1]);
    for (const m of line.matchAll(EMAIL)) emails.add(m[0].toLowerCase());
    if (phones.size >= CAP.phones && emails.size >= CAP.emails) break;
  }
  const out: ExtractedContacts = {
    phones: [...phones].slice(0, CAP.phones),
    emails: [...emails].slice(0, CAP.emails),
  };
  return out.phones.length + out.emails.length > 0 ? out : null;
}

/**
 * 桩详情判定：剑鱼对政采/合同/信用信息类公告的付费详情只返回一行
 * 「所属地区…点击查看公告来源…标题」，没有正文。特征：
 *   1) 全文很短（实测桩 53~786 字节；完整公告正文通常数千字节）；
 *   2) 含「点击查看公告来源」指针；
 *   3) 全文没有任何 7 位以上的连续数字（真公告几乎必有日期/编号/电话）。
 * 三条同时成立才判桩，宁可漏判不误判——误判的代价是白送一次积分。
 */
export function isStubDetail(contentText: string | null | undefined): boolean {
  if (!contentText) return false;
  const text = contentText.trim();
  if (text.length === 0 || text.length >= 800) return false;
  if (!/点击查看公告来源|查看公告来源/.test(text)) return false;
  if (/\d{7}/.test(text.replace(/[()\-—\s]/g, ""))) return false;
  return true;
}
