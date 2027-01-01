/**
 * 方案初稿（bid draft）— 确定性汇编器（洁净室自写，ADR-0003）。
 *
 * 输入：已确认的 18 项招标解析结果（BidAnalysisItem 的纯数据子集）+ 项目名 + 源文件 sha256。
 * 输出：标题、分章节正文、全文 Markdown、提示 warnings、输入签名 inputSignature。
 *
 * 规则：
 *  - 只使用解析结果中已有的事实；缺失或空值一律落为 DRAFT_PLACEHOLDER，不编造名称、数字、资质或证明材料。
 *  - 人工修订项（editedBy !== null 且 resultMarkdown 非空）的文本优先于可能过期的 resultJson，按原文收录。
 *  - 权威输入（人工文本或结构化 resultJson）中递归出现 `（Mock）` 时给出 Mock 专用警告。
 *  - 纯函数：不读时钟、不读环境、不产生随机数；相同输入必得相同输出。
 */
import { BID_ITEMS, sha256Hex } from '../analysis/tasks.ts';
import { BID_ITEM_IDS, type BidDraftSection, type BidItemId } from '../types.ts';

/** 解析结果缺失/为空时写进正文的占位符（不是编造的事实）。 */
export const DRAFT_PLACEHOLDER = '（解析结果未提供，需人工补充）';
/** Mock 解析值标记（见 analysis/mock.ts）。 */
export const MOCK_VALUE_MARKER = '（Mock）';
/** 权威输入里出现 Mock 占位值时的提示（仅用于流程预览）。 */
export const DRAFT_MOCK_WARNING = '本方案初稿包含 Mock 占位解析结果（非真实招标信息），仅用于流程预览，不可作为正式投标文件提交。';

export interface DraftComposeItem {
  itemId: string;
  status: string;
  resultJson: unknown | null;
  resultMarkdown: string | null;
  editedBy: string | null;
  revision: number;
  inputSignature: string;
}

export interface ComposeDraftInput {
  /** 项目名称（解析不到真实项目名称时的标题回退）。 */
  projectName: string;
  /** 源招标文件内容的 sha256（只用于输入签名，不写入正文）。 */
  fileSha256: string;
  /** 18 项解析结果（数组顺序不限，内部按 BID_ITEM_IDS 稳定排序）。 */
  items: DraftComposeItem[];
}

export interface ComposedDraft {
  title: string;
  markdown: string;
  sections: BidDraftSection[];
  warnings: string[];
  inputSignature: string;
}

// ---------------------------------------------------------------- authority

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 人工修订且带非空文本时，人工文本是权威输入。 */
function manualTextOf(item: Pick<DraftComposeItem, 'editedBy' | 'resultMarkdown'> | undefined): string | null {
  if (!item) return null;
  if (item.editedBy === null || item.editedBy === undefined) return null;
  if (typeof item.resultMarkdown !== 'string' || item.resultMarkdown.trim() === '') return null;
  return item.resultMarkdown;
}

export function isManualAuthoritative(item: Pick<DraftComposeItem, 'editedBy' | 'resultMarkdown'>): boolean {
  return manualTextOf(item) !== null;
}

/** 可用于汇编初稿：权威人工文本，或结构化的 resultJson 对象。 */
export function isUsableDraftItem(item: Pick<DraftComposeItem, 'editedBy' | 'resultMarkdown' | 'resultJson'>): boolean {
  return isManualAuthoritative(item) || isPlainObject(item.resultJson);
}

/** 递归检测字符串里是否含 Mock 占位标记。 */
export function containsMockMarker(value: unknown): boolean {
  if (typeof value === 'string') return value.includes(MOCK_VALUE_MARKER);
  if (Array.isArray(value)) return value.some((entry) => containsMockMarker(entry));
  if (isPlainObject(value)) return Object.values(value).some((entry) => containsMockMarker(entry));
  return false;
}

// ---------------------------------------------------------------- schema-aware readers

/** amount 仅为“不要求提供/无”等否定结论时返回 true；带货币数字或过长语句不视为明确否定。 */
function isNoBidGuaranteeAmount(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const text = value.trim().replace(/\s+/g, '');
  if (text === '' || text.length > 40) return false;
  if (/[0-9０-９¥￥]/.test(text)) return false;
  if (/^(?:本项目)?无[。.]?$/.test(text)) return true;
  return /(?:不要求(?:提供|提交|缴纳)|不收取|无需(?:提供|提交|缴纳|交纳)|不需(?:提供|提交|缴纳|交纳)|免收|免缴|不设|不适用)/.test(text);
}

