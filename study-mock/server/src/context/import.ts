/**
 * 供应商 Excel / CSV 导入（契约 §2.2）：解析 → 表头自动映射 → 逐行校验 → 重复检测 → 预览；
 * 用户确认后提交（按 batchId 幂等）。这里只放纯函数，读写存储在 routes.ts。
 */
import { isIsoDate } from '../planning/model.ts';
import {
  AGE_GROUP_LABEL, BILLING_UNIT_LABEL, BUILTIN_CATEGORIES, SEASON_LABEL, SUPPLIER_STATUS_LABEL,
  parsePriceText, type AgeGroup, type Audience, type BillingUnit, type PriceState, type QuotePriceSource, type Season, type SupplierStatus,
} from './model.ts';
import { csvLine, excelSerialDate, type Sheet, type SheetRow } from './xlsx.ts';

export const TEMPLATE_COLUMNS = [
  '供应商名称*', '类别*', '所在地', '合作状态', '联系人', '电话', '地址', '服务区域', '用途/别称', '服务名称', '计价单位', '学生价', '教师价', '团队价', '通用价', '淡旺季',
  '接待上限', '时长(分钟)', '适用学段', '价格来源', '询价日期', '有效期至', '优惠政策', '付款方式', '预付要求', '取消政策', '资质', '资质有效期', '税号/信用代码', '开户银行', '银行账号', '法定代表人', '其他编号', '备注',
] as const;

export const FIELD_KEYS = [
  'supplierName', 'category', 'region', 'status', 'contactPerson', 'phone', 'address', 'serviceRegions', 'servicePurpose', 'serviceName', 'billingUnit', 'priceStudent', 'priceTeacher', 'priceGroup', 'priceAny', 'season',
  'capacity', 'duration', 'ageGroups', 'priceSource', 'inquiredAt', 'validUntil', 'discounts', 'payment', 'prepay', 'cancellation', 'qualification', 'qualificationValidUntil', 'taxId', 'bankName', 'bankAccount', 'legalPerson', 'otherCode', 'note',
] as const;
export type FieldKey = (typeof FIELD_KEYS)[number];

export const FIELD_LABEL: Record<FieldKey, string> = Object.fromEntries(FIELD_KEYS.map((key, i) => [key, TEMPLATE_COLUMNS[i]!.replace('*', '')])) as Record<FieldKey, string>;

/** 表头别名（比较前去掉空格、星号、括号）。 */
const ALIASES: Record<FieldKey, string[]> = {
  supplierName: ['供应商名称', '供应商', '单位名称', '名称', '合作单位', '供应商名'],
  category: ['类别', '分类', '供应商类别', '类型'],
  region: ['所在地', '地区', '城市', '所在城市', '区域'],
  status: ['合作状态', '状态'],
  contactPerson: ['联系人', '对接人', '负责人'],
  phone: ['电话', '联系电话', '手机', '手机号', '联系方式', '联系人/电话', '联系人电话', '电话/联系人', '联系人及电话'],
  address: ['地址', '详细地址', '联系地址'],
  serviceRegions: ['服务区域', '服务范围', '覆盖区域'],
  servicePurpose: ['用途/别称', '用途', '别称', '用途别称', '供应商用途'],
  serviceName: ['服务名称', '服务', '项目名称', '产品名称', '服务项目', '课程名称'],
  billingUnit: ['计价单位', '单位', '计价方式'],
  priceStudent: ['学生价', '学生单价', '学生价格', '学生价元'],
  priceTeacher: ['教师价', '教师单价', '老师价', '教师价格', '教师价元'],
  priceGroup: ['团队价', '团体价', '团队单价', '团队价格', '团队价元'],
  priceAny: ['通用价', '通用', '统一价', '一口价', '价格', '单价', '报价', '价格元'],
  season: ['淡旺季', '季节', '旺季淡季'],
  capacity: ['接待上限', '容量', '最大接待量', '接待人数', '承接人数'],
  duration: ['时长分钟', '时长', '活动时长', '课程时长'],
  ageGroups: ['适用学段', '学段', '适用年级', '适用对象'],
  priceSource: ['价格来源', '报价来源', '来源'],
  inquiredAt: ['询价日期', '询价时间', '报价日期'],
  validUntil: ['有效期至', '有效期', '报价有效期', '截止日期'],
  discounts: ['优惠政策', '优惠', '教师免票', '团体优惠'],
  payment: ['付款方式', '结算方式', '付款'],
  prepay: ['预付要求', '预付', '定金', '预付款', '定金要求', '预付比例'],
  cancellation: ['取消政策', '退改政策', '取消'],
  qualification: ['资质', '资质证照', '证照'],
  qualificationValidUntil: ['资质有效期', '证照有效期'],
  taxId: ['税号/信用代码', '税号', '信用代码', '统一社会信用代码', '纳税人识别号'],
  bankName: ['开户银行', '开户行', '银行'],
  bankAccount: ['银行账号', '账号', '银行账户', '收款账号', '银行卡号'],
  legalPerson: ['法定代表人', '法人', '法人代表'],
  otherCode: ['其他编号', '其他编码', '基本存款账户编号', '存款账户编号'],
  note: ['备注', '说明', '其他'],
};

