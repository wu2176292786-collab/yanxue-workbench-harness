/**
 * 十八项招标解析 — 注册表、提示词、归一化与分段/合并工具（洁净室自写，ADR-0003）。
 * 仅依据本仓库开发规格自行撰写；不包含任何来自 OpenBidKit 的代码或提示词。
 */
import { createHash } from 'node:crypto';
import { BID_ITEM_IDS, type BidItemId } from '../types.ts';

export const PROMPT_VERSION = 'v2';

// ---------------------------------------------------------------- schema DSL

export type FieldSpec =
  | 'string'
  | 'number'
  | 'boolean'
  | { type: 'string'; max?: number }
  | { type: 'number' }
  | { type: 'boolean' }
  | { type: 'array'; of: 'string'; maxItems?: number }
  | { type: 'array'; of: Record<string, FieldSpec>; maxItems?: number };

export type Schema = Record<string, FieldSpec>;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function normalizeValue(spec: FieldSpec, value: unknown, path: string): unknown {
  const type = typeof spec === 'string' ? spec : spec.type;
  if (value === null || value === undefined) {
    if (type === 'array') return [];
    return null;
  }
  if (type === 'string') {
    if (typeof value !== 'string') throw new Error(`${path} 应为字符串`);
    const max = typeof spec === 'object' && spec.type === 'string' ? (spec.max ?? 2000) : 2000;
    const trimmed = value.trim().slice(0, max);
    return trimmed === '' ? null : trimmed;
  }
  if (type === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`${path} 应为数字`);
    return value;
  }
  if (type === 'boolean') {
    if (typeof value !== 'boolean') throw new Error(`${path} 应为布尔值`);
    return value;
  }
  // array
  if (!Array.isArray(value)) throw new Error(`${path} 应为数组`);
  const maxItems = typeof spec === 'object' && spec.type === 'array' ? (spec.maxItems ?? 200) : 200;
  const of = typeof spec === 'object' && spec.type === 'array' ? spec.of : 'string';
  const out: unknown[] = [];
  for (const [i, raw] of value.entries()) {
    if (out.length >= maxItems) break;
    const p = `${path}[${i}]`;
    if (of === 'string') {
      if (typeof raw !== 'string') throw new Error(`${p} 应为字符串`);
      const s = raw.trim();
      if (s !== '') out.push(s.slice(0, 2000));
    } else {
      if (!isPlainObject(raw)) throw new Error(`${p} 应为对象`);
      out.push(normalizeBySchema(of, raw, p));
    }
  }
  return out;
}

export function normalizeBySchema(schema: Schema, raw: unknown, path = 'root'): Record<string, unknown> {
  if (!isPlainObject(raw)) throw new Error(`${path} 应为 JSON 对象`);
  const out: Record<string, unknown> = {};
  for (const [key, spec] of Object.entries(schema)) {
    out[key] = normalizeValue(spec, raw[key], `${path}.${key}`);
  }
  return out;
}

// ---------------------------------------------------------------- 18 item definitions

export interface BidItemDef {
  id: BidItemId;
  label: string;
  schema: Schema;
  system: string;
  userTemplate: string;
  normalize(raw: unknown): Record<string, unknown>;
}

interface ItemSeed {
  id: BidItemId;
  label: string;
  schema: Schema;
  /** 该字段希望模型摘录什么（只描述目标，不含样例文本）。 */
  focus: string;
}

const SYSTEM_SUFFIX = [
  '工作规则：',
  '1. 只依据用户提供的招标文件原文作答，不臆造、不推测文件未写明的内容。',
  '2. 文件未提及的字段一律用 null（字符串/数字/布尔）或空数组 [] 表示。',
  '3. 只输出一个 JSON 对象，不要输出任何解释、前后缀或 Markdown 代码块。',
  '4. 严格使用下方给出的字段名与类型，不要增加额外字段。',
].join('\n');