/** 字段读取器：读到空值/错类型时记 missing 并返回显式占位符，绝不补造内容。 */
interface Reader {
  data: Record<string, unknown>;
  missing: boolean;
}

function makeReader(data: Record<string, unknown>): Reader {
  return { data, missing: false };
}

function readText(r: Reader, key: string): string {
  const raw = r.data[key];
  if (typeof raw === 'string') {
    const t = raw.trim();
    if (t !== '') return t;
  } else if (typeof raw === 'number' && Number.isFinite(raw)) {
    return String(raw);
  }
  r.missing = true;
  return DRAFT_PLACEHOLDER;
}

function readBool(r: Reader, key: string, yes: string, no: string): string {
  const raw = r.data[key];
  if (typeof raw === 'boolean') return raw ? yes : no;
  r.missing = true;
  return DRAFT_PLACEHOLDER;
}

function readList(r: Reader, key: string): string[] | null {
  const raw = r.data[key];
  if (!Array.isArray(raw)) {
    r.missing = true;
    return null;
  }
  const out: string[] = [];
  for (const entry of raw) {
    if (typeof entry === 'string') {
      const t = entry.trim();
      if (t !== '') out.push(t);
      else r.missing = true;
    } else if (typeof entry === 'number' && Number.isFinite(entry)) {
      out.push(String(entry));
    } else {
      r.missing = true;
    }
  }
  if (out.length === 0) {
    r.missing = true;
    return null;
  }
  return out;
}

function readRecords(r: Reader, key: string): Array<Record<string, unknown>> | null {
  const raw = r.data[key];
  if (!Array.isArray(raw)) {
    r.missing = true;
    return null;
  }
  const rows: Array<Record<string, unknown>> = [];
  for (const entry of raw) {
    if (isPlainObject(entry)) rows.push(entry);
    else r.missing = true;
  }
  if (rows.length === 0) {
    r.missing = true;
    return null;
  }
  return rows;
}

// ---------------------------------------------------------------- markdown helpers

function escapeCell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\r?\n/g, '<br>');
}

function oneLine(value: string): string {
  return value.replace(/\s*\r?\n\s*/g, ' ').trim();
}

function table(headers: string[], rows: string[][]): string {
  const lines = [`| ${headers.join(' | ')} |`, `| ${headers.map(() => '---').join(' | ')} |`];
  for (const row of rows) lines.push(`| ${row.map(escapeCell).join(' | ')} |`);
  return lines.join('\n');
}

function bulletList(items: string[]): string {
  return items.map((item) => `- ${oneLine(item)}`).join('\n');
}

function orderedList(items: string[]): string {
  return items.map((item, i) => `${i + 1}. ${oneLine(item)}`).join('\n');
}

function textRows(r: Reader, rows: Array<Record<string, unknown>>, keys: string[]): string[][] {
  return rows.map((row) => {
    const c = makeReader(row);
    const cells = keys.map((key) => readText(c, key));
    if (c.missing) r.missing = true;
    return cells;
  });
}

// ---------------------------------------------------------------- per-item renderers
// 通用响应措辞只表达「我方响应 / 需人工补充证明材料」，不写具体资质、数字、名称或证明。