const normHeader = (text: string) => text.replace(/[\s*＊()（）:：\[\]【】]/g, '').toLowerCase();

export function guessMapping(columns: string[]): Record<string, FieldKey | null> {
  const mapping: Record<string, FieldKey | null> = {};
  const used = new Set<FieldKey>();
  for (const column of columns) {
    const h = normHeader(column);
    let found: FieldKey | null = null;
    for (const key of FIELD_KEYS) {
      if (used.has(key)) continue;
      if (ALIASES[key].some((alias) => normHeader(alias) === h)) { found = key; break; }
    }
    mapping[column] = found;
    if (found) used.add(found);
  }
  return mapping;
}

export interface ParsedPrice { audience: Audience; priceState: PriceState; amountMinor: number | null; column: string }
export interface ParsedRow {
  supplierName: string | null;
  category: string | null;
  region: string | null;
  status: SupplierStatus;
  contactPerson: string | null;
  phone: string | null;
  address: string | null;
  serviceRegions: string | null;
  servicePurpose: string | null;
  serviceName: string | null;
  billingUnit: BillingUnit | null;
  prices: ParsedPrice[];
  season: Season;
  capacity: number | null;
  capacityNote: string | null;
  durationMinutes: number | null;
  ageGroups: AgeGroup[];
  priceSource: QuotePriceSource;
  inquiredAt: string | null;
  validUntil: string | null;
  discounts: string | null;
  payment: string | null;
  prepay: string | null;
  cancellation: string | null;
  qualification: string | null;
  qualificationValidUntil: string | null;
  taxId: string | null;
  bankName: string | null;
  bankAccount: string | null;
  legalPerson: string | null;
  otherCode: string | null;
  note: string | null;
}

export interface ImportIssue { level: 'error' | 'warning'; field: string; message: string }
export interface ImportDuplicate { kind: 'supplier' | 'service' | 'quote'; supplierId: string; serviceId?: string; quoteId?: string; confirmed: boolean }
export interface ImportRow {
  rowNo: number;
  raw: Record<string, string>;
  /** 是公式的列（表头原文）；校验时据此提示「只读取了表里保存的结果」。 */
  formulaColumns: string[];
  parsed: ParsedRow | null;
  issues: ImportIssue[];
  duplicate: ImportDuplicate | null;
  decision: 'create' | 'update' | 'skip';
  /** 用户在 PATCH 里明确选过的决定（重新校验时保留）。 */
  userDecision?: 'create' | 'update' | 'skip';
  result?: { outcome: 'created' | 'updated' | 'skipped' | 'failed'; message?: string; supplierId?: string; serviceId?: string; quoteIds?: string[] };
}
export interface ImportSummary { total: number; valid: number; warnings: number; errors: number; duplicates: number; created: number; updated: number; skipped: number; failed: number }
/** 表头定下来之后记下是谁、在什么时候定的，以及给用户的话。 */
export interface ImportProposal {
  /** 表头所在的行号（Excel 行号，从 1 开始）。 */
  headerRow: number;
  /** 给用户的话：哪些列没有导入、为什么。 */
  notes: string[];
  proposedAt: number;
  by: 'agent' | 'user';
}
export interface ImportBatch {
  batchId: string;
  fileName: string;
  fileSize: number;
  sheetName: string | null;
  status: 'previewed' | 'committed' | 'failed';
  operator: 'user';
  createdAt: number;
  committedAt: number | null;
  columns: string[];
  mapping: Record<string, string | null>;
  rows: ImportRow[];
  summary: ImportSummary;
  /** 系统没认出必填列时保留的原表，等 Agent 或用户指定表头行；必填列都对应上之后删除。 */
  sheet?: { rows: SheetRow[] };
  /** 最近一次生效的表头建议。 */
  proposal?: ImportProposal;
  replayed?: boolean;
}