function buildItem(seed: ItemSeed): BidItemDef {
  const skeleton = JSON.stringify(seed.schema, null, 2);
  const system = [
    `任务标识：${seed.id}`,
    `你是研学招投标文件摘录助手，负责提取「${seed.label}」这一项。`,
    '',
    `摘录目标：${seed.focus}`,
    '',
    '输出 JSON 字段骨架（字段名与类型必须与此一致）：',
    skeleton,
    '',
    SYSTEM_SUFFIX,
  ].join('\n');
  const userTemplate = ['以下是招标文件全文（Markdown 纯文本，可能分段提供）：', '', '{{markdown}}', '', `请提取「${seed.label}」并按字段骨架只输出一个 JSON 对象。`].join('\n');
  return {
    id: seed.id,
    label: seed.label,
    schema: seed.schema,
    system,
    userTemplate,
    normalize(raw: unknown): Record<string, unknown> {
      return normalizeBySchema(seed.schema, raw, seed.id);
    },
  };
}

const SEEDS: ItemSeed[] = [
  {
    id: 'projectOverview',
    label: '项目概述',
    schema: { summary: 'string', highlights: { type: 'array', of: 'string' } },
    focus: '用一段话概括项目背景与采购目的；列出项目的关键亮点或特殊说明（逐条）。',
  },
  {
    id: 'projectInfo',
    label: '项目基本信息',
    schema: {
      projectName: 'string',
      projectNumber: 'string',
      budget: 'string',
      duration: 'string',
      location: 'string',
    },
    focus: '项目名称、项目编号、预算金额（原文写法）、服务期限、实施地点。',
  },
  {
    id: 'buyerInfo',
    label: '采购人信息',
    schema: {
      buyerName: 'string',
      agencyName: 'string',
      contactPerson: 'string',
      contactPhone: 'string',
    },
    focus: '采购人名称、采购代理机构名称、项目联系人、联系电话。',
  },
  {
    id: 'serviceRequirements',
    label: '服务需求',
    schema: {
      serviceScope: 'string',
      content: { type: 'array', of: 'string' },
      requirements: { type: 'array', of: 'string' },
    },
    focus: '服务范围概述、服务内容清单（逐条，保留原文中的具体地点、场馆、课程与数量表述，不要概括掉）、服务要求与标准（逐条）。',
  },
  {
    id: 'procurementList',
    label: '采购清单',
    schema: {
      items: {
        type: 'array',
        of: { name: 'string', quantity: 'string', unit: 'string', note: 'string' },
      },
    },
    focus: '采购标的明细：名称、数量（原文写法）、单位、备注说明。',
  },
  {
    id: 'qualificationReview',
    label: '资格审查',
    schema: {
      items: {
        type: 'array',
        of: { name: 'string', requirement: 'string', mandatory: 'boolean' },
      },
    },
    focus: '资格审查与供应商资格条件：列出资格审查表中的全部审查因素，同时收集公告、前附表与正文中的全部供应商资格要求，包括是否接受联合体、是否专门面向中小企业、信用记录、重大违法记录、依法缴纳税收和社会保障资金等，不要只摘资格审查表；name/requirement 保留原文关键词、具体条件与否定表述。每项写明审查因素名称、具体要求、是否强制（未写明时为 null）。',
  },
  {
    id: 'complianceCheck',
    label: '符合性审查',
    schema: {
      items: { type: 'array', of: { title: 'string', requirement: 'string' } },
    },
    focus: '符合性审查项：审查项名称与审查标准。',
  },
  {
    id: 'responseFileRequirements',
    label: '投标文件要求',
    schema: {
      items: { type: 'array', of: { name: 'string', requirement: 'string' } },
      deadline: 'string',
    },
    focus: '投标（响应）文件由哪些部分组成及各自编制要求；递交截止时间。',
  },
  {
    id: 'keyInfo',
    label: '关键信息',
    schema: {
      deadlines: { type: 'array', of: { name: 'string', date: 'string', note: 'string' } },
      contacts: { type: 'array', of: { name: 'string', phone: 'string' } },
      keyPoints: { type: 'array', of: 'string' },
    },
    focus: '关键时间节点（名称、时间、说明）、联系人（姓名、电话）、容易被忽略的关键提醒（逐条）。',
  },
  {
    id: 'marginInfo',
    label: '保证金信息',
    schema: {
      amount: 'string',
      form: 'string',
      deadline: 'string',
      notes: { type: 'array', of: 'string' },
    },
    focus: '投标（磋商）保证金金额、缴纳形式、缴纳截止时间、退还与没收等注意事项。文件明确不收取、不要求提供、无需提供或本项目不适用时，amount 必须写「不要求提供」或「无」，不得留 null；只有全文未提及投标（磋商）保证金时才用 null。',


  },
  {
    id: 'evaluationBid',
    label: '评标与定标',
    schema: {
      method: 'string',
      bidderCount: 'string',
      notes: { type: 'array', of: 'string' },
    },
    focus: '评标方法（如综合评分法/最低评标价法）、有效投标人家数要求、评标定标相关说明。',
  },
  {
    id: 'techRequirements',
    label: '技术要求',
    schema: {
      items: { type: 'array', of: { title: 'string', requirement: 'string' } },
    },
    focus: '技术规格与服务标准逐项列出：条目标题与具体要求。',
  },
  {
    id: 'businessScoring',
    label: '商务评分',
    schema: {
      items: { type: 'array', of: { item: 'string', score: 'string', criteria: 'string' } },
    },
    focus: '商务评分项：评分因素、分值（原文写法）、评分标准。',
  },
  {
    id: 'discardedBids',
    label: '废标条款',
    schema: {
      items: { type: 'array', of: { title: 'string', description: 'string' } },
    },
    focus: '会导致废标/无效投标的情形：情形名称与具体描述。',
  },
  {
    id: 'signingProcess',
    label: '签订流程',
    schema: {
      steps: { type: 'array', of: { step: 'string', description: 'string' } },
      notes: { type: 'array', of: 'string' },
    },
    focus: '从中标通知到合同签订的步骤（步骤名、说明）及合同相关注意事项。',
  },
  {
    id: 'terminationCondition',
    label: '终止条件',
    schema: {
      conditions: { type: 'array', of: { title: 'string', description: 'string' } },
    },
    focus: '采购活动终止或合同解除的条件：条件名称与描述。',
  },
  {
    id: 'openBid',
    label: '开标信息',
    schema: {
      time: 'string',
      location: 'string',
      notes: { type: 'array', of: 'string' },
    },
    focus: '开标（开启）时间、地点及相关注意事项。',
  },
  {
    id: 'agentInfo',
    label: '代理服务费',
    schema: {
      serviceFee: 'string',
      paymentTerms: 'string',
      notes: { type: 'array', of: 'string' },
    },
    focus: '代理服务费（中标服务费）金额或计费方式、支付条款、其他说明。',
  },
];