const ITEM_BODIES: Record<BidItemId, (r: Reader) => string> = {
  projectOverview: (r) => {
    const summary = readText(r, 'summary');
    const highlights = readList(r, 'highlights');
    return [
      summary, '',
      '**关键亮点**', '', highlights ? bulletList(highlights) : DRAFT_PLACEHOLDER,
    ].join('\n');
  },

  projectInfo: (r) => table(['项目', '内容'], [
    ['项目名称', readText(r, 'projectName')],
    ['项目编号', readText(r, 'projectNumber')],
    ['预算金额', readText(r, 'budget')],
    ['服务期限', readText(r, 'duration')],
    ['实施地点', readText(r, 'location')],
  ]),

  buyerInfo: (r) => table(['项目', '内容'], [
    ['采购人', readText(r, 'buyerName')],
    ['采购代理机构', readText(r, 'agencyName')],
    ['项目联系人', readText(r, 'contactPerson')],
    ['联系电话', readText(r, 'contactPhone')],
  ]),

  serviceRequirements: (r) => {
    const scope = readText(r, 'serviceScope');
    const content = readList(r, 'content');
    const requirements = readList(r, 'requirements');
    return [
      '**服务范围**', '', scope, '',
      '**服务内容清单**', '', content ? orderedList(content) : DRAFT_PLACEHOLDER, '',
      '**服务要求与标准**', '', requirements ? orderedList(requirements) : DRAFT_PLACEHOLDER, '',
      '响应说明：我方将对上述服务范围、服务内容与服务要求逐项响应，具体实施方案与证明材料需人工补充。',
    ].join('\n');
  },

  procurementList: (r) => {
    const items = readRecords(r, 'items');
    const body = items
      ? table(['名称', '数量', '单位', '备注'], textRows(r, items, ['name', 'quantity', 'unit', 'note']))
      : DRAFT_PLACEHOLDER;
    return [body, '', '响应说明：我方将对采购清单所列标的逐项响应，分项报价及明细需人工补充。'].join('\n');
  },

  qualificationReview: (r) => {
    const items = readRecords(r, 'items');
    const body = items
      ? table(['审查因素', '具体要求', '是否强制'], items.map((row) => {
          const c = makeReader(row);
          const cells = [readText(c, 'name'), readText(c, 'requirement'), readBool(c, 'mandatory', '是', '否')];
          if (c.missing) r.missing = true;
          return cells;
        }))
      : DRAFT_PLACEHOLDER;
    return [body, '', '响应说明：我方将逐项对照上述资格审查要求提供响应内容及证明材料（具体证明材料需人工补充）。'].join('\n');
  },

  complianceCheck: (r) => {
    const items = readRecords(r, 'items');
    const body = items
      ? table(['审查项', '审查标准'], textRows(r, items, ['title', 'requirement']))
      : DRAFT_PLACEHOLDER;
    return [body, '', '响应说明：我方将逐项对照上述符合性审查要求提供响应内容及证明材料（具体证明材料需人工补充）。'].join('\n');
  },

  responseFileRequirements: (r) => {
    const deadline = readText(r, 'deadline');
    const items = readRecords(r, 'items');
    const body = items
      ? table(['文件组成', '编制要求'], textRows(r, items, ['name', 'requirement']))
      : DRAFT_PLACEHOLDER;
    return [
      body, '',
      `- 递交截止时间：${oneLine(deadline)}`, '',
      '响应说明：我方将按上述组成及编制要求编制、签署并递交投标响应文件（具体编排与签章安排需人工补充）。',
    ].join('\n');
  },

  keyInfo: (r) => {
    const deadlines = readRecords(r, 'deadlines');
    const contacts = readRecords(r, 'contacts');
    const keyPoints = readList(r, 'keyPoints');
    const deadlineTable = deadlines
      ? table(['节点', '时间', '说明'], textRows(r, deadlines, ['name', 'date', 'note']))
      : DRAFT_PLACEHOLDER;
    const contactTable = contacts
      ? table(['联系人', '电话'], textRows(r, contacts, ['name', 'phone']))
      : DRAFT_PLACEHOLDER;
    return [
      '**关键时间节点**', '', deadlineTable, '',
      '**联系人**', '', contactTable, '',
      '**关键提醒**', '', keyPoints ? bulletList(keyPoints) : DRAFT_PLACEHOLDER,
    ].join('\n');
  },

  marginInfo: (r) => {
    // 解析/归一后，明确“不收保证金”的项目只有 amount 有值，form、deadline 天然为空。不能把这两项和响应措辞
    // 当成缺失事实，否则初稿会一边写着“无”，一边要求填写缴纳形式并承诺缴纳保证金。
    if (isNoBidGuaranteeAmount(r.data.amount)) {
      const amount = (r.data.amount as string).trim();
      const notes = Array.isArray(r.data.notes)
        ? r.data.notes.filter((entry): entry is string => typeof entry === 'string' && entry.trim() !== '').map((entry) => entry.trim())
        : [];
      const kv = table(['项目', '内容'], [
        ['投标保证金金额', amount],
        ['缴纳形式', '不适用（不要求提供投标保证金）'],
        ['缴纳截止时间', '不适用（不要求提供投标保证金）'],
      ]);
      return [
        kv, '',
        ...(notes.length > 0 ? ['**注意事项**', '', bulletList(notes), ''] : []),
        '响应说明：采购文件明确不要求提供投标保证金，本项目无需缴纳投标保证金。',
      ].join('\n');
    }
    const kv = table(['项目', '内容'], [
      ['投标保证金金额', readText(r, 'amount')],
      ['缴纳形式', readText(r, 'form')],
      ['缴纳截止时间', readText(r, 'deadline')],
    ]);
    const notes = readList(r, 'notes');
    return [
      kv, '',
      '**注意事项**', '', notes ? bulletList(notes) : DRAFT_PLACEHOLDER, '',
      '响应说明：我方将按采购文件要求缴纳投标保证金，缴纳凭证需人工补充。',
    ].join('\n');
  },

  evaluationBid: (r) => {
    const method = readText(r, 'method');
    const bidderCount = readText(r, 'bidderCount');
    const notes = readList(r, 'notes');
    return [
      `- 评标方法：${oneLine(method)}`,
      `- 有效投标人家数：${oneLine(bidderCount)}`, '',
      '**评标与定标说明**', '', notes ? bulletList(notes) : DRAFT_PLACEHOLDER,
    ].join('\n');
  },

  techRequirements: (r) => {
    const items = readRecords(r, 'items');
    const body = items
      ? table(['技术条目', '技术要求'], textRows(r, items, ['title', 'requirement']))
      : DRAFT_PLACEHOLDER;
    return [body, '', '响应说明：我方将对上述技术要求逐项响应，具体技术方案及偏离说明需人工补充。'].join('\n');
  },

  businessScoring: (r) => {
    const items = readRecords(r, 'items');
    const body = items
      ? table(['评分因素', '分值', '评分标准'], textRows(r, items, ['item', 'score', 'criteria']))
      : DRAFT_PLACEHOLDER;
    return [body, '', '响应说明：我方将对照上述商务评分标准提供响应内容及证明材料（具体响应内容与证明材料需人工补充）。'].join('\n');
  },

  discardedBids: (r) => {
    const items = readRecords(r, 'items');
    const body = items
      ? table(['序号', '废标情形', '具体描述'], textRows(r, items, ['title', 'description']).map((cells, i) => [String(i + 1), ...cells]))
      : DRAFT_PLACEHOLDER;
    return [body, '', '自查说明：我方将逐项对照上述废标情形开展自查，避免触发相关情形（自查记录需人工补充）。'].join('\n');
  },

  signingProcess: (r) => {
    const steps = readRecords(r, 'steps');
    const notes = readList(r, 'notes');
    const stepTable = steps
      ? table(['序号', '步骤', '说明'], textRows(r, steps, ['step', 'description']).map((cells, i) => [String(i + 1), ...cells]))
      : DRAFT_PLACEHOLDER;
    return [
      stepTable, '',
      '**注意事项**', '', notes ? bulletList(notes) : DRAFT_PLACEHOLDER, '',
      '响应说明：我方知悉中标后的合同签订流程，并将按流程配合完成合同签订（具体时限与安排需人工补充）。',
    ].join('\n');
  },

  terminationCondition: (r) => {
    const conditions = readRecords(r, 'conditions');
    const body = conditions
      ? table(['序号', '终止或解除条件', '描述'], textRows(r, conditions, ['title', 'description']).map((cells, i) => [String(i + 1), ...cells]))
      : DRAFT_PLACEHOLDER;
    return [body, '', '响应说明：我方知悉并接受采购文件关于采购活动终止或合同解除的约定。'].join('\n');
  },

  openBid: (r) => {
    const kv = table(['项目', '内容'], [
      ['开标时间', readText(r, 'time')],
      ['开标地点', readText(r, 'location')],
    ]);
    const notes = readList(r, 'notes');
    return [
      kv, '',
      '**注意事项**', '', notes ? bulletList(notes) : DRAFT_PLACEHOLDER, '',
      '响应说明：我方将按采购文件要求参加开标活动（具体人员安排需人工补充）。',
    ].join('\n');
  },

  agentInfo: (r) => {
    const kv = table(['项目', '内容'], [
      ['代理服务费', readText(r, 'serviceFee')],
      ['支付条款', readText(r, 'paymentTerms')],
    ]);
    const notes = readList(r, 'notes');
    return [
      kv, '',
      '**其他说明**', '', notes ? bulletList(notes) : DRAFT_PLACEHOLDER, '',
      '响应说明：我方知悉上述代理服务费约定，相关支付安排需人工确认。',
    ].join('\n');
  },
};

