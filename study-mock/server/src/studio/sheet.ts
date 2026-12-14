/**
 * 物料任务单：一个项目要做哪些物料、每种填了什么、做到哪一步。界面和 Agent 读写的是同一份。
 *
 * 它不是一张新表：就是项目物料清单（projects 的 MaterialRow），工作台用到的内容放在行的 specs.studio 里，
 * 所以项目页、素材归档（/materials/:rowId/complete）看到的仍是同一批行。
 *
 * 规则在这里强制，不靠提示词：
 * - Agent 加进来的行是「待确认」，只有用户能确认；没确认的行不能发起生成；
 * - 每个字段记着是谁填的（项目资料 / 用户 / Agent）；用户亲手填的，Agent 不能改；
 * - 已归档的行 Agent 不能动；用户要重做得先撤回归档；
 * - 每一行有自己的版本号，每次经这里写入加一；修改要带上读到的版本号，对不上就拒绝，不覆盖别人刚改的内容；
 * - 状态是算出来的，不是谁写进去的：缺必填就是「待补内容」，发起生成后内容又变了就是「需要重新生成」。
 */
import { createHash } from 'node:crypto';
import { HttpError } from '../errors.ts';
import { getMaterial, isValidMaterialId } from '../materials.ts';
import { newMaterialRowId, type MaterialRow } from '../projects/store.ts';
import { MATERIALS, MATERIAL_BY_ID, defaultSizeIndex, ratioLabel, sizeLabel, type MaterialSize, type MaterialSpec } from './materials.ts';
import { MATERIAL_PROMPTS, type FieldSpec } from './prompts.ts';
import { FACT_OF, STUDIO_LIMITS, oneLine, projectMaterialId, sizeOf, styleOf, valuesOf, type StudioFacts } from './service.ts';

export type Actor = 'user' | 'agent';
export type ValueSource = 'project' | 'user' | 'agent';
export type SheetState = 'unconfirmed' | 'incomplete' | 'ready' | 'requested' | 'changed' | 'done';

export const STATE_LABEL: Record<SheetState, string> = {
  unconfirmed: '待确认', incomplete: '待补内容', ready: '可以生成', requested: '已发起生成', changed: '内容已改，需要重新生成', done: '已归档',
};
/** 这一行下一步该做什么；done 没有下一步。 */
const NEXT: Record<SheetState, string | null> = {
  unconfirmed: 'confirm', incomplete: 'fill', ready: 'generate', requested: 'archive', changed: 'generate', done: null,
};

export interface StudioRequest {
  at: number;
  by: Actor;
  aspectRatio: string;
  exactRatio: boolean;
  model: string | null;
  visualSpecRevision: number | null;
  /** 发起生成时内容的指纹；之后内容变了就对不上。 */
  contentKey: string;
}
/** 存在 MaterialRow.specs.studio 里的内容。 */
export interface StudioRowSpec {
  v: 1;
  /** 这一行的版本号：经任务单每写一次加一。 */
  rev: number;
  materialId: string;
  size: { index: number } | { custom: MaterialSize };
  values: Record<string, string>;
  sources: Record<string, ValueSource>;
  style: string;
  extra: string;
  addedBy: Actor;
  confirmed: boolean;
  request: StudioRequest | null;
  /** 用户原话里对这种物料的叫法；没有 = 助手自己提议的（用户没点名）。 */
  requestedAs?: string;
}

const bad = (code: string, message: string, status = 400): never => { throw new HttpError(status, code, message); };
const isObj = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);


function sizeFromSpec(material: MaterialSpec, size: StudioRowSpec['size']): MaterialSize {
  if ('custom' in size) return size.custom;
  return material.sizes[size.index] ?? material.sizes[defaultSizeIndex(material)]!;
}