/** 投标/磋商保证金被明确否定时的原文线索（不把履约保证金或“如要求交纳”的通用条款算进来）。 */
const NO_BID_MARGIN_PATTERNS: readonly RegExp[] = [
  /(?<!履约)(?:磋商|投标|响应|采购)?保证金[^。；;！？\n]{0,32}(?:不要求提供|不要求提交|不收取|无需提供|无需提交|无需缴纳|无需交纳|不需提供|不需提交|不需缴纳|不需交纳|免收|免缴|不设|不适用)/,
  /(?:不要求提供|不要求提交|不收取|无需提供|无需提交|无需缴纳|无需交纳|不需提供|不需提交|不需缴纳|不需交纳|免收|免缴|不设|不适用)[^。；;！？\n]{0,24}(?<!履约)(?:磋商|投标|响应|采购)?保证金/,
  /(?<!履约)(?:磋商|投标|响应|采购)?保证金[”"」』]?\s*[：:]\s*无(?=\s*(?:[，。；;]|$))/,
];

function notesExplicitlySayNoBidMargin(notes: unknown): boolean {
  if (!Array.isArray(notes)) return false;
  return notes.some((note) => typeof note === 'string' && NO_BID_MARGIN_PATTERNS.some((pattern) => pattern.test(note)));
}

function normalizeMarginInfo(def: BidItemDef): BidItemDef {
  return {
    ...def,
    normalize(raw: unknown): Record<string, unknown> {
      const out = def.normalize(raw);
      // 模型常把“不要求提供磋商保证金”的金额、形式、截止时间都留空，同时在 notes 里保留原文。只有三项结构字段都空、
      // 且同一项的摘录明确否定了投标/磋商保证金时，才把 amount 规范成“不要求提供”；不推测其他缺字段。
      if (out.amount === null && out.form === null && out.deadline === null && notesExplicitlySayNoBidMargin(out.notes)) {
        out.amount = '不要求提供';
      }
      return out;
    },
  };
}

export const BID_ITEMS: BidItemDef[] = SEEDS.map((seed) => {
  const def = buildItem(seed);
  return seed.id === 'marginInfo' ? normalizeMarginInfo(def) : def;
});

if (BID_ITEMS.length !== BID_ITEM_IDS.length || BID_ITEMS.some((d, i) => d.id !== BID_ITEM_IDS[i])) {
  throw new Error('BID_ITEMS registry order drifted from BID_ITEM_IDS');
}

export const BID_ITEM_BY_ID: Map<string, BidItemDef> = new Map(BID_ITEMS.map((d) => [d.id, d]));

/** Normalize arbitrary item id list into registry order, de-duplicated. Unknown ids are ignored here (validated by callers). */
export function orderItemIds(ids: Iterable<string>): BidItemId[] {
  const set = new Set(ids);
  return BID_ITEM_IDS.filter((id) => set.has(id));
}

// ---------------------------------------------------------------- signatures

export function sha256Hex(input: string | Buffer): string {
  return createHash('sha256').update(input).digest('hex');
}

/** Per-item input signature: sha256(file.sha256 + '|' + PROMPT_VERSION + '|' + itemId). */
export function computeItemSignature(fileSha256: string, itemId: string): string {
  return sha256Hex(`${fileSha256}|${PROMPT_VERSION}|${itemId}`);
}

/** Analysis task idempotency signature over the normalized target set. */
export function computeTaskSignature(fileSha256: string, itemIds: string[]): string {
  return sha256Hex(`${fileSha256}|${PROMPT_VERSION}|${itemIds.join(',')}`);
}

/** Current signature for every registered item of a file. */
export function currentItemSignatures(fileSha256: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const id of BID_ITEM_IDS) out[id] = computeItemSignature(fileSha256, id);
  return out;
}