// ---------------------------------------------------------------- sections

export interface DraftSectionDef {
  id: string;
  title: string;
  sourceItems: BidItemId[];
  /** 章节导语（通用响应措辞，不含事实）。 */
  lead?: string;
  /** 章节固定尾注（如封面上的投标人留空项）。 */
  tail?: string;
}

const COVER_TAIL = [
  '**投标人信息**', '',
  table(['项目', '内容'], [
    ['投标人名称', DRAFT_PLACEHOLDER],
    ['法定代表人（或授权代表）', DRAFT_PLACEHOLDER],
    ['编制日期', DRAFT_PLACEHOLDER],
  ]),
].join('\n');

/** 八章覆盖全部 18 项，每项恰好归属一个章节。 */
export const DRAFT_SECTION_DEFS: readonly DraftSectionDef[] = [
  {
    id: 'cover',
    title: '封面',
    sourceItems: ['projectInfo'],
    tail: COVER_TAIL,
  },
  {
    id: 'project-understanding',
    title: '项目理解与总体响应',
    sourceItems: ['projectOverview', 'buyerInfo'],
    lead: '我方已认真研读采购文件，现就项目理解与总体响应说明如下。',
  },
  {
    id: 'service-response',
    title: '服务需求与采购清单响应',
    sourceItems: ['serviceRequirements', 'procurementList', 'techRequirements'],
    lead: '针对采购文件明确的服务需求、采购清单与技术要求，我方作出如下响应。',
  },
  {
    id: 'qualification-compliance',
    title: '资格与符合性响应',
    sourceItems: ['qualificationReview', 'complianceCheck'],
    lead: '我方将按采购文件要求提供资格审查与符合性审查所需的响应内容及证明材料。',
  },
  {
    id: 'commercial-margin',
    title: '商务评分与保证金响应',
    sourceItems: ['evaluationBid', 'businessScoring', 'marginInfo', 'agentInfo'],
    lead: '我方对评标定标办法、商务评分、投标保证金及代理服务费约定作出如下响应。',
  },
  {
    id: 'submission',
    title: '投标文件编制与递交',
    sourceItems: ['responseFileRequirements', 'keyInfo', 'openBid'],
    lead: '我方将按采购文件要求编制、签署并按时递交投标响应文件。',
  },
  {
    id: 'risk-self-check',
    title: '废标风险自查',
    sourceItems: ['discardedBids'],
    lead: '为防范废标风险，我方对照采购文件列明的废标情形逐项开展自查。',
  },
  {
    id: 'contract-followup',
    title: '合同签订与后续事项',
    sourceItems: ['signingProcess', 'terminationCondition'],
    lead: '我方知悉并接受采购文件关于合同签订流程、采购活动终止及合同解除条件的约定。',
  },
];

