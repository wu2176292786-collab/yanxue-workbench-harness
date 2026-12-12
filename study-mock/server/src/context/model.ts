/**
 * 企业业务上下文中心（Study Context Hub）V1 的领域模型与校验。
 * 契约：docs/context-hub/CONTRACT.md §1。
 *
 * - 金额一律整数分；「没有价格」不是 0：五种价格状态里只有 priced / free 有金额；
 * - 报价按版本追加，旧版本永不改写；
 * - 缺失的信息保持 null，不补默认值。
 */
import { randomUUID } from 'node:crypto';
import { HttpError } from '../errors.ts';
import { isIsoDate, parseDecimal, type ResourceCategory } from '../planning/model.ts';

export const bad = (message: string): never => { throw new HttpError(400, 'invalid_context', message); };
export const newId = (prefix: string) => `${prefix}_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
export const ID_RE = /^[A-Za-z0-9_-]{1,40}$/;
export const isObj = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

export const PRICE_STATES = ['priced', 'free', 'zero_unverified', 'pending_inquiry', 'missing'] as const;
export type PriceState = (typeof PRICE_STATES)[number];
export const PRICE_STATE_LABEL: Record<PriceState, string> = { priced: '有报价', free: '免费', zero_unverified: '写的是 0（未核实）', pending_inquiry: '待询价', missing: '缺价格' };

export const QUOTE_PRICE_SOURCES = ['reference', 'estimate', 'quote', 'confirmed', 'contract'] as const;
export type QuotePriceSource = (typeof QUOTE_PRICE_SOURCES)[number];

export const BILLING_UNITS = ['per_person', 'per_person_day', 'per_vehicle', 'per_vehicle_day', 'per_trip', 'per_table', 'per_room_night', 'per_session', 'per_set', 'per_day', 'per_item'] as const;
export type BillingUnit = (typeof BILLING_UNITS)[number];
export const BILLING_UNIT_LABEL: Record<BillingUnit, string> = {
  per_person: '按人', per_person_day: '按人天', per_vehicle: '按车', per_vehicle_day: '按车天', per_trip: '按趟', per_table: '按桌', per_room_night: '按间夜', per_session: '按场次', per_set: '按套', per_day: '按天', per_item: '按项',
};
export const AUDIENCES = ['student', 'teacher', 'group', 'any'] as const;
export type Audience = (typeof AUDIENCES)[number];
export const AUDIENCE_LABEL: Record<Audience, string> = { student: '学生价', teacher: '教师价', group: '团队价', any: '通用' };
export const SEASONS = ['any', 'peak', 'off'] as const;
export type Season = (typeof SEASONS)[number];
export const SEASON_LABEL: Record<Season, string> = { any: '不分', peak: '旺季', off: '淡季' };
export const SUPPLIER_STATUS = ['active', 'paused', 'blocked'] as const;
export type SupplierStatus = (typeof SUPPLIER_STATUS)[number];
export const SUPPLIER_STATUS_LABEL: Record<SupplierStatus, string> = { active: '合作中', paused: '暂停', blocked: '停用' };
export const AGE_GROUPS = ['primary', 'junior', 'senior', 'other'] as const;
export type AgeGroup = (typeof AGE_GROUPS)[number];
export const AGE_GROUP_LABEL: Record<AgeGroup, string> = { primary: '小学', junior: '初中', senior: '高中', other: '其他' };

export const BUILTIN_CATEGORIES: { key: string; label: string }[] = [
  { key: 'base', label: '研学基地' }, { key: 'transport', label: '交通用车' }, { key: 'lodging', label: '酒店住宿' },
  { key: 'catering', label: '餐饮服务' }, { key: 'course', label: '课程资源' }, { key: 'mentor', label: '研学导师' },
  { key: 'insurance', label: '保险服务' }, { key: 'materials', label: '物料印刷' }, { key: 'venue', label: '景区场馆' },
  { key: 'ground', label: '地接旅行社' }, { key: 'media', label: '摄影摄像' }, { key: 'other', label: '其他供应商' },
];
const BUILTIN_KEYS = new Set(BUILTIN_CATEGORIES.map((c) => c.key));

/** 企业库分类 → 策划 ResourceCategory（契约 §1.1）。 */
export function resourceCategoryOf(category: string): ResourceCategory {
  switch (category) {
    case 'base': case 'course': return 'base';
    case 'transport': return 'transport';
    case 'lodging': return 'lodging';
    case 'catering': return 'catering';
    case 'mentor': return 'mentor';
    case 'insurance': return 'insurance';
    case 'materials': return 'materials';
    default: return 'other';
  }
}

/**
 * 从地址里提取「省+市」作为所在地（展示和搜索用，不写回数据）。
 * 导入的供应商常常只填了详细地址、没填「所在地」——地址里明明写着「天津市…」，
 * 列表却显示「未填」。只认明确带「省/市/自治区」后缀或直辖市的写法，认不出就返回 null，
 * 宁可显示未填也不猜。
 */
const MUNICIPALITY = /^(北京市|天津市|上海市|重庆市)/;
const PROVINCE_CITY = /([一-龥]{2,10}(?:省|壮族自治区|回族自治区|维吾尔自治区|自治区))\s*([一-龥]{2,10}市)?/;
export const deriveRegion = (region: string | null | undefined, address: string | null | undefined): string | null => {
  if (region && region.trim()) return region.trim();
  const text = (address ?? '').trim();
  if (!text) return null;
  const municipality = MUNICIPALITY.exec(text);
  if (municipality) return municipality[1]!;
  const hit = PROVINCE_CITY.exec(text);
  if (hit) return hit[2] ? `${hit[1]}${hit[2]}` : hit[1]!;
  return null;
};

export const categoryLabel = (category: string) => BUILTIN_CATEGORIES.find((c) => c.key === category)?.label ?? category.replace(/^custom:/, '');

/**
 * 判重用的名称规范化（不改写库里的名称）：去首尾空白、全角连字符转半角、合并多余空白、汉字之间的空格去掉。
 * 表格里「阳光农场 」和「阳光－农场」不该被当成两家。
 */
export const normSupplierName = (name: string | null | undefined): string =>
  (name ?? '').trim().replace(/[－—–−]/g, '-').replace(/\s+/g, ' ').replace(/(?<=[一-龥])\s+(?=[一-龥])/g, '');

export interface Supplier {
  supplierId: string;
  name: string;
  category: string;
  region: string | null;
  status: SupplierStatus;
  contact: { person: string | null; phone: string | null; address: string | null };
  contactRedacted?: boolean;
  serviceRegions: string | null;
  qualifications: { name: string; validUntil: string | null; verified: 'unverified' | 'verified' | 'expired' }[];
  commercial: { payment: string | null; prepay: string | null; cancellation: string | null };
  /** 收款信息台账：只有企业成员能看，Agent 一律看不到（agentSupplier 抹掉）。 */
  registry: { taxId: string | null; bankName: string | null; bankAccount: string | null; legalPerson: string | null; otherCode: string | null };
  /** 这家供应商是干什么用的（用户表格里的「用途/别称」，例如「北京地接」「教官团队」），Agent 可读，用于理解供应商角色。 */
  purpose: string | null;
  discounts: string | null;
  history: string | null;
  note: string | null;
  revision: number;
  createdAt: number;
  updatedAt: number;
  source: { kind: 'manual' | 'import'; batchId: string | null };
}

export interface SupplierService {
  serviceId: string;
  supplierId: string;
  name: string;
  billingUnit: BillingUnit;
  capacity: number | null;
  capacityNote: string | null;
  durationMinutes: number | null;
  ageGroups: AgeGroup[];
  note: string | null;
  revision: number;
  createdAt: number;
  updatedAt: number;
}

export interface QuoteRevision {
  revision: number;
  priceState: PriceState;
  amountMinor: number | null;
  priceSource: QuotePriceSource;
  inquiredAt: string | null;
  validFrom: string | null;
  validUntil: string | null;
  status: 'pending' | 'confirmed';
  note: string | null;
  createdAt: number;
  createdBy: 'user' | 'import';
  batchId: string | null;
}

/** 存储形状（不含派生字段）。 */
export interface StoredQuote {
  quoteId: string;
  serviceId: string;
  supplierId: string;
  audience: Audience;
  season: Season;
  revisions: QuoteRevision[];
}
export interface SupplierQuote extends StoredQuote {
  current: QuoteRevision;
  expired: boolean;
}

export const LIMITS = { name: 80, text: 500, longText: 2000, qualifications: 20, policies: 50, tags: 20, tag: 20, customCategory: 20, revisions: 200 };

// ── 通用字段 ─────────────────────────────────────────────

export function optText(value: unknown, max: number, what: string): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number' && Number.isFinite(value)) value = String(value);
  if (typeof value !== 'string') return bad(`${what}需要是文字`);
  const text = value.trim();
  if (!text) return null;
  if (text.length > max) return bad(`${what}不能超过 ${max} 个字`);
  return text;
}
export const reqText = (value: unknown, max: number, what: string): string => optText(value, max, what) ?? bad(`${what}不能为空`);

export function oneOf<T extends string>(value: unknown, list: readonly T[], what: string, fallback?: T): T {
  if ((value === undefined || value === null || value === '') && fallback !== undefined) return fallback;
  if (typeof value === 'string' && (list as readonly string[]).includes(value)) return value as T;
  return bad(`${what}不正确，可选：${list.join(' / ')}`);
}

export function optDate(value: unknown, what: string): string | null {
  if (value === null || value === undefined || value === '') return null;
  return isIsoDate(value) ? value : bad(`${what}需要是 YYYY-MM-DD 格式的真实日期`);
}

export function optInt(value: unknown, what: string, max: number): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = typeof value === 'string' && /^\d{1,7}$/.test(value.trim()) ? Number(value.trim()) : value;
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 0 || n > max) return bad(`${what}需要是 0–${max} 的整数`);
  return n;
}

/** 分类：内置键、内置中文名，或 custom:<名称>。 */
export function normalizeCategory(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) return bad('类别不能为空');
  const text = value.trim();
  if (BUILTIN_KEYS.has(text)) return text;
  const byLabel = BUILTIN_CATEGORIES.find((c) => c.label === text);
  if (byLabel) return byLabel.key;
  const custom = text.startsWith('custom:') ? text.slice(7).trim() : null;
  if (custom === null) return bad(`类别「${text}」不是内置类别；自定义类别请写成 custom:名称`);
  if (!custom || custom.length > LIMITS.customCategory) return bad(`自定义类别名称需要 1–${LIMITS.customCategory} 个字`);
  return `custom:${custom}`;
}

// ── 供应商 ───────────────────────────────────────────────

export function normalizeSupplier(raw: Record<string, unknown>, existing: Supplier | null): Omit<Supplier, 'supplierId' | 'revision' | 'createdAt' | 'updatedAt' | 'source'> {
  const pick = (key: string, fallback: unknown) => (key in raw ? raw[key] : fallback);
  const contactIn = isObj(raw.contact) ? raw.contact : {};
  const commercialIn = isObj(raw.commercial) ? raw.commercial : {};
  const ec = existing?.contact ?? { person: null, phone: null, address: null };
  const em = existing?.commercial ?? { payment: null, prepay: null, cancellation: null };
  const registryIn = isObj(raw.registry) ? raw.registry : {};
  const er = existing?.registry ?? { taxId: null, bankName: null, bankAccount: null, legalPerson: null, otherCode: null };
  const quals = pick('qualifications', existing?.qualifications ?? []);
  if (!Array.isArray(quals)) return bad('资质需要是列表');
  if (quals.length > LIMITS.qualifications) return bad(`资质最多 ${LIMITS.qualifications} 条`);
  return {
    name: reqText(pick('name', existing?.name), LIMITS.name, '供应商名称'),
    category: normalizeCategory(pick('category', existing?.category)),
    region: optText(pick('region', existing?.region), 60, '所在地'),
    status: oneOf(pick('status', existing?.status), SUPPLIER_STATUS, '合作状态', 'active'),
    contact: {
      person: optText('person' in contactIn ? contactIn.person : ec.person, 40, '联系人'),
      phone: optText('phone' in contactIn ? contactIn.phone : ec.phone, 40, '电话'),
      address: optText('address' in contactIn ? contactIn.address : ec.address, 200, '地址'),
    },
    serviceRegions: optText(pick('serviceRegions', existing?.serviceRegions), 200, '服务区域'),
    qualifications: quals.map((q) => {
      if (!isObj(q)) return bad('资质格式不正确');
      return {
        name: reqText(q.name, 60, '资质名称'),
        validUntil: optDate(q.validUntil, '资质有效期'),
        verified: oneOf(q.verified, ['unverified', 'verified', 'expired'] as const, '资质核验状态', 'unverified'),
      };
    }),
    commercial: {
      payment: optText('payment' in commercialIn ? commercialIn.payment : em.payment, LIMITS.text, '付款方式'),
      prepay: optText('prepay' in commercialIn ? commercialIn.prepay : em.prepay, LIMITS.text, '预付要求'),
      cancellation: optText('cancellation' in commercialIn ? commercialIn.cancellation : em.cancellation, LIMITS.text, '取消政策'),
    },
    registry: {
      taxId: optText('taxId' in registryIn ? registryIn.taxId : er.taxId, 40, '税号/信用代码'),
      bankName: optText('bankName' in registryIn ? registryIn.bankName : er.bankName, 80, '开户银行'),
      bankAccount: optText('bankAccount' in registryIn ? registryIn.bankAccount : er.bankAccount, 40, '银行账号'),
      legalPerson: optText('legalPerson' in registryIn ? registryIn.legalPerson : er.legalPerson, 40, '法定代表人'),
      otherCode: optText('otherCode' in registryIn ? registryIn.otherCode : er.otherCode, 120, '其他编号'),
    },
    purpose: optText(pick('purpose', existing?.purpose), 80, '用途'),
    discounts: optText(pick('discounts', existing?.discounts), LIMITS.text, '优惠政策'),
    history: optText(pick('history', existing?.history), LIMITS.longText, '合作记录'),
    note: optText(pick('note', existing?.note), LIMITS.text, '备注'),
  };
}

/** Agent 看到的供应商：不含电话和地址。 */
export function agentSupplier<T extends Supplier>(supplier: T): T {
  return {
    ...supplier,
    contact: { person: supplier.contact.person, phone: null, address: null },
    registry: { taxId: null, bankName: null, bankAccount: null, legalPerson: null, otherCode: null },
    contactRedacted: true,
  };
}

// ── 服务 ─────────────────────────────────────────────────

export function normalizeService(raw: Record<string, unknown>, existing: SupplierService | null): Pick<SupplierService, 'name' | 'billingUnit' | 'capacity' | 'capacityNote' | 'durationMinutes' | 'ageGroups' | 'note'> {
  const pick = (key: string, fallback: unknown) => (key in raw ? raw[key] : fallback);
  const ages = pick('ageGroups', existing?.ageGroups ?? []);
  if (!Array.isArray(ages)) return bad('适用学段需要是列表');
  return {
    name: reqText(pick('name', existing?.name), LIMITS.name, '服务名称'),
    billingUnit: oneOf(pick('billingUnit', existing?.billingUnit), BILLING_UNITS, '计价单位', 'per_item'),
    capacity: optInt(pick('capacity', existing?.capacity), '接待上限', 1_000_000),
    capacityNote: optText(pick('capacityNote', existing?.capacityNote), 80, '接待说明'),
    durationMinutes: optInt(pick('durationMinutes', existing?.durationMinutes), '时长（分钟）', 60 * 24 * 60),
    ageGroups: [...new Set(ages.map((a) => oneOf(a, AGE_GROUPS, '适用学段')))],
    note: optText(pick('note', existing?.note), LIMITS.text, '备注'),
  };
}

// ── 价格 ─────────────────────────────────────────────────

/**
 * 解析一个价格单元格（导入用，也接受接口里的元字符串）。
 * 「免费」→ free；数字 >0 → priced；0 → zero_unverified；「待询价/询价中/面议」→ pending_inquiry；空 → missing；其它 → 看不懂。
 * 表格里常见的写法（1.5 万、1200 左右、1200元／人、小数位多了）照常识别，但会带回一句提醒（note）。
 */
export function parsePriceText(input: unknown): { priceState: PriceState; amountMinor: number | null; note?: string } | { error: string } {
  if (input === null || input === undefined) return { priceState: 'missing', amountMinor: null };
  const text = String(input).trim();
  if (!text) return { priceState: 'missing', amountMinor: null };
  if (/^(免费|免單|免单|0元免费|free)$/i.test(text)) return { priceState: 'free', amountMinor: 0 };
  if (/^(待询价|询价中|待报价|待定价)$/.test(text)) return { priceState: 'pending_inquiry', amountMinor: null };
  if (/^(面议|电询|详询|面洽)$/.test(text)) return { priceState: 'pending_inquiry', amountMinor: null, note: `「${text}」按「待询价」导入` };
  if (/^\d+(?:\.\d+)?\s*[-~～至到—]\s*\d+(?:\.\d+)?\s*(元|块)?$/.test(text)) return { error: '是一个价格区间，请只填一个数字（用哪个价由你定）' };
  const notes: string[] = [];
  let cleaned = text.replace(/[，,]/g, '').replace(/^[¥￥]\s*/, '').trim();
  const approx = /^(?:约|大约|大概)\s*(.+)$/.exec(cleaned) ?? /^(.+?)\s*(?:左右|上下|许)$/.exec(cleaned);
  if (approx) { cleaned = approx[1]!.trim(); notes.push('只是大概数'); }
  cleaned = cleaned.replace(/\s*(元|块)?(?:\s*[\/／][^\d]*)?$/, '').trim();
  const wan = /^(\d{1,9}(?:\.\d{1,4})?)\s*万$/.exec(cleaned);
  if (wan) { cleaned = (Number(wan[1]) * 10_000).toFixed(2); notes.push('按「万」换算'); }
  if (!/^\d{1,12}(?:\.\d+)?$/.test(cleaned)) return { error: '价格看不懂' };
  const fraction = cleaned.split('.')[1] ?? '';
  if (fraction.length > 2) {
    cleaned = (Math.round(Number(cleaned) * 100) / 100).toFixed(2);
    notes.push('小数超过两位，已四舍五入');
  }
  let minor: number;
  try { minor = parseDecimal(cleaned, 2, '价格'); } catch (error) { return { error: error instanceof Error ? error.message : '价格看不懂' }; }
  const note = notes.length ? `「${text}」${notes.join('，')}，按 ${cleaned} 元导入` : undefined;
  if (minor === 0) return { priceState: 'zero_unverified', amountMinor: 0, ...(note ? { note } : {}) };
  return { priceState: 'priced', amountMinor: minor, ...(note ? { note } : {}) };
}

/** 接口里的价格输入：{ priceState?, amount? }。 */
export function priceFromBody(body: Record<string, unknown>): { priceState: PriceState; amountMinor: number | null } {
  const state = body.priceState;
  const amount = body.amount;
  if (state === undefined || state === null || state === '') {
    const parsed = parsePriceText(amount);
    if ('error' in parsed) return bad(`价格看不懂：${String(amount)}`);
    return parsed;
  }
  const priceState = oneOf(state, PRICE_STATES, '价格状态');
  if (priceState === 'priced') {
    const parsed = parsePriceText(amount);
    if ('error' in parsed || parsed.priceState !== 'priced') return bad('有报价时需要填大于 0 的金额（元）');
    return parsed;
  }
  if (priceState === 'free') return { priceState, amountMinor: 0 };
  if (priceState === 'zero_unverified') return { priceState, amountMinor: 0 };
  return { priceState, amountMinor: null };
}

export function newQuoteRevision(
  body: Record<string, unknown>, revision: number, createdBy: QuoteRevision['createdBy'], batchId: string | null, now: number,
): QuoteRevision {
  const price = priceFromBody(body);
  const validFrom = optDate(body.validFrom, '有效期开始');
  const validUntil = optDate(body.validUntil, '有效期');
  if (validFrom && validUntil && validUntil < validFrom) return bad('有效期结束早于开始');
  return {
    revision,
    priceState: price.priceState,
    amountMinor: price.amountMinor,
    priceSource: oneOf(body.priceSource, QUOTE_PRICE_SOURCES, '价格来源', 'quote'),
    inquiredAt: optDate(body.inquiredAt, '询价日期'),
    validFrom,
    validUntil,
    status: 'pending',
    note: optText(body.note, LIMITS.text, '备注'),
    createdAt: now,
    createdBy,
    batchId,
  };
}

export const beijingDay = (now: number) => new Date(now + 8 * 3_600_000).toISOString().slice(0, 10);

export function quoteView(quote: StoredQuote, today: string): SupplierQuote {
  const current = quote.revisions[quote.revisions.length - 1]!;
  return { ...quote, current, expired: current.validUntil !== null && current.validUntil < today };
}

/** 进入预算单价的只有 priced / free。 */
export const budgetable = (rev: Pick<QuoteRevision, 'priceState'>) => rev.priceState === 'priced' || rev.priceState === 'free';

// ── 企业经营档案 ─────────────────────────────────────────

export interface EnterpriseProfile {
  revision: number;
  updatedAt: number | null;
  companyName: string | null;
  businessScope: string | null;
  serviceRegions: string | null;
  strengths: string | null;
  qualifications: string | null;
  brand: { colors: string | null; fonts: string | null; logoNote: string | null };
  serviceStandards: string | null;
  marginTargetPercent: number | null;
  quoteRules: string | null;
  docFormatRules: string | null;
  policies: { policyId: string; title: string; content: string; kind: 'preference' | 'hard_rule'; source: string | null; version: string | null; verifiedAt: string | null }[];
}

export const PROFILE_NOTICE = '利润目标是经营偏好，不能覆盖安全、合同、法规与平台规则。';

export const emptyProfile = (): EnterpriseProfile => ({
  revision: 0, updatedAt: null, companyName: null, businessScope: null, serviceRegions: null, strengths: null, qualifications: null,
  brand: { colors: null, fonts: null, logoNote: null }, serviceStandards: null, marginTargetPercent: null, quoteRules: null, docFormatRules: null, policies: [],
});

/** 档案里计入「已填」的字段（概览卡片用）。 */
export const PROFILE_FIELDS = ['companyName', 'businessScope', 'serviceRegions', 'strengths', 'qualifications', 'brand', 'serviceStandards', 'marginTargetPercent', 'quoteRules', 'docFormatRules', 'policies'] as const;

export function profileFilled(profile: EnterpriseProfile): number {
  return PROFILE_FIELDS.filter((key) => {
    const value = profile[key];
    if (key === 'brand') return Object.values(profile.brand).some((v) => v !== null);
    if (key === 'policies') return profile.policies.length > 0;
    return value !== null;
  }).length;
}

export function normalizeProfile(raw: Record<string, unknown>, existing: EnterpriseProfile): Omit<EnterpriseProfile, 'revision' | 'updatedAt'> {
  const pick = (key: keyof EnterpriseProfile) => (key in raw ? raw[key] : existing[key]);
  const brandIn = isObj(raw.brand) ? raw.brand : {};
  const margin = pick('marginTargetPercent');
  let marginTargetPercent: number | null = null;
  if (margin !== null && margin !== undefined && margin !== '') {
    const n = typeof margin === 'string' ? Number(margin) : margin;
    if (typeof n !== 'number' || !Number.isFinite(n) || n < 0 || n > 90) return bad('利润目标需要是 0–90 之间的百分比');
    marginTargetPercent = Math.round(n * 10) / 10;
  }
  const policies = pick('policies');
  if (!Array.isArray(policies)) return bad('规则列表格式不正确');
  if (policies.length > LIMITS.policies) return bad(`规则最多 ${LIMITS.policies} 条`);
  return {
    companyName: optText(pick('companyName'), LIMITS.name, '企业名称'),
    businessScope: optText(pick('businessScope'), LIMITS.longText, '业务范围'),
    serviceRegions: optText(pick('serviceRegions'), LIMITS.text, '服务区域'),
    strengths: optText(pick('strengths'), LIMITS.longText, '优势'),
    qualifications: optText(pick('qualifications'), LIMITS.longText, '资质'),
    brand: {
      colors: optText('colors' in brandIn ? brandIn.colors : existing.brand.colors, 200, '品牌色'),
      fonts: optText('fonts' in brandIn ? brandIn.fonts : existing.brand.fonts, 200, '品牌字体'),
      logoNote: optText('logoNote' in brandIn ? brandIn.logoNote : existing.brand.logoNote, 300, 'Logo 说明'),
    },
    serviceStandards: optText(pick('serviceStandards'), LIMITS.longText, '服务标准'),
    marginTargetPercent,
    quoteRules: optText(pick('quoteRules'), LIMITS.longText, '报价规则'),
    docFormatRules: optText(pick('docFormatRules'), LIMITS.longText, '文档格式规则'),
    policies: policies.map((p) => {
      if (!isObj(p)) return bad('规则格式不正确');
      const id = typeof p.policyId === 'string' && ID_RE.test(p.policyId) ? p.policyId : newId('pl');
      return {
        policyId: id,
        title: reqText(p.title, 80, '规则标题'),
        content: reqText(p.content, LIMITS.longText, '规则内容'),
        kind: oneOf(p.kind, ['preference', 'hard_rule'] as const, '规则类型', 'preference'),
        source: optText(p.source, 200, '规则来源'),
        version: optText(p.version, 40, '规则版本'),
        verifiedAt: optDate(p.verifiedAt, '核实日期'),
      };
    }),
  };
}