/** 读行里的 specs.studio；没有（项目页或旧流程加的行）就按这种物料的默认值起一份，算用户加的、已确认。 */
export function studioSpecOf(row: MaterialRow): { material: MaterialSpec; spec: StudioRowSpec } | null {
  const raw = isObj(row.specs.studio) ? row.specs.studio as Partial<StudioRowSpec> : null;
  const material = MATERIAL_BY_ID.get(row.materialId);
  if (!material) return null;
  if (raw && raw.v === 1 && isObj(raw.size) && isObj(raw.values) && isObj(raw.sources)) {
    return { material, spec: { ...(raw as StudioRowSpec), rev: typeof raw.rev === 'number' ? raw.rev : 0, materialId: material.id, request: raw.request ?? null } };
  }
  return {
    material,
    spec: { v: 1, rev: 0, materialId: material.id, size: { index: defaultSizeIndex(material) }, values: {}, sources: {}, style: '', extra: '', addedBy: 'user', confirmed: true, request: null },
  };
}

export function contentKey(spec: Pick<StudioRowSpec, 'materialId' | 'size' | 'values' | 'style' | 'extra'>): string {
  const values = Object.fromEntries(Object.entries(spec.values).sort(([a], [b]) => a.localeCompare(b)));
  return createHash('sha256').update(JSON.stringify([spec.materialId, spec.size, values, spec.style, spec.extra])).digest('hex').slice(0, 16);
}

const missingOf = (fields: FieldSpec[], values: Record<string, string>) => fields.filter((f) => f.required && !values[f.key]);

export function stateOf(row: MaterialRow, spec: StudioRowSpec, fields: FieldSpec[]): SheetState {
  if (row.status === 'done' && row.assetId) return 'done';
  if (!spec.confirmed) return 'unconfirmed';
  if (missingOf(fields, spec.values).length > 0) return 'incomplete';
  if (spec.request) return spec.request.contentKey === contentKey(spec) ? 'requested' : 'changed';
  return 'ready';
}

export function itemView(row: MaterialRow) {
  const studio = studioSpecOf(row);
  if (!studio) {
    return {
      rowId: row.id, supported: false as const, projectMaterialId: row.materialId, name: getMaterial(row.materialId)?.name ?? row.materialId,
      quantity: row.quantity, assetId: row.assetId, archived: row.status === 'done' && Boolean(row.assetId),
      note: '图像工作台还没有这种物料的规格，不能在这里生成',
    };
  }
  const { material, spec } = studio;
  const fields = MATERIAL_PROMPTS[material.id]!.fields;
  const size = sizeFromSpec(material, spec.size);
  const state = stateOf(row, spec, fields);
  return {
    rowId: row.id, supported: true as const,
    materialId: material.id, projectMaterialId: row.materialId, name: material.name, quantity: row.quantity,
    size: { ...size, text: sizeLabel(size), ratio: ratioLabel(size), ...('custom' in spec.size ? { custom: true } : { index: spec.size.index }) },
    values: spec.values, sources: spec.sources, style: spec.style, extra: spec.extra,
    missing: missingOf(fields, spec.values).map((f) => ({ key: f.key, label: f.label })),
    addedBy: spec.addedBy, confirmed: spec.confirmed,
    /** 助手加的行：用户点名要的（带原话里的叫法），还是助手自己提议的（null）。 */
    requestedAs: spec.requestedAs ?? null,
    state, stateLabel: STATE_LABEL[state], next: NEXT[state],
    /** 已归档之后内容又改过：成品和清单上的内容可能对不上。 */
    changedAfterArchive: state === 'done' && spec.request !== null && spec.request.contentKey !== contentKey(spec),
    request: spec.request, assetId: row.assetId, revision: spec.rev,
  };
}
export type SheetItem = ReturnType<typeof itemView>;

export function sheetView(rows: MaterialRow[], visual: { specRevision: number | null; hasHero: boolean }) {
  const items = rows.map(itemView);
  const counts = { total: items.length, unconfirmed: 0, incomplete: 0, ready: 0, requested: 0, changed: 0, done: 0, unsupported: 0 };
  for (const item of items) {
    if (item.supported) counts[item.state] += 1;
    else counts.unsupported += 1;
  }
  return { items, counts, visual };
}

function quantityOf(raw: unknown, fallback: number): number {
  if (raw === undefined || raw === null) return fallback;
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 1 || raw > 10000) return bad('invalid_sheet', '份数需要是 1 到 10000 的整数');
  return raw;
}