export const MAX_ROWS = 2000;
export const EXAMPLE_MARK = '示例，导入时会跳过';

/**
 * 把表格变成导入行：表头是指定的那一行（不指定就是第一行非空行）；表头之前的行、之后的空行和模板示例行都跳过。
 * 表头行里空的格子叫「第N列」，重名的加 (2)。
 */
export function sheetToRows(sheet: Sheet, headerRowNo?: number): { columns: string[]; rows: ImportRow[]; headerRow: number } | { error: string } {
  const nonEmpty = sheet.rows.filter((r) => r.cells.some((c) => c.trim() !== ''));
  const header = headerRowNo === undefined ? nonEmpty[0] : nonEmpty.find((r) => r.rowNo === headerRowNo);
  if (!header) return { error: headerRowNo === undefined ? '表格是空的，没有找到表头' : `第 ${headerRowNo} 行是空行，不能作为表头` };
  const columns: string[] = [];
  const seen = new Map<string, number>();
  header.cells.forEach((cell, i) => {
    let name = cell.trim() || `第${i + 1}列`;
    const n = seen.get(name) ?? 0;
    seen.set(name, n + 1);
    if (n > 0) name = `${name}(${n + 1})`;
    columns.push(name);
  });
  const rows: ImportRow[] = [];
  for (const r of nonEmpty) {
    if (r.rowNo <= header.rowNo) continue;
    if (r.cells.some((c) => c.includes(EXAMPLE_MARK))) continue;
    const raw: Record<string, string> = {};
    columns.forEach((column, i) => { raw[column] = (r.cells[i] ?? '').trim(); });
    rows.push({ rowNo: r.rowNo, raw, formulaColumns: r.formulas.map((i) => columns[i]).filter((c): c is string => Boolean(c)), parsed: null, issues: [], duplicate: null, decision: 'create' });
  }
  if (rows.length > MAX_ROWS) return { error: `一次最多导入 ${MAX_ROWS} 行，这个文件有 ${rows.length} 行。请拆成几个文件分批导入` };
  return { columns, rows, headerRow: header.rowNo };
}

