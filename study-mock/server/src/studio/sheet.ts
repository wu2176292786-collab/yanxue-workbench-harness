import { artworkEnabled } from './artwork.ts';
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
 * - 助手要生成，得先有用户批准的「生成批次」：批准了哪几行就只能做哪几行，每行只能发起一次（见文件末尾）；
 * - 状态是算出来的，不是谁写进去的：缺必填就是「待补内容」，发起生成后内容又变了就是「需要重新生成」。
 */
import { createHash } from 'node:crypto';
import { HttpError } from '../errors.ts';
import { getMaterial, isValidMaterialId } from '../materials.ts';
import { newMaterialRowId, type MaterialRow } from '../projects/store.ts';
import { MATERIALS, MATERIAL_BY_ID, defaultSizeIndex, ratioLabel, sizeLabel, type MaterialSize, type MaterialSpec } from './materials.ts';
import { MATERIAL_PROMPTS, type FieldSpec } from './prompts.ts';
import { checkOutput, type OutputCheck } from './check.ts';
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
  /**
   * 这一行在用户批准的哪个生成批次里（见下面的「生成批次」）。approvedKey 是批准那一刻内容的指纹：
   * 之后内容变了，这份批准就不算数；claimedAt 是助手按这份批准发起生成的时间，一行只能发起一次。
   */
  run?: {
    id: string;
    approvedAt: number;
    approvedKey: string;
    background?: {
      price: number;
      order: number;
      count: number;
      heroSetAt?: number;
      state: 'queued' | 'running' | 'candidate' | 'failed' | 'unknown' | 'stopped';
      reason?: string;
      rawUrl?: string;
      candidateAssetId?: string;
    };
    claimedAt: number | null;
    /** Approved generation context. Dispatch recomputes the prompt and these inputs; any drift invalidates approval. */
    inputs?: {
      model: string;
      ratios: string[];
      scenePlan: unknown | null;
      useHero: boolean;
      visualSpecRevision: number | null;
      heroAssetId: string | null;
    };
    /** sha256 of the exact generation request approved for this row. */
    generationKey?: string;
  };
  /** 归档时的出稿自检结果（./check.ts）；撤回归档后清掉。 */
  check?: OutputCheck;
}

const bad = (code: string, message: string, status = 400): never => { throw new HttpError(status, code, message); };
const isObj = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);