function textOf(raw: unknown, max: number, what: string): string {
  if (raw === undefined || raw === null) return '';
  if (typeof raw !== 'string') return bad('invalid_sheet', `${what}需要是文字`);
  const text = oneLine(raw);
  return [...text].length > max ? bad('field_too_long', `${what}最多 ${max} 个字`) : text;
}

/** 行里能放的内容有 2KB 上限（和项目物料清单一致）；超了如实拒绝，不截断。 */
function specsWith(row: Pick<MaterialRow, 'specs'>, spec: StudioRowSpec): Record<string, unknown> {
  const specs = { ...row.specs, studio: spec };
  if (JSON.stringify(specs).length > 2048) return bad('sheet_too_large', '这一行填的内容太多，请精简补充要求或文字内容');
  return specs;
}

/**
 * 来源按事实认定，不按谁提交的：Agent 填的内容如果和项目资料里的某一项一字不差，它就是项目资料，不算 Agent 写的。
 * 这样「Agent 写了什么」只剩下它自己拿主意的那部分，用户核对时看这些就够了。
 */
function sourceOf(value: string, actor: Actor, facts: StudioFacts | null): ValueSource {
  if (actor !== 'agent' || !facts) return actor;
  return Object.values(FACT_OF).some((read) => oneLine(read(facts) ?? '') === value) ? 'project' : 'agent';
}