const COVERED_ITEMS = DRAFT_SECTION_DEFS.flatMap((s) => s.sourceItems);
const SECTIONS_COVER_ALL_ITEMS = COVERED_ITEMS.length === BID_ITEM_IDS.length
  && new Set(COVERED_ITEMS).size === BID_ITEM_IDS.length
  && BID_ITEM_IDS.every((id) => COVERED_ITEMS.includes(id));
if (!SECTIONS_COVER_ALL_ITEMS) throw new Error('DRAFT_SECTION_DEFS must cover every bid item exactly once');

const LABEL_BY_ID = new Map<string, string>(BID_ITEMS.map((def) => [def.id, def.label]));

// ---------------------------------------------------------------- signature & title

/** 输入签名：sha256(源文件 sha256 + 按 BID_ITEM_IDS 稳定排序的 itemId/status/revision/inputSignature)。 */
export function computeDraftInputSignature(fileSha256: string, items: DraftComposeItem[]): string {
  const byId = new Map(items.map((item) => [item.itemId, item]));
  const lines = [fileSha256];
  for (const id of BID_ITEM_IDS) {
    const item = byId.get(id);
    lines.push(item ? `${item.itemId}|${item.status}|${item.revision}|${item.inputSignature}` : `${id}|absent`);
  }
  return sha256Hex(lines.join('\n'));
}