/** 列下标 → Excel 列字母（0 → A，25 → Z，26 → AA）。 */
export function columnLetter(index: number): string {
  return index < 26 ? String.fromCharCode(65 + index) : columnLetter(Math.floor(index / 26) - 1) + String.fromCharCode(65 + (index % 26));
}
/** Excel 列字母 → 列下标；不是 A–ZZ 的返回 -1。 */
export function columnIndex(letter: string): number {
  if (!/^[A-Z]{1,2}$/.test(letter)) return -1;
  let n = 0;
  for (const ch of letter) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

/**
 * 「表头在第几行、每一列导入哪个字段」的建议（Agent 或用户给的）→ 新的列、行和映射。
 * mapping 的键是列字母，值是字段键或 null（不导入）；没给 mapping 时按表头自动对应。
 * 不合规则返回一句人话，由调用方转成 400。
 */
export function proposeTable(
  sheet: Sheet, headerRowNo: number, mapping: Record<string, string | null> | null,
): { columns: string[]; rows: ImportRow[]; mapping: Record<string, string | null>; headerRow: number } | { error: string } {
  const table = sheetToRows(sheet, headerRowNo);
  if ('error' in table) return table;
  const result: Record<string, string | null> = {};
  if (mapping === null) {
    Object.assign(result, guessMapping(table.columns));
    return { ...table, mapping: result };
  }
  const used = new Map<string, string>();
  for (const [letter, key] of Object.entries(mapping)) {
    const column = table.columns[columnIndex(letter)];
    if (column === undefined) return { error: `第 ${headerRowNo} 行只有 ${table.columns.length} 列，没有「${letter}」列` };
    if (key !== null && !(FIELD_KEYS as readonly string[]).includes(key)) return { error: `没有「${key}」这个字段` };
    if (key !== null && used.has(key)) return { error: `「${FIELD_LABEL[key as FieldKey]}」不能对应两列（${used.get(key)} 和 ${letter}）` };
    if (key !== null) used.set(key, letter);
    result[column] = key;
  }
  // 建议里没提到的列一律不导入——不替用户猜。
  for (const column of table.columns) if (!(column in result)) result[column] = null;
  return { ...table, mapping: result };
}

/** 必填列是不是都对应上了。 */
export const mappingComplete = (mapping: Record<string, string | null>): boolean =>
  Object.values(mapping).includes('supplierName') && Object.values(mapping).includes('category');

/**
 * 给 Agent 看的单元格：连续 4 位以上的数字、10 位以上的字母数字编号一律隐去，长文本只留开头 8 个字。
 * 判断表头和列的含义够用，但电话、账号、税号、详细地址不会整段交给模型。
 */
export function maskCell(text: string): string {
  const masked = text.replace(/\d{4,}/g, '…').replace(/[A-Za-z0-9]{10,}/g, '…');
  return masked.length > 8 ? `${masked.slice(0, 8)}…` : masked;
}

/** 表格结构预览：前几行（已脱敏）+ 每一列的填充情况。供 Agent 判断表头行和列的含义。 */
export function sheetPreview(sheet: Sheet, fromRow = 1, count = 12): {
  columnCount: number;
  totalRows: number;
  rows: { rowNo: number; cells: string[] }[];
  stats: { letter: string; nonEmpty: number; maxLength: number; numeric: number }[];
} {
  const nonEmpty = sheet.rows.filter((r) => r.cells.some((c) => c.trim() !== ''));
  const columnCount = nonEmpty.reduce((n, r) => Math.max(n, r.cells.length), 0);
  const rows = nonEmpty.filter((r) => r.rowNo >= fromRow).slice(0, count).map((r) => ({
    rowNo: r.rowNo,
    cells: Array.from({ length: columnCount }, (_, i) => maskCell((r.cells[i] ?? '').trim())),
  }));
  const stats = Array.from({ length: columnCount }, (_, i) => {
    const values = nonEmpty.map((r) => (r.cells[i] ?? '').trim()).filter(Boolean);
    return {
      letter: columnLetter(i),
      nonEmpty: values.length,
      maxLength: values.reduce((n, v) => Math.max(n, v.length), 0),
      numeric: values.filter((v) => /\d{4,}/.test(v)).length,
    };
  });
  return { columnCount, totalRows: nonEmpty.length, rows, stats };
}

const lookup = <T extends string>(labels: Record<T, string>, extra: Record<string, T>, text: string): T | null => {
  const t = text.replace(/\s/g, '');
  for (const [key, label] of Object.entries(labels) as [T, string][]) if (label === t || key === t) return key;
  return extra[t] ?? null;
};

const UNIT_EXTRA: Record<string, BillingUnit> = {
  人: 'per_person', 元人: 'per_person', '元/人': 'per_person', 每人: 'per_person', 人次: 'per_person',
  人天: 'per_person_day', '元/人/天': 'per_person_day', '元/人天': 'per_person_day', 每人每天: 'per_person_day',
  车: 'per_vehicle', 辆: 'per_vehicle', '元/车': 'per_vehicle', '元/辆': 'per_vehicle', 按辆: 'per_vehicle', 车次: 'per_vehicle',
  车天: 'per_vehicle_day', '元/车/天': 'per_vehicle_day', '元/车天': 'per_vehicle_day', 每车每天: 'per_vehicle_day', '车/天': 'per_vehicle_day', 车日: 'per_vehicle_day',
  趟: 'per_trip', '元/趟': 'per_trip', 每趟: 'per_trip', 趟次: 'per_trip', 单程: 'per_trip',
  桌: 'per_table', '元/桌': 'per_table', 每桌: 'per_table', 桌餐: 'per_table',
  间夜: 'per_room_night', '元/间夜': 'per_room_night', 间: 'per_room_night', 按间: 'per_room_night',
  场: 'per_session', 场次: 'per_session', '元/场': 'per_session', 按场: 'per_session',
  套: 'per_set', '元/套': 'per_set', 天: 'per_day', '元/天': 'per_day', 项: 'per_item', 次: 'per_item', 按次: 'per_item',
};
const STATUS_EXTRA: Record<string, SupplierStatus> = { 合作: 'active', 正常: 'active', 暂停合作: 'paused', 停止合作: 'blocked', 黑名单: 'blocked', 不再合作: 'blocked' };
const SEASON_EXTRA: Record<string, Season> = { 通用: 'any', 全年: 'any', 不区分: 'any', 旺: 'peak', 淡: 'off' };
const SOURCE_EXTRA: Record<string, QuotePriceSource> = {
  参考价: 'reference', 参考: 'reference', 估算: 'estimate', 预估: 'estimate', 供应商报价: 'quote', 报价: 'quote', 确认价: 'confirmed', 已确认: 'confirmed', 合同价: 'contract', 合同: 'contract',
};
const AGE_EXTRA: Record<string, AgeGroup> = { 小学生: 'primary', 初中生: 'junior', 高中生: 'senior', 中学: 'junior' };
const CATEGORY_EXTRA: Record<string, string> = {
  基地: 'base', 研学基地: 'base', 交通: 'transport', 用车: 'transport', 大巴: 'transport', 住宿: 'lodging', 酒店: 'lodging', 餐饮: 'catering',
  课程: 'course', 导师: 'mentor', 保险: 'insurance', 物料: 'materials', 印刷: 'materials', 景区: 'venue', 场馆: 'venue', 地接: 'ground', 旅行社: 'ground', 摄影: 'media', 其他: 'other',
};

/** 日期：YYYY-MM-DD / YYYY/M/D / YYYY.M.D / YYYY年M月D日 / Excel 日期序列号。 */
export function parseDateText(text: string): string | null | 'bad' {
  if (!text) return null;
  const serial = excelSerialDate(text);
  if (serial) return serial;
  const m = /^(\d{4})\s*[年\-/.]\s*(\d{1,2})\s*[月\-/.]\s*(\d{1,2})\s*日?$/.exec(text.trim());
  if (!m) return 'bad';
  const iso = `${m[1]}-${m[2]!.padStart(2, '0')}-${m[3]!.padStart(2, '0')}`;
  return isIsoDate(iso) ? iso : 'bad';
}

const PRICE_FIELDS: { field: FieldKey; audience: Audience }[] = [
  { field: 'priceStudent', audience: 'student' }, { field: 'priceTeacher', audience: 'teacher' }, { field: 'priceGroup', audience: 'group' }, { field: 'priceAny', audience: 'any' },
];

/** 按人计价的单位；其余单位的价格不分受众，应填在「通用价」。 */
const PERSON_UNITS: BillingUnit[] = ['per_person', 'per_person_day'];

/** 校验一行。只读取映射到的列；不改 raw。 */
export function validateRow(row: ImportRow, mapping: Record<string, string | null>): { parsed: ParsedRow | null; issues: ImportIssue[] } {
  const issues: ImportIssue[] = [];
  const columnOf = new Map<string, string>();
  for (const [column, key] of Object.entries(mapping)) if (key && !columnOf.has(key)) columnOf.set(key, column);
  const get = (key: FieldKey) => { const column = columnOf.get(key); return column ? row.raw[column] ?? '' : ''; };
  const err = (field: FieldKey, message: string) => issues.push({ level: 'error', field, message });
  const warn = (field: FieldKey, message: string) => issues.push({ level: 'warning', field, message });
  const text = (key: FieldKey, max: number): string | null => {
    const value = get(key);
    if (!value) return null;
    if (value.length > max) { err(key, `${FIELD_LABEL[key]}不能超过 ${max} 个字`); return null; }
    return value;
  };
  for (const column of row.formulaColumns) {
    const key = mapping[column];
    if (key) warn(key as FieldKey, `「${column}」这一格是公式，只读取了表里保存的结果`);
  }

  const supplierName = text('supplierName', 80);
  if (!get('supplierName')) err('supplierName', '供应商名称不能为空');
  let category: string | null = null;
  const categoryText = get('category');
  if (!categoryText) err('category', '类别不能为空');
  else {
    const t = categoryText.replace(/\s/g, '');
    category = BUILTIN_CATEGORIES.find((c) => c.key === t || c.label === t)?.key ?? CATEGORY_EXTRA[t] ?? null;
    if (!category) {
      if (t.length > 20) err('category', '类别名称太长（自定义类别不超过 20 个字）');
      else { category = `custom:${t}`; warn('category', `「${t}」不是内置类别，会作为自定义类别导入`); }
    }
  }
  let status: SupplierStatus = 'active';
  const statusText = get('status');
  if (statusText) {
    const s = lookup(SUPPLIER_STATUS_LABEL, STATUS_EXTRA, statusText);
    if (s) status = s; else warn('status', `合作状态「${statusText}」看不懂，按「合作中」导入`);
  }
  const serviceName = text('serviceName', 80);
  let billingUnit: BillingUnit | null = null;
  const unitText = get('billingUnit');
  if (unitText) {
    billingUnit = lookup(BILLING_UNIT_LABEL, UNIT_EXTRA, unitText);
    if (!billingUnit) err('billingUnit', `计价单位「${unitText}」看不懂，可填：${Object.values(BILLING_UNIT_LABEL).join('、')}`);
  } else if (serviceName) {
    billingUnit = 'per_item';
    warn('billingUnit', '没填计价单位，按「按项」导入');
  }

  const prices: ParsedPrice[] = [];
  for (const { field, audience } of PRICE_FIELDS) {
    const column = columnOf.get(field);
    if (!column) continue;
    const value = row.raw[column] ?? '';
    const parsed = parsePriceText(value);
    if ('error' in parsed) { err(field, `${FIELD_LABEL[field]}「${value}」价格看不懂`); continue; }
    if (parsed.priceState === 'zero_unverified') warn(field, `${FIELD_LABEL[field]}写的是 0，没有说明免费，预算里按未核算处理`);
    prices.push({ audience, priceState: parsed.priceState, amountMinor: parsed.amountMinor, column });
  }
  const anyPrice = prices.some((p) => p.priceState !== 'missing');
  if (anyPrice && !serviceName) err('serviceName', '填了价格但没有服务名称，不知道价格属于哪项服务');
  if (serviceName && !anyPrice) warn('priceGroup', '这一行没有任何价格，导入后显示为「缺价格」');
  const audiencePriced = prices.some((p) => p.audience !== 'any' && p.priceState !== 'missing');
  const anyPriced = prices.some((p) => p.audience === 'any' && p.priceState !== 'missing');
  if (billingUnit && !PERSON_UNITS.includes(billingUnit) && audiencePriced && !anyPriced) {
    warn('priceAny', `「${BILLING_UNIT_LABEL[billingUnit]}」计价不分学生教师，价格建议填在「通用价」；填在学生/教师/团队价里策划时容易选错`);
  }
  if (billingUnit && PERSON_UNITS.includes(billingUnit) && anyPriced && !audiencePriced) {
    warn('priceAny', '按人计价的服务一般分开填学生价/教师价（教师常常免票或半价）；师生同价才填通用价');
  }

  let season: Season = 'any';
  const seasonText = get('season');
  if (seasonText) {
    const s = lookup(SEASON_LABEL, SEASON_EXTRA, seasonText);
    if (s) season = s; else err('season', `淡旺季「${seasonText}」看不懂，可填：不分 / 旺季 / 淡季`);
  }
  let capacity: number | null = null;
  let capacityNote: string | null = null;
  const capText = get('capacity');
  if (capText) {
    const m = /^(\d{1,7})\s*(人|名|位)?$/.exec(capText);
    const lead = /^(\d{1,7})/.exec(capText);
    if (m) capacity = Number(m[1]);
    else if (lead) { capacity = Number(lead[1]); capacityNote = capText.slice(0, 80); }
    else { capacityNote = capText.slice(0, 80); warn('capacity', '接待上限不是数字，只保存为文字说明，匹配时按「容量未登记」处理'); }
  }
  let durationMinutes: number | null = null;
  const durText = get('duration');
  if (durText) {
    const min = /^(\d{1,5})\s*(分钟|分|min)?$/i.exec(durText);
    const hour = /^(\d{1,3}(?:\.5)?)\s*(小时|h)$/i.exec(durText);
    if (min) durationMinutes = Number(min[1]);
    else if (hour) durationMinutes = Math.round(Number(hour[1]) * 60);
    else warn('duration', `时长「${durText}」看不懂，没有导入`);
  }
  const ageGroups: AgeGroup[] = [];
  const ageText = get('ageGroups');
  if (ageText) {
    for (const token of ageText.split(/[,，、/;；\s]+/).filter(Boolean)) {
      const g = lookup(AGE_GROUP_LABEL, AGE_EXTRA, token);
      if (g) { if (!ageGroups.includes(g)) ageGroups.push(g); } else warn('ageGroups', `学段「${token}」看不懂，可填：小学、初中、高中、其他`);
    }
  }
  let priceSource: QuotePriceSource = 'quote';
  const sourceText = get('priceSource');
  if (sourceText) {
    const s = SOURCE_EXTRA[sourceText.replace(/\s/g, '')] ?? (['reference', 'estimate', 'quote', 'confirmed', 'contract'].includes(sourceText) ? sourceText as QuotePriceSource : null);
    if (s) priceSource = s; else err('priceSource', `价格来源「${sourceText}」看不懂，可填：参考价、估算、供应商报价、确认价、合同价`);
  }
  const date = (key: FieldKey): string | null => {
    const value = get(key);
    const parsed = parseDateText(value);
    if (parsed === 'bad') { err(key, `${FIELD_LABEL[key]}「${value}」不是有效日期，请写成 2027-03-31`); return null; }
    return parsed;
  };
  const inquiredAt = date('inquiredAt');
  const validUntil = date('validUntil');
  const qualificationValidUntil = date('qualificationValidUntil');
  // 联系人/电话合一列（收款台账常见写法「李珊珊 15811120397」）：哪一格里同时有人名和号码就拆开，
  // 拆出的空位不覆盖另一列已有的值；拆不出来的原样保留，让用户在预览里看到原貌。
  const splitContact = (rawPerson: string | null, rawPhone: string | null): { person: string | null; phone: string | null } => {
    let person = rawPerson, phone = rawPhone;
    for (const [key, value] of [['contactPerson', rawPerson], ['phone', rawPhone]] as const) {
      if (!value) continue;
      const m = /(1\d{10})/.exec(value) ?? /((?:0\d{2,3}[- ]?)?\d{7,8})/.exec(value);
      if (!m) continue;
      const rest = value.replace(m[0], '').replace(/[\s,，、;；/]+/g, '');
      if (!rest || rest.length > 8 || !/^[\u4e00-\u9fa5A-Za-z·]+$/.test(rest)) continue;
      if (key === 'contactPerson') { if (!phone) phone = m[0]; person = rest; }
      else { if (!person) person = rest; phone = m[0]; }
    }
    return { person, phone };
  };
  const contact = splitContact(text('contactPerson', 40), text('phone', 40));

  const parsed: ParsedRow = {
    supplierName, category, region: text('region', 60), status,
    contactPerson: contact.person, phone: contact.phone, address: text('address', 200), serviceRegions: text('serviceRegions', 200),
    servicePurpose: text('servicePurpose', 80),
    serviceName, billingUnit, prices, season, capacity, capacityNote, durationMinutes, ageGroups, priceSource, inquiredAt, validUntil,
    discounts: text('discounts', 500), payment: text('payment', 500), prepay: text('prepay', 500), cancellation: text('cancellation', 500),
    qualification: text('qualification', 60), qualificationValidUntil,
    taxId: text('taxId', 40), bankName: text('bankName', 80), bankAccount: text('bankAccount', 40), legalPerson: text('legalPerson', 40), otherCode: text('otherCode', 120),
    note: text('note', 500),
  };
  return { parsed, issues };
}

export function summarize(rows: ImportRow[]): ImportSummary {
  const s: ImportSummary = { total: rows.length, valid: 0, warnings: 0, errors: 0, duplicates: 0, created: 0, updated: 0, skipped: 0, failed: 0 };
  for (const row of rows) {
    const hasError = row.issues.some((i) => i.level === 'error');
    if (hasError) s.errors += 1; else s.valid += 1;
    if (row.issues.some((i) => i.level === 'warning')) s.warnings += 1;
    if (row.duplicate) s.duplicates += 1;
    const outcome = row.result?.outcome;
    if (outcome) s[outcome] += 1;
  }
  return s;
}

/** 失败行 CSV：原列 + 「失败原因」，带 BOM 方便 Excel 直接打开。 */
export function failuresCsv(batch: ImportBatch): string {
  const failed = batch.rows.filter((row) => (batch.status === 'committed' ? row.result?.outcome === 'failed' : row.issues.some((i) => i.level === 'error')));
  const lines = [csvLine([...batch.columns, '失败原因'])];
  for (const row of failed) {
    const reason = row.result?.message ?? row.issues.filter((i) => i.level === 'error').map((i) => i.message).join('；');
    lines.push(csvLine([...batch.columns.map((c) => row.raw[c] ?? ''), reason]));
  }
  return `﻿${lines.join('\r\n')}\r\n`;
}

export function templateRows(): string[][] {
  // 行规则（示例本身演示）：一行 = 一项服务 × 一个季节；同一供应商写多行会自动合并成一家；
  // 按人计价（门票/餐标/保险/导师）填学生价/教师价/团队价，按车/间夜/桌/趟/场次计价只填通用价。
  const mark = `（${EXAMPLE_MARK}）`;
  const fleet1 = [
    `${mark}顺通旅游车队`, '交通用车', '天津市', '合作中', '李队长', '022-00000000', '', '天津及周边', '33 座大巴（8 小时 100 公里）', '按车天', '', '', '', '1200', '不分',
    '', '', '', '供应商报价', '2026-11-20', '2027-06-30', '', '活动结束后 15 天内结清', '旺季预付 30% 定金', '提前 3 天取消不收费', '道路运输经营许可证', '2028-12-31',
    '条件价写备注：超时 80 元/小时、超公里 4 元/公里、司机食宿另计。同一供应商有多项服务就写多行（像本行和下面两行），导入自动合并成一家',
  ];
  const fleet2 = [
    `${mark}顺通旅游车队`, '交通用车', '', '', '', '', '', '', '45 座大巴（8 小时 100 公里）', '按车天', '', '', '', '1500', '不分',
    '', '', '', '供应商报价', '2026-11-20', '2027-06-30', '', '', '', '', '', '',
    '续行只填服务相关列即可，供应商信息以第一行为准',
  ];
  const fleet3 = [
    `${mark}顺通旅游车队`, '交通用车', '', '', '', '', '', '', '45 座大巴（8 小时 100 公里）', '按车天', '', '', '', '1800', '旺季',
    '', '', '', '供应商报价', '2026-11-20', '2027-06-30', '', '', '', '', '', '',
    '同一项服务旺季价格不同，就照这样再写一行、淡旺季列填「旺季」',
  ];
  const hotel = [
    `${mark}某某商务酒店`, '酒店住宿', '天津市', '合作中', '张经理', '022-11111111', '', '天津', '标间', '按间夜', '', '', '', '260', '不分',
    '', '', '', '供应商报价', '2026-11-20', '2027-06-30', '学生团队免押金', '活动结束后 15 天内结清', '旺季预付 50% 房费', '入住前 48 小时免费取消', '特种行业许可证', '2028-12-31', '',
  ];
  const base = [
    `${mark}阳光农场研学基地`, '研学基地', '北京市怀柔区', '合作中', '王经理', '010-00000000', '怀柔区某某路 1 号', '北京', '农耕体验课', '按人', '120', '免费', '', '', '不分',
    '300', '180', '小学、初中', '供应商报价', '2026-11-20', '2027-06-30', '教师免票；50 人以上团体九折', '活动后 15 天内结清', '', '提前 3 天取消不收费', '营业执照', '2028-12-31',
    '价格写「免费」「待询价」或数字；写 0 会按未核算处理。按人计价填学生价/教师价（教师常免票），师生同价填团队价；按车/间夜/桌/趟/场次计价只填通用价',
  ];
  // 收款信息列（税号/开户银行/银行账号/法定代表人/其他编号）放在「备注」前面：每个供应商第一行演示填法，续行留空。
  // 示例行是旧宽度写的（没有「用途/别称」和收款信息列），这里统一补齐：第 9 列（用途/别称）插空，备注前补 5 个收款信息格。
  const widen = (row: string[], registryCells: string[] = ['', '', '', '', '']): string[] => {
    const note = row[row.length - 1] ?? '';
    const body = row.slice(0, -1);
    const withPurpose = [...body.slice(0, 8), '', ...body.slice(8)];
    return [...withPurpose, ...registryCells, note];
  };
  return [
    [...TEMPLATE_COLUMNS],
    widen(fleet1, ['91120112MA00000000', '中国银行股份有限公司天津葛沽支行', '000000000000', '张顺', '']),
    widen(fleet2),
    widen(fleet3),
    widen(hotel, ['91120104MA00000001', '中国民生银行天津分行', '000000000001', '张经理', '']),
    widen(base, ['91110116MA00000002', '中国农业银行北京怀柔支行', '000000000002', '王经理', '']),
  ];
}