/** 用户平时怎么叫这些物料。用来核对「用户点名要的」和「助手往清单里加的」是不是同一种。 */
const ALIASES: Record<string, string[]> = {
  banner: ['条幅', '横幅'], backdrop: ['背景板', '背景墙', '签到墙', '舞台背景'], flag: ['队旗', '营旗', '旗'],
  sign: ['手举牌', '手牌', '举牌'], rollup: ['易拉宝', '展架'], badge: ['胸牌', '工作证', '吊牌', '证件'],
  wristband: ['手环', '腕带'], certificate: ['证书'], award: ['奖状'], 'tent-card': ['桌牌', '座签', '台卡'],
  handbook: ['手册封面', '手册'], itinerary: ['行程单', '行程表'], checkin: ['任务卡', '打卡'],
  poster: ['海报'], social: ['朋友圈', '公众号头图', '长图', '海报'],
};
const squash = (text: string) => text.replace(/[\s，。、,.;；:：!！?？「」『』"'“”‘’（）()·\-—/]+/g, '');

/**
 * 助手不能拿一种物料顶替用户点名要的另一种。助手要说明用户原话里管它叫什么（requestedAs）；
 * 叫法和这种物料对不上（用户要「车头牌」，加的是手举牌）就拒绝。用户同意换一种时，由用户自己在清单里加。
 * 没有 requestedAs 表示这是助手自己提议的（用户没点名），照常是待确认。
 */
function requestedAsOf(material: MaterialSpec, raw: unknown, actor: Actor): string {
  if (raw === undefined || raw === null || raw === '') return '';
  if (typeof raw !== 'string') return bad('invalid_sheet', 'requestedAs 需要是文字：用户原话里对这种物料的叫法');
  const said = oneLine(raw).slice(0, 40);
  if (actor !== 'agent') return said;
  const names = [...material.name.split('/').map((n) => squash(n)), ...(ALIASES[material.id] ?? [])];
  const wanted = squash(said);
  if (!names.some((name) => wanted.includes(name) || name.includes(wanted))) {
    return bad('material_mismatch', `用户要的是「${said}」，「${material.name}」不是同一种物料，不能拿它顶替。图像工作台没有「${said}」时，如实告诉用户现在做不了。用户明确同意换成${material.name}时，请用户自己在图像工作台的物料清单里加这一行。不要换一个叫法重试。`, 409);
  }
  return said;
}

/**
 * 助手填进清单的文字要有出处：要么是项目资料里的，要么是用户原话里的（evidence 里给出那句话，文字要逐字出现在里面）。
 * 这些字会印出来——助手自己起的队名、编的口号不能直接进清单；想给建议，写在回复里让用户挑。
 * 有固定选项的字段（轮廓、身份类型）不要求逐字出处。
 */
function requireEvidence(material: MaterialSpec, fields: FieldSpec[], values: Record<string, string>, keys: string[], evidenceRaw: unknown, facts: StudioFacts | null, actor: Actor): void {
  if (actor !== 'agent') return;
  if (evidenceRaw !== undefined && evidenceRaw !== null && !isObj(evidenceRaw)) bad('invalid_sheet', 'evidence 需要是「字段 key → 用户原话」的对象');
  const evidence = (evidenceRaw ?? {}) as Record<string, unknown>;
  const known = facts ? Object.values(FACT_OF).map((read) => oneLine(read(facts) ?? '')).filter(Boolean).sort((a, b) => b.length - a.length) : [];
  const missing: string[] = [];
  for (const key of keys) {
    const field = fields.find((f) => f.key === key)!;
    const value = values[key];
    if (!value || field.options) continue;
    // 去掉其中属于项目资料的部分，剩下的每一段都要在用户原话里找得到。
    let rest = value;
    for (const fact of known) rest = rest.split(fact).join(' ');
    const fragments = rest.split(/[\s，。、,.;；:：!！?？「」『』"'“”‘’（）()·\-—/]+/).filter(Boolean);
    if (fragments.length === 0) continue;
    const said = typeof evidence[key] === 'string' ? squash(evidence[key] as string) : '';
    if (!said || !fragments.every((fragment) => said.includes(fragment))) missing.push(`${key}（${field.label}）「${value}」`);
  }
  if (missing.length > 0) {
    bad('value_without_evidence', `「${material.name}」的这些内容没有出处：${missing.join('、')}。清单上的文字会印出来，只能填项目资料里有的，或用户原话里说过的——后者在 evidence 里给出用户那句原话，文字要逐字出现在原话里。用户没说过的内容留空（这一行会显示「待补内容」），想给建议就写在回复里让用户挑。不要编一句原话。`);
  }
}

export const SHEET_LIMITS = { addAtOnce: 20, rows: 60 } as const;

/** 新加的行。Agent 加的是「待确认」；空着的字段从项目资料带入并记下来源。 */
export function newRows(raw: unknown, actor: Actor, facts: StudioFacts, existing: number, now: number): MaterialRow[] {
  if (!Array.isArray(raw) || raw.length === 0) return bad('invalid_sheet', 'items 需要是非空列表');
  if (raw.length > SHEET_LIMITS.addAtOnce) return bad('invalid_sheet', `一次最多加 ${SHEET_LIMITS.addAtOnce} 种物料`);
  if (existing + raw.length > SHEET_LIMITS.rows) return bad('sheet_full', `一个项目的物料清单最多 ${SHEET_LIMITS.rows} 行`);
  return raw.map((entry) => {
    if (!isObj(entry)) return bad('invalid_sheet', 'items 的每一项需要是对象');
    const materialId = typeof entry.materialId === 'string' ? entry.materialId : '';
    const material = MATERIAL_BY_ID.get(materialId);
    const fields = MATERIAL_PROMPTS[materialId]?.fields;
    // 物料清单里有、图像工作台还做不了的物料（车贴、招生简章……）：如实说做不了，不当成「没有这个物料」。
    if (!material && isValidMaterialId(materialId)) {
      return bad('unsupported_material', `「${getMaterial(materialId)!.name}」在图像工作台里还没有规格，不能加进物料清单生成。请如实告诉用户现在做不了；不要拿别的物料顶替。图像工作台能做的：${MATERIALS.filter((m) => projectMaterialId(m.id)).map((m) => `${m.id}（${m.name}）`).join('、')}`);
    }
    if (!material || !fields) return bad('unknown_material', `没有物料 ${materialId || '（空）'}。可用的物料：${MATERIALS.map((m) => `${m.id}（${m.name}）`).join('、')}`);
    const rowMaterialId = projectMaterialId(material.id);
    if (!rowMaterialId) return bad('not_a_sheet_material', `${material.name}不放进物料清单：它在图像工作台里生成后设为项目主视觉`);
    const requestedAs = requestedAsOf(material, entry.requestedAs, actor);
    const size = sizeOf(material, entry);
    const values = valuesOf(material, fields, entry.values);
    requireEvidence(material, fields, values, Object.keys(values), entry.evidence, facts, actor);
    const sources: Record<string, ValueSource> = Object.fromEntries(Object.entries(values).map(([key, value]) => [key, sourceOf(value, actor, facts)]));
    for (const field of fields) {
      if (!field.from || values[field.key]) continue;
      const fact = oneLine(FACT_OF[field.from](facts) ?? '');
      if (!fact || (field.max !== undefined && [...fact].length > field.max)) continue;
      values[field.key] = fact;
      sources[field.key] = 'project';
    }
    const spec: StudioRowSpec = {
      v: 1, rev: 1, materialId: material.id,
      size: entry.customSize !== undefined ? { custom: size } : { index: material.sizes.indexOf(size) },
      values, sources, style: styleOf(entry.style), extra: textOf(entry.extra, STUDIO_LIMITS.extra, '补充要求'),
      addedBy: actor, confirmed: actor === 'user', request: null,
      ...(requestedAs ? { requestedAs } : {}),
    };
    return {
      id: newMaterialRowId(), materialId: rowMaterialId, quantity: quantityOf(entry.quantity, 1),
      specs: specsWith({ specs: {} }, spec), status: 'pending' as const, taskId: null, assetId: null, createdAt: now, updatedAt: now,
    };
  });
}

function requireStudio(row: MaterialRow) {
  return studioSpecOf(row) ?? bad('unsupported_material', '图像工作台还没有这种物料的规格，不能在这里编辑或生成', 409);
}

function assertFresh(spec: StudioRowSpec, expectedRevision: unknown): void {
  if (typeof expectedRevision !== 'number') bad('invalid_sheet', '需要带上 expectedRevision（你读到的这一行的 revision）');
  if (expectedRevision !== spec.rev) bad('sheet_conflict', `这一行已经是第 ${spec.rev} 版，你依据的是第 ${String(expectedRevision)} 版。请重新读取物料清单后再改。`, 409);
}

/** 改一行的内容。返回要写回去的 patch；没有任何变化时返回 null。 */
export function editRow(row: MaterialRow, body: Record<string, unknown>, actor: Actor, facts: StudioFacts | null = null): { quantity?: number; specs?: Record<string, unknown> } | null {
  const { material, spec } = requireStudio(row);
  const fields = MATERIAL_PROMPTS[material.id]!.fields;
  assertFresh(spec, body.expectedRevision);
  if (actor === 'agent' && row.status === 'done' && row.assetId) bad('archived_row', '这一行已经归档，助手不能再改；需要用户先撤回归档', 409);

  const next: StudioRowSpec = { ...spec, values: { ...spec.values }, sources: { ...spec.sources } };
  if (body.values !== undefined) {
    if (!isObj(body.values)) return bad('invalid_sheet', 'values 需要是「字段 key → 文字」的对象');
    // 空字符串 = 清空这个字段；valuesOf 只校验非空的那些。
    const cleared = Object.entries(body.values).filter(([, value]) => typeof value === 'string' && value.trim() === '').map(([key]) => key);
    const incoming = valuesOf(material, fields, body.values);
    const stray = cleared.find((key) => !fields.some((f) => f.key === key));
    if (stray) return bad('unknown_field', `「${material.name}」没有字段 ${stray}。可用的字段：${fields.map((f) => `${f.key}（${f.label}）`).join('、')}`);
    const touched = [...Object.keys(incoming), ...cleared].filter((key) => (incoming[key] ?? '') !== (spec.values[key] ?? ''));
    if (actor === 'agent') {
      const owned = touched.filter((key) => spec.sources[key] === 'user');
      if (owned.length > 0) {
        return bad('user_owned', `这些内容是用户亲手填的，助手不能改：${owned.map((key) => fields.find((f) => f.key === key)!.label).join('、')}。需要改请先问用户，由用户在物料清单里改。`, 409);
      }
    }
    requireEvidence(material, fields, incoming, touched.filter((key) => incoming[key]), body.evidence, facts, actor);
    for (const key of touched) {
      if (incoming[key]) { next.values[key] = incoming[key]!; next.sources[key] = sourceOf(incoming[key]!, actor, facts); }
      else { delete next.values[key]; delete next.sources[key]; }
    }
  }
  if (body.customSize !== undefined) next.size = { custom: sizeOf(material, body) };
  else if (body.sizeIndex !== undefined) next.size = { index: material.sizes.indexOf(sizeOf(material, body)) };
  if (body.style !== undefined) next.style = styleOf(body.style);
  if (body.extra !== undefined) next.extra = textOf(body.extra, STUDIO_LIMITS.extra, '补充要求');
  const quantity = quantityOf(body.quantity, row.quantity);

  if (JSON.stringify(next) === JSON.stringify(spec) && quantity === row.quantity) return null;
  return { ...(quantity !== row.quantity ? { quantity } : {}), specs: specsWith(row, { ...next, rev: spec.rev + 1 }) };
}

/** 用户确认 Agent 提议的行。 */
export function confirmRow(row: MaterialRow, actor: Actor, expectedRevision?: unknown): { specs: Record<string, unknown> } | null {
  if (actor !== 'user') bad('user_only', '确认物料清单只能由用户在界面上操作', 403);
  const { spec } = requireStudio(row);
  if (expectedRevision !== undefined) assertFresh(spec, expectedRevision);
  return spec.confirmed ? null : { specs: specsWith(row, { ...spec, rev: spec.rev + 1, confirmed: true }) };
}

/** 发起生成前的检查：已确认、没归档。内容是否填全由提示词拼装那一步检查。 */
export function requestInput(row: MaterialRow, actor: Actor, expectedRevision?: unknown) {
  const { material, spec } = requireStudio(row);
  if (expectedRevision !== undefined) assertFresh(spec, expectedRevision);
  if (row.status === 'done' && row.assetId) {
    bad('archived_row', actor === 'agent' ? '这一行已经归档，助手不能重做；需要用户先撤回归档' : '这一行已经归档；要重做请先撤回归档', 409);
  }
  if (!spec.confirmed) bad('unconfirmed_row', `「${material.name}」还没有经用户确认，不能生成。请用户先在物料清单里确认。`, 409);
  return {
    material, spec,
    body: {
      materialId: material.id,
      ...('custom' in spec.size ? { customSize: spec.size.custom } : { sizeIndex: spec.size.index }),
      values: spec.values, style: spec.style, extra: spec.extra,
      // 清单上的内容就是全部：这里不再从项目资料带入，免得发出去的和清单上看到的不一样。
      fillFromProject: false,
    },
  };
}

export function withRequest(row: MaterialRow, spec: StudioRowSpec, request: Omit<StudioRequest, 'contentKey'>): { specs: Record<string, unknown> } {
  return { specs: specsWith(row, { ...spec, rev: spec.rev + 1, request: { ...request, contentKey: contentKey(spec) } }) };
}

/** 用户撤回归档：只解除这一行和成品的关联；成品文件仍在素材中心，不删除。没归档时返回 null。 */
export function reopenRow(row: MaterialRow, body: Record<string, unknown>, actor: Actor): { status: 'pending'; assetId: null; specs: Record<string, unknown> } | null {
  if (actor !== 'user') bad('user_only', '撤回归档只能由用户在界面上操作', 403);
  const { spec } = requireStudio(row);
  assertFresh(spec, body.expectedRevision);
  if (!(row.status === 'done' && row.assetId)) return null;
  return { status: 'pending', assetId: null, specs: specsWith(row, { ...spec, rev: spec.rev + 1 }) };
}

/**
 * 给埋点用的两个数：这次写入里，Agent 新填或改了几个字段；用户改掉或清空了几个原本是 Agent 填的字段。
 * 后者除以前者的累计，就是「Agent 写的内容有多少被用户改掉」。只数个数，不带内容。
 */
export function fieldStats(before: StudioRowSpec | null, after: StudioRowSpec, actor: Actor): { agentFieldsWritten: number; agentFieldsOverwritten: number } {
  const keys = new Set([...Object.keys(before?.values ?? {}), ...Object.keys(after.values)]);
  let agentFieldsWritten = 0;
  let agentFieldsOverwritten = 0;
  for (const key of keys) {
    const changed = (before?.values[key] ?? '') !== (after.values[key] ?? '');
    if (!changed) continue;
    if (actor === 'agent' && after.sources[key] === 'agent') agentFieldsWritten += 1;
    if (actor === 'user' && before?.sources[key] === 'agent') agentFieldsOverwritten += 1;
  }
  return { agentFieldsWritten, agentFieldsOverwritten };
}