/** 解析出的真实项目名称：仅结构化结果、非空、非 Mock 占位时采用。 */
function extractedProjectName(itemsById: Map<string, DraftComposeItem>): string | null {
  const info = itemsById.get('projectInfo');
  if (!info || manualTextOf(info) !== null || !isPlainObject(info.resultJson)) return null;
  const raw = info.resultJson.projectName;
  if (typeof raw !== 'string') return null;
  const name = raw.trim();
  if (name === '' || name.includes(MOCK_VALUE_MARKER)) return null;
  return name;
}

function composeTitle(realProjectName: string | null, fallbackProjectName: string): string {
  const extracted = realProjectName?.trim() ?? '';
  const fallback = fallbackProjectName.trim();
  const base = extracted !== '' ? extracted : fallback !== '' ? fallback : '招标项目';
  return `${base}投标响应文件（方案初稿）`;
}

// ---------------------------------------------------------------- compose

function renderItemBlock(itemId: BidItemId, item: DraftComposeItem | undefined): { markdown: string; missing: boolean } {
  const label = LABEL_BY_ID.get(itemId) ?? itemId;
  const heading = `### ${label}`;
  const manualText = manualTextOf(item);
  if (manualText !== null) {
    const note = '> 人工备注：本项为人工修订内容，按原文收录，优先于解析结果。';
    return { markdown: `${heading}\n\n${note}\n\n${manualText}`, missing: false };
  }
  if (item && isPlainObject(item.resultJson)) {
    const r = makeReader(item.resultJson);
    const body = ITEM_BODIES[itemId](r);
    return { markdown: `${heading}\n\n${body}`, missing: r.missing };
  }
  return { markdown: `${heading}\n\n${DRAFT_PLACEHOLDER}`, missing: true };
}

function missingFactsWarning(labels: string[]): string {
  return `以下解析项的解析结果缺失或为空，正文已用「${DRAFT_PLACEHOLDER}」标注，请人工核实补齐后再提交：${labels.join('、')}。`;
}

export function composeDraft(input: ComposeDraftInput): ComposedDraft {
  const byId = new Map<string, DraftComposeItem>();
  for (const item of input.items) byId.set(item.itemId, item);

  const inputSignature = computeDraftInputSignature(input.fileSha256, input.items);
  const title = composeTitle(extractedProjectName(byId), input.projectName);

  // Mock 检测只看权威输入：人工文本，或未被人工文本覆盖的 resultJson。
  let hasMock = false;
  for (const id of BID_ITEM_IDS) {
    const item = byId.get(id);
    if (!item) continue;
    const manualText = manualTextOf(item);
    if (manualText !== null) {
      if (containsMockMarker(manualText)) hasMock = true;
    } else if (isPlainObject(item.resultJson) && containsMockMarker(item.resultJson)) {
      hasMock = true;
    }
  }

  const missingLabels: string[] = [];
  const seenMissing = new Set<string>();
  const sections: BidDraftSection[] = [];
  for (const def of DRAFT_SECTION_DEFS) {
    const parts: string[] = [];
    if (def.lead) parts.push(def.lead);
    for (const itemId of def.sourceItems) {
      const out = renderItemBlock(itemId, byId.get(itemId));
      if (out.missing) {
        const label = LABEL_BY_ID.get(itemId) ?? itemId;
        if (!seenMissing.has(label)) {
          seenMissing.add(label);
          missingLabels.push(label);
        }
      }
      parts.push(out.markdown);
    }
    if (def.tail) parts.push(def.tail);
    sections.push({
      id: def.id,
      title: def.title,
      markdown: parts.join('\n\n'),
      sourceItems: [...def.sourceItems],
    });
  }

  const warnings: string[] = [];
  if (hasMock) warnings.push(DRAFT_MOCK_WARNING);
  if (missingLabels.length > 0) warnings.push(missingFactsWarning(missingLabels));

  const header: string[] = [
    `# ${title}`,
    '',
    `> 本草稿为「方案初稿」，由已确认的招标解析结果按固定模板汇编生成，仅供投标文件编制参考，不构成正式投标文件；标注「${DRAFT_PLACEHOLDER}」的内容须由人工核实补齐后方可提交。`,
  ];
  if (warnings.length > 0) {
    header.push('>', '> **生成提示**');
    for (const warning of warnings) header.push(`> - ${warning}`);
  }
  const markdown = `${[header.join('\n'), ...sections.map((s) => `## ${s.title}\n\n${s.markdown}`)].join('\n\n')}\n`;

  return { title, markdown, sections, warnings, inputSignature };
}