export function sizeFromSpec(material: MaterialSpec, size: StudioRowSpec['size']): MaterialSize {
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

/** Canonical fingerprint of the exact paid-generation request approved for a row. */
export function generationKey(input: {
  materialId: string;
  prompt: string;
  aspectRatio: string;
  exactRatio: boolean;
  model: string;
  visualSpecRevision: number | null;
  heroAssetId: string | null;
  unitPrice?: number;
  scenePlan?: unknown;
}): string {
  // scenePlan 直接进提示词；只按快照规范化，内容语义在批准时已经由批准方承担。
  const scenePlan = input.scenePlan === undefined || input.scenePlan === null ? null : JSON.parse(JSON.stringify(input.scenePlan));
  return createHash('sha256').update(JSON.stringify([
    'studio-generation-v1', input.materialId, input.prompt, input.aspectRatio, input.exactRatio,
    input.model, input.visualSpecRevision, input.heroAssetId, scenePlan, ...(input.unitPrice === undefined ? [] : [input.unitPrice]),
  ])).digest('hex');
}

/**
 * 批准写入时把服务端权威生图指纹钉进批次快照。
 * 指纹在路由层按最终提示词算出；缺了它这份批准不能派发，避免旧格式被当成有效授权。
 */
export function withGenerationKey(specs: Record<string, unknown>, key: string): Record<string, unknown> {
  const studio = isObj(specs.studio) ? { ...(specs.studio as Record<string, unknown>) } : null;
  if (studio === null || !isObj(studio.run)) {
    bad('invalid_sheet', '生成批次缺少服务端快照，不能批准');
  }
  studio!.run = { ...(studio!.run as Record<string, unknown>), generationKey: key };
  return { ...specs, studio };
}

const missingOf = (fields: FieldSpec[], values: Record<string, string>) => fields.filter((f) => f.required && !values[f.key]);

export function stateOf(row: MaterialRow, spec: StudioRowSpec, fields: FieldSpec[]): SheetState {
  if (row.status === 'done' && row.assetId) return 'done';
  if (!spec.confirmed) return 'unconfirmed';
  if (missingOf(fields, spec.values).length > 0) return 'incomplete';
  if (spec.request) return spec.request.contentKey === contentKey(spec) ? 'requested' : 'changed';
  return 'ready';
}

// Persisted claim never expires. Only its presentation changes after the worker deadline.
export function backgroundOf(run: StudioRowSpec['run'], now = Date.now()) {
  const bg = run?.background;
  if (bg?.state === 'running' && run?.claimedAt != null && now - run.claimedAt >= 15 * 60_000)
    return { ...bg, state: 'unknown' as const, reason: '结果超时，请核对素材中心和积分记录，勿重复生成' };
  return bg;
}

export function itemView(row: MaterialRow) {
  const studio = studioSpecOf(row);
  const accepted = row.specs.acceptance;
  const acceptance = row.status === 'done' && row.assetId && isObj(accepted) && accepted.by === 'user' && accepted.assetId === row.assetId && typeof accepted.at === 'number' && typeof accepted.reviewKey === 'string'
    ? { by: 'user' as const, at: accepted.at, acceptedWarnings: accepted.acceptedWarnings === true, ...(accepted.printMode==='ink'?{vector:true}:{}) } : null;
  if (!studio) {
    return {
      rowId: row.id, supported: false as const, projectMaterialId: row.materialId, name: getMaterial(row.materialId)?.name ?? row.materialId,
      quantity: row.quantity, assetId: row.assetId, acceptance, archived: row.status === 'done' && Boolean(row.assetId),
      note: '图像工作台还没有这种物料的规格，不能在这里生成',
    };
  }
  const { material, spec } = studio;
  const fields = MATERIAL_PROMPTS[material.id]!.fields;
  const size = sizeFromSpec(material, spec.size);
  const state = stateOf(row, spec, fields);
  return {
    rowId: row.id, supported: true as const, artworkEnabled: artworkEnabled(),
    materialId: material.id, projectMaterialId: row.materialId, name: material.name, quantity: row.quantity,
    size: { ...size, text: sizeLabel(size), ratio: ratioLabel(size), ...('custom' in spec.size ? { custom: true } : { index: spec.size.index }) },
    values: spec.values, sources: spec.sources, style: spec.style, extra: spec.extra,
    missing: missingOf(fields, spec.values).map((f) => ({ key: f.key, label: f.label })),
    addedBy: spec.addedBy, confirmed: spec.confirmed,
    /** 助手加的行：用户点名要的（带原话里的叫法），还是助手自己提议的（null）。 */
    requestedAs: spec.requestedAs ?? null,
    acceptance,
    /** 归档的那张图的自检结果；只在已归档时有意义。 */
    check: row.status === 'done' && row.assetId && spec.check?.assetId === row.assetId ? spec.check : null,
    /** 这一行在不在用户批准的生成批次里；claimed = 助手已经按这份批准发起过生成。内容在批准后改过时 valid 为 false。 */
    run: spec.run ? {
      id: spec.run.id, claimed: spec.run.claimedAt !== null, valid: spec.run.approvedKey === contentKey(spec) &&
        !['failed','stopped','unknown'].includes(backgroundOf(spec.run)?.state??''),
      ...(spec.run.background ? { background: backgroundOf(spec.run) } : {}),
      ...(spec.run.inputs ? { inputs: { model: spec.run.inputs.model, useHero: spec.run.inputs.useHero, heroAssetId: spec.run.inputs.heroAssetId } } : {}),
    } : null,
    state, stateLabel: state!=='done' && spec.run?.background && spec.run.approvedKey===contentKey(spec)
      ? ({queued:'后台排队中',running:'后台生成中',candidate:'待验收',failed:'生成未完成',unknown:'结果待核对',stopped:'已停止'} as const)[backgroundOf(spec.run)!.state]
      : STATE_LABEL[state], next: NEXT[state],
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
  return { items, counts, visual, run: runView(items) };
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
  // 后端生成的自检、验收记录单独计，不挤占设计内容的 2KB 空间。
  const { acceptance: _acceptance, composite: _composite, ...content } = specs as Record<string, unknown>;
  const { check: _check, ...design } = spec;
  if (design.run?.background) design.run = { ...design.run, background: undefined };
  if (JSON.stringify({ ...content, studio: design }).length > 2048) return bad('sheet_too_large', '这一行填的内容太多，请精简补充要求或文字内容');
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
  const factOf = (from: keyof typeof FACT_OF) => (facts ? oneLine(FACT_OF[from](facts) ?? '') : '');
  const allFacts = (Object.keys(FACT_OF) as (keyof typeof FACT_OF)[]).map(factOf).filter(Boolean);
  const missing: string[] = [];
  for (const key of keys) {
    const field = fields.find((f) => f.key === key)!;
    const value = values[key];
    if (!value || field.options) continue;
    const said = typeof evidence[key] === 'string' ? squash(evidence[key] as string) : '';
    // 项目资料只在它本来对应的字段上直接算出处（学校名填「学校」、项目名填「营名」）。
    // 把项目名填进队名、把主题填进口号，是助手在替用户拿主意：得有用户的话（evidence）才行。
    const known = (said ? allFacts : field.from ? [factOf(field.from)].filter(Boolean) : []).sort((a, b) => b.length - a.length);
    // 去掉其中属于项目资料的部分，剩下的每一段都要在用户原话里找得到。
    let rest = value;
    for (const fact of known) rest = rest.split(fact).join(' ');
    const fragments = rest.split(/[\s，。、,.;；:：!！?？「」『』"'“”‘’（）()·\-—/]+/).filter(Boolean);
    if (fragments.length === 0) continue;
    if (!said || !fragments.every((fragment) => said.includes(fragment))) missing.push(`${key}（${field.label}）「${value}」`);
  }
  if (missing.length > 0) {
    bad('value_without_evidence', `「${material.name}」的这些内容没有出处：${missing.join('、')}。清单上的文字会印出来，只能填项目资料里有的，或用户原话里说过的——后者在 evidence 里给出用户那句原话，文字要逐字出现在原话里。用户没说过的内容留空（这一行会显示「待补内容」），想给建议就写在回复里让用户挑。不要编一句原话。`);
  }
}

/**
 * 「补充要求」会原样进提示词，等于改了这张图要做成什么。助手写它同样要有用户的话：
 * 不然它可以加一块背景板，在补充要求里写「做成车头牌」，绕过「不能顶替」。
 */
function requireExtraEvidence(material: MaterialSpec, extra: string, evidenceRaw: unknown, actor: Actor): void {
  if (actor !== 'agent' || !extra) return;
  const said = isObj(evidenceRaw) && typeof evidenceRaw.extra === 'string' ? squash(evidenceRaw.extra) : '';
  const fragments = extra.split(/[\s，。、,.;；:：!！?？「」『』"'“”‘’（）()·\-—/]+/).filter(Boolean);
  if (!said || !fragments.every((fragment) => said.includes(fragment))) {
    bad('value_without_evidence', `「${material.name}」的补充要求没有出处。补充要求会原样写进生图提示词，只能填用户原话里说过的要求——在 evidence.extra 里给出用户那句原话，文字要逐字出现在原话里。用户没提的要求不要加；想建议，写在回复里。不要用补充要求把这种物料改成另一种东西。`);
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
    requireExtraEvidence(material, textOf(entry.extra, STUDIO_LIMITS.extra, '补充要求'), entry.evidence, actor);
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
  if (body.extra !== undefined && next.extra !== spec.extra) requireExtraEvidence(material, next.extra, body.evidence, actor);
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

/** 预览提示词前的检查：已确认、没归档。内容是否填全由提示词拼装那一步检查。 */
export function requestInput(row: MaterialRow, actor: Actor, expectedRevision?: unknown) {
  const { material, spec } = requireStudio(row);
  if (expectedRevision !== undefined) assertFresh(spec, expectedRevision);
  if (row.status === 'done' && row.assetId) {
    bad('archived_row', actor === 'agent' ? '这一行已经归档，助手不能重做；需要用户先撤回归档' : '这一行已经归档；要重做请先撤回归档', 409);
  }
  if (!spec.confirmed) bad('unconfirmed_row', `「${material.name}」还没有经用户确认，不能生成。请用户先在物料清单里确认。`, 409);
  // 助手预览只读，不再记「已发起」：真正花钱的是一次性派单，派发在那里消费批准。
  // 用户自己在界面上点生成不受批次限制，仍由这里记下发起时间。
  let claim: 'new' | 'repeat' | null = null;
  if (actor === 'agent') {
    const run = spec.run;
    if (!run) bad('not_approved', `「${material.name}」不在用户批准的生成批次里，助手不能发起生成。请告诉用户这次要生成哪几行、一共几张，由用户在图像工作台的物料清单里勾选这些行并点「交给助手生成」。不要重试，也不要直接调用生图工具。`, 409);
    if (run!.approvedKey !== contentKey(spec)) bad('approval_outdated', `「${material.name}」的内容在用户批准之后改过，之前的批准不算数了。请用户核对后重新批准。`, 409);
    if (run!.claimedAt !== null) bad('already_dispatched', `「${material.name}」已经按这份批准派发过一次，预览没有意义。不要重复生成，避免重复扣费。`, 409);
  }
  return {
    material, spec, claim,
    body: {
      materialId: material.id,
      ...('custom' in spec.size ? { customSize: spec.size.custom } : { sizeIndex: spec.size.index }),
      values: spec.values, style: spec.style, extra: spec.extra,
      // 清单上的内容就是全部：这里不再从项目资料带入，免得发出去的和清单上看到的不一样。
      fillFromProject: false,
    },
  };
}

/** Validate that a row may consume its approved one-shot generation right now. */
export function dispatchInput(row: MaterialRow, actor: Actor): { material: MaterialSpec; spec: StudioRowSpec; run: NonNullable<StudioRowSpec['run']> } {
  const { material, spec } = requireStudio(row);
  if (actor !== 'agent') bad('agent_only', '一次性生成派单只供助手工具使用', 403);
  if (row.status === 'done' && row.assetId) bad('archived_row', '这一行已经归档，不能再次派发；需要用户先撤回归档', 409);
  if (!spec.confirmed) bad('unconfirmed_row', `「${material.name}」还没有经用户确认，不能生成。请用户先在物料清单里确认。`, 409);
  if (!spec.run) bad('not_approved', `「${material.name}」不在用户批准的生成批次里，助手不能发起生成。请告诉用户这次要生成哪几行、一共几张，由用户在图像工作台的物料清单里勾选这些行并点「交给助手生成」。不要重试，也不要直接调用生图工具。`, 409);
  const run = spec.run!;
  if (run.approvedKey !== contentKey(spec)) bad('approval_outdated', `「${material.name}」的内容在用户批准之后改过，之前的批准不算数了。请用户核对后重新批准。`, 409);
  if (run.claimedAt !== null) bad('already_dispatched', `「${material.name}」已经按这份批准派发过一次。只有确认上一次没有提交到生图通道时，才能请用户撤回归档或重新批准后重做；不要重复生成，避免重复扣费。`, 409);
  if (!run.inputs || typeof run.generationKey !== 'string') bad('approval_outdated', '这份批准来自旧版流程，缺少派单所需的模型与参数指纹；请用户重新批准', 409);
  return { material, spec, run };
}

/** Mark the one-shot approval as consumed. Written only after all authoritative inputs are recomputed. */
export function withDispatch(row: MaterialRow, spec: StudioRowSpec, run: NonNullable<StudioRowSpec['run']>, request: Omit<StudioRequest, 'contentKey'>): { specs: Record<string, unknown> } {
  const claimed = { ...run, claimedAt: request.at,
    ...(run.background ? {background: {...run.background, state:'running' as const}} : {}) };
  return { specs: specsWith(row, { ...spec, rev: spec.rev + 1, request: { ...request, contentKey: contentKey(spec) }, run: claimed }) };
}

export function withRequest(row: MaterialRow, spec: StudioRowSpec, request: Omit<StudioRequest, 'contentKey'>, claim: 'new' | 'repeat' | null = null): { specs: Record<string, unknown> } {
  const run = claim === 'new' && spec.run ? { ...spec.run, claimedAt: request.at } : spec.run;
  return { specs: specsWith(row, { ...spec, rev: spec.rev + 1, request: { ...request, contentKey: contentKey(spec) }, ...(run ? { run } : {}) }) };
}

/** 用户撤回归档：只解除这一行和成品的关联；成品文件仍在素材中心，不删除。没归档时返回 null。 */
export function reopenRow(row: MaterialRow, body: Record<string, unknown>, actor: Actor): { status: 'pending'; assetId: null; specs: Record<string, unknown> } | null {
  if (actor !== 'user') bad('user_only', '撤回归档只能由用户在界面上操作', 403);
  const { spec } = requireStudio(row);
  assertFresh(spec, body.expectedRevision);
  if (!(row.status === 'done' && row.assetId)) return null;
  const { check: _check, ...design } = spec;
  if (design.run?.background) design.run = { ...design.run, background: undefined };
  const { acceptance: _acceptance, ...specs } = row.specs;
  return { status: 'pending', assetId: null, specs: specsWith({ specs }, { ...design, rev: spec.rev + 1 }) };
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

// ── 生成批次：用户批准「这几行可以交给助手生成」 ─────────────────────────────
// 批次不是一张新表：批准记在每一行上（spec.run），所以它和清单同生共死，内容一改批准就失效。
// 一行出一张稿，所以「批准了几行」就是「最多花几张的钱」。

export interface RunView { id: string; total: number; claimed: number; archived: number; remaining: number; outdated: number }

/** 当前批次的进度（清单上最近批准的那一批）；没有批次时为 null。 */
export function runView(items: SheetItem[]): RunView | null {
  const inRun = items.filter((item): item is Extract<SheetItem, { supported: true }> => item.supported && item.run !== null);
  if (inRun.length === 0) return null;
  const id = inRun[inRun.length - 1]!.run!.id;
  const mine = inRun.filter((item) => item.run!.id === id);
  const claimed = mine.filter((item) => item.run!.claimed).length;
  const outdated = mine.filter((item) => !item.run!.claimed && !item.run!.valid).length;
  return { id, total: mine.length, claimed, archived: mine.filter((item) => item.state === 'done').length, remaining: mine.length - claimed - outdated, outdated };
}

export const RUN_LIMIT = 20;

/** 批准生成批次的执行上下文。界面必须按它当前看到的模型、比例、视觉规范和主视觉提交。 */
export function approvalInputs(body: Record<string, unknown>): {
  model: string;
  ratios: string[];
  scenePlan: unknown;
  useHero: boolean;
  visualSpecRevision: number | null;
  heroAssetId: string | null;
} {
  const model = typeof body.model === 'string' ? body.model.trim() : '';
  if (!model) return bad('invalid_sheet', '批准生成批次需要带上当前选择的生图模型 model');
  const ratios = Array.isArray(body.ratios) ? [...new Set(body.ratios.filter((ratio): ratio is string => typeof ratio === 'string' && ratio.trim() !== ''))] : [];
  if (ratios.length === 0) return bad('invalid_sheet', '批准生成批次需要带上当前模型可用的出图比例 ratios');
  const useHero = body.useHero !== false;
  const visualSpecRevision = typeof body.visualSpecRevision === 'number' && Number.isInteger(body.visualSpecRevision) && body.visualSpecRevision >= 0 ? body.visualSpecRevision : null;
  const heroAssetId = typeof body.heroAssetId === 'string' && /^a_[0-9a-f-]+$/.test(body.heroAssetId) ? body.heroAssetId : null;
  if (useHero && !heroAssetId) return bad('invalid_sheet', '批量参考项目主视觉时需要带上当前主视觉素材 heroAssetId');
  return { model, ratios, scenePlan: body.scenePlan ?? null, useHero, visualSpecRevision, heroAssetId };
}

/**
 * 用户批准一个批次。要求每一行都已确认、内容填全、没归档，并且用户看到的就是现在的版本。
 * 返回每一行要写回的 patch。新批次会顶掉这些行上旧批次的批准；不在这次里的行不动。
 */
export function approveRun(rows: MaterialRow[], body: Record<string, unknown>, actor: Actor, runId: string, now: number): { rowId: string; row: MaterialRow; specs: Record<string, unknown> }[] {
  if (actor !== 'user') bad('user_only', '批准生成只能由用户在图像工作台里操作', 403);
  const picks = Array.isArray(body.rows) ? body.rows : bad('invalid_sheet', 'rows 需要是「{ rowId, expectedRevision }」的列表');
  if (picks.length === 0) return bad('invalid_sheet', '至少选一行');
  if (picks.length > RUN_LIMIT) return bad('invalid_sheet', `一个批次最多 ${RUN_LIMIT} 行`);
  const { model, ratios, scenePlan, useHero, visualSpecRevision, heroAssetId } = approvalInputs(body);
  const seen = new Set<string>();
  const price = body.unitPrice;
  if (body.background === true && (typeof price !== 'number' || !Number.isFinite(price) || price < 0 ||
      (useHero && !Number.isSafeInteger(body.heroSetAt)))) bad('invalid_sheet', '后台生成需要确认单价和主视觉版本');
  return picks.map((pick, order) => {
    if (!isObj(pick) || typeof pick.rowId !== 'string') return bad('invalid_sheet', 'rows 的每一项需要带 rowId 和 expectedRevision');
    if (seen.has(pick.rowId)) return bad('invalid_sheet', '同一行不能在一个批次里出现两次');
    seen.add(pick.rowId);
    const row = rows.find((r) => r.id === pick.rowId) ?? bad('material_not_found', '找不到要批准的物料行', 404);
    const { material, spec } = requireStudio(row);
    assertFresh(spec, pick.expectedRevision);
    const stateBefore = backgroundOf(spec.run, now)?.state;
    if (stateBefore === 'running' || stateBefore === 'queued')
      bad('background_active', '清单行已在执行中，请先停止未发起的任务或等待结果', 409);
    const fields = MATERIAL_PROMPTS[material.id]!.fields;
    const state = stateOf(row, spec, fields);
    if (state === 'done') bad('archived_row', `「${material.name}」已经归档；要重做请先撤回归档`, 409);
    if (state === 'unconfirmed') bad('unconfirmed_row', `「${material.name}」还没有确认，先确认再批准生成`, 409);
    if (state === 'incomplete') bad('missing_fields', `「${material.name}」还缺必填内容：${missingOf(fields, spec.values).map((f) => f.label).join('、')}`);
    return {
      rowId: row.id,
      row,
      specs: specsWith(row, {
        ...spec,
        rev: spec.rev + 1,
        run: {
          id: runId,
          approvedAt: now,
          ...(body.background === true ? {background: {price:price as number, state:'queued' as const, order, count:picks.length,
            ...(useHero ? {heroSetAt:body.heroSetAt as number} : {})}} : {}),
          approvedKey: contentKey(spec),
          claimedAt: null,
          inputs: { model, ratios, scenePlan, useHero, visualSpecRevision, heroAssetId: useHero ? heroAssetId : null },
        },
      }),
    };
  });
}

/** 用户停掉批次：还没发起的行收回批准；已经发起的不动（那张图可能已经在生成、已经扣费）。 */
export function cancelRun(rows: MaterialRow[], runId: string, actor: Actor): { rowId: string; specs: Record<string, unknown> }[] {
  if (actor !== 'user') bad('user_only', '停止批次只能由用户在图像工作台里操作', 403);
  return rows.flatMap((row) => {
    const studio = studioSpecOf(row);
    if (!studio || studio.spec.run?.id !== runId || studio.spec.run.claimedAt !== null) return [];
    const { run: _dropped, ...rest } = studio.spec;
    return [{ rowId: row.id, specs: specsWith(row, { ...rest, rev: rest.rev + 1 }) }];
  });
}

/** 归档时做出稿自检，返回要写回这一行的 specs；不是图像工作台的行（没有规格）返回 null。 */
export function withOutputCheck(row: MaterialRow, asset: { id: string; width: number; height: number; printRecipe?: import('./print-proof.ts').PrintRecipe }, now: number): { specs: Record<string, unknown>; check: OutputCheck } | null {
  const studio = studioSpecOf(row);
  if (!studio) return null;
  const { material, spec } = studio;
  const check = checkOutput({ materialId: material.id, size: sizeFromSpec(material, spec.size), values: spec.values, requestedRatio: asset.printRecipe?.cropped || asset.printRecipe?.mode==='ink' ? null : spec.request?.aspectRatio ?? null, asset, now });
  if (asset.printRecipe) {
    const {mode,cropped,baseScan}=asset.printRecipe;
    if(baseScan==='unavailable'||baseScan==='residue'){
      check.items.push({key:'residue',level:'warn',text:baseScan==='residue'?'底图疑似含字，请检查重影、错字和多余文字。':'底图文字检测不可用，请人工检查有无残字。'});
      check.level='warn';
    }
    if(cropped || mode==='ink'){
      check.items.push({key:'process',level:'warn',text:cropped?'已按成品比例裁切，请查看四边和主体是否完整。':'此 PNG 为矢量条幅预览，请核对艺术字笔画和原文，印刷请另存 SVG。'});
      check.level='warn';
    }
  }
  // 不加版本号：自检是对成品的记录，不是内容修改。
  return { specs: specsWith(row, { ...spec, check }), check };
}