// ---------------------------------------------------------------- segment / merge

/**
 * Split markdown into chunks of at most maxChars, preferring line boundaries.
 * A single line longer than maxChars is hard-cut. Never loses characters.
 */
export function segmentText(markdown: string, maxChars = 24000): string[] {
  const max = Math.max(1, Math.floor(maxChars));
  if (markdown.length <= max) return [markdown];
  const chunks: string[] = [];
  let start = 0;
  while (start < markdown.length) {
    let end = Math.min(markdown.length, start + max);
    if (end < markdown.length) {
      const nl = markdown.lastIndexOf('\n', end - 1);
      if (nl >= start) end = nl + 1;
    }
    if (end <= start) end = Math.min(markdown.length, start + max);
    chunks.push(markdown.slice(start, end));
    start = end;
  }
  return chunks;
}

/**
 * Merge two normalized partial results:
 *  - strings: first non-empty wins
 *  - arrays: concat, dedupe by JSON.stringify
 *  - objects: recursive per-key merge
 *  - numbers/booleans/other: first non-null wins
 */
export function mergeResults(a: unknown, b: unknown): unknown {
  if (a === null || a === undefined) return b;
  if (b === null || b === undefined) return a;
  if (Array.isArray(a) && Array.isArray(b)) {
    const seen = new Set<string>();
    const out: unknown[] = [];
    for (const item of [...a, ...b]) {
      const key = JSON.stringify(item);
      if (!seen.has(key)) {
        seen.add(key);
        out.push(item);
      }
    }
    return out;
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(a)) out[key] = key in b ? mergeResults(a[key], b[key]) : a[key];
    for (const key of Object.keys(b)) if (!(key in out)) out[key] = b[key];
    return out;
  }
  if (typeof a === 'string') return a.trim() !== '' ? a : b;
  return a;
}

/** Tolerant JSON extraction for model output: strips code fences and surrounding prose. */
export function salvageJson(content: string): unknown {
  if (typeof content !== 'string') return null;
  let text = content.trim();
  if (!text) return null;
  const fence = /^```(?:json|JSON)?\s*([\s\S]*?)\s*```$/.exec(text);
  if (fence && fence[1]) text = fence[1].trim();
  try {
    return JSON.parse(text);
  } catch {
    /* fall through to brace slicing */
  }
  const first = text.indexOf('{');
  const last = text.lastIndexOf('}');
  if (first !== -1 && last > first) {
    try {
      return JSON.parse(text.slice(first, last + 1));
    } catch {
      return null;
    }
  }
  return null;
}
