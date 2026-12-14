/**
 * 图像工作台物料层的后端入口：物料目录 + 提示词拼装。
 *
 * 界面和 Agent 工具对同一种物料必须得到同一段提示词，所以规格（materials.ts）、
 * 字段与拼装（prompts.ts）只在这里生效；这一层负责把「不可信的请求」变成 buildPrompt 的输入：
 * - 字段 key 只能是这种物料自己的字段，认不出的直接拒绝并列出可用的 key；
 * - 必填没填、超字数、选项不在清单里都拒绝，不替调用方猜；
 * - 项目里有的事实（学校、主题、日期……）可以带入空着的字段，带入了哪些如实返回；
 * - 比例按生图能力表吸附：给了模型就按这个模型，没给就按所有已知模型都接受的那一组。
 */
import { HttpError } from '../errors.ts';
import { isValidMaterialId } from '../materials.ts';
import { acceptsOf, caveatsFor, channelAspects, type ImageCapabilities } from '../templates/image-capabilities.ts';
import { GROUP_LABEL, MATERIALS, MATERIAL_BY_ID, defaultSizeIndex, ratioLabel, sizeLabel, type MaterialSize, type MaterialSpec, type SizeUnit } from './materials.ts';
import {
  MATERIAL_PROMPTS, MODE_LABEL, MODE_NOTE, STYLE_CHOICES, buildPrompt, nearestRatio, paddingEdges,
  type FieldSpec, type ScenePlan, type VisualSpec,
} from './prompts.ts';

export const STUDIO_LIMITS = { extra: 200, style: 80, customSide: 20000 } as const;

/** 项目资料里能带入字段的事实。 */
export interface StudioFacts {
  name: string;
  school: string | null;
  theme: string | null;
  activityDate: string | null;
  location: string | null;
  audience: string | null;
}

export const FACT_OF: Record<NonNullable<FieldSpec['from']>, (facts: StudioFacts) => string | null> = {
  theme: (f) => f.theme ?? f.name,
  school: (f) => f.school,
  date: (f) => f.activityDate,
  location: (f) => f.location,
  audience: (f) => f.audience,
  projectName: (f) => f.name,
};

/**
 * 项目物料清单和素材归档（study_create_project / study_register_asset）用的是 ../materials.ts 那张旧表的 id。
 * 两张表里同一种物料有四个 id 不同，在这里对上；项目主视觉不是项目物料（它经 /visual/hero 登记），没有对应项。
 */
const PROJECT_ID_OF: Record<string, string | null> = { handheld: 'sign', tentcard: 'tent-card', taskcard: 'checkin', socialposter: 'social', keyvisual: null };
export function projectMaterialId(studioId: string): string | null {
  const mapped = studioId in PROJECT_ID_OF ? PROJECT_ID_OF[studioId]! : studioId;
  return mapped !== null && isValidMaterialId(mapped) ? mapped : null;
}

const bad = (code: string, message: string): never => { throw new HttpError(400, code, message); };
const isObj = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
export const oneLine = (value: string) => value.replace(/\s+/g, ' ').trim();

function fieldView(field: FieldSpec) {
  return {
    key: field.key,
    label: field.label,
    required: field.required === true,
    /** drawn = 会画进图里；design = 只影响画面；context = 只作画面依据，不写成文字。 */
    role: field.strategy === 'art' || field.strategy === 'text' ? 'drawn' : field.strategy === 'context' ? 'context' : 'design',
    max: field.max ?? null,
    options: field.options ?? null,
    multiline: field.multiline === true,
    placeholder: field.placeholder ?? null,
    fromProject: field.from ?? null,
  };
}

function materialView(material: MaterialSpec) {
  const spec = MATERIAL_PROMPTS[material.id]!;
  return {
    id: material.id,
    name: material.name,
    /** 记入项目物料清单、归档素材时用的物料 id；null = 不属于项目物料。 */
    projectMaterialId: projectMaterialId(material.id),
    group: material.group,
    groupLabel: GROUP_LABEL[material.group],
    sizes: material.sizes.map((size, index) => ({ index, ...size, text: sizeLabel(size), ratio: ratioLabel(size) })),
    defaultSizeIndex: defaultSizeIndex(material),
    ppi: material.ppi,
    delivery: material.delivery,
    needsStructure: material.needsStructure === true,
    digitalOnly: material.digitalOnly === true,
    mode: spec.mode,
    modeLabel: MODE_LABEL[spec.mode],
    modeNote: MODE_NOTE[spec.mode],
    fields: spec.fields.map(fieldView),
    /** 只留位置、后续叠加真实内容的区域；模型不会画这些。 */
    reserved: spec.reserved ?? [],
  };
}

export function studioCatalog() {
  return {
    materials: MATERIALS.map(materialView),
    styles: STYLE_CHOICES.map((choice) => choice.label),
  };
}

export function sizeOf(material: MaterialSpec, body: Record<string, unknown>): MaterialSize {
  if (body.customSize !== undefined) {
    const c = body.customSize;
    if (!isObj(c)) return bad('invalid_studio', 'customSize 需要是 { w, h, unit }');
    const { w, h, unit } = c;
    const side = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= STUDIO_LIMITS.customSide;
    if (!side(w) || !side(h)) return bad('invalid_studio', `自定义尺寸的宽和高需要是大于 0、不超过 ${STUDIO_LIMITS.customSide} 的数字`);
    if (unit !== 'cm' && unit !== 'mm' && unit !== 'px') return bad('invalid_studio', '自定义尺寸的单位只能是 cm、mm 或 px');
    return { w, h, unit: unit as SizeUnit };
  }
  const index = body.sizeIndex ?? defaultSizeIndex(material);
  if (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index >= material.sizes.length) {
    return bad('invalid_studio', `「${material.name}」的 sizeIndex 只能是 0 到 ${material.sizes.length - 1}：${material.sizes.map((s, i) => `${i} = ${sizeLabel(s)}`).join('；')}`);
  }
  return material.sizes[index]!;
}

export function valuesOf(material: MaterialSpec, fields: FieldSpec[], raw: unknown): Record<string, string> {
  if (raw === undefined || raw === null) return {};
  if (!isObj(raw)) return bad('invalid_studio', 'values 需要是「字段 key → 文字」的对象');
  const byKey = new Map(fields.map((field) => [field.key, field]));
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    const field = byKey.get(key);
    if (!field) {
      return bad('unknown_field', `「${material.name}」没有字段 ${key}。可用的字段：${fields.map((f) => `${f.key}（${f.label}）`).join('、')}`);
    }
    if (typeof value !== 'string') return bad('invalid_studio', `字段 ${key}（${field.label}）需要是文字`);
    const text = field.multiline ? value.split('\n').map(oneLine).filter(Boolean).join('\n') : oneLine(value);
    if (!text) continue;
    if (field.max !== undefined && [...text].length > field.max) {
      return bad('field_too_long', `${field.label}最多 ${field.max} 个字，现在是 ${[...text].length} 个`);
    }
    if (field.options && !field.options.includes(text)) {
      return bad('invalid_option', `${field.label}只能是：${field.options.join('、')}`);
    }
    out[key] = text;
  }
  return out;
}

export function styleOf(raw: unknown): string {
  if (raw === undefined || raw === null) return '';
  if (typeof raw !== 'string') return bad('invalid_studio', 'style 需要是文字');
  const text = oneLine(raw);
  const preset = STYLE_CHOICES.find((choice) => choice.label === text);
  if (preset) return preset.prompt;
  if ([...text].length > STUDIO_LIMITS.style) return bad('field_too_long', `风格描述最多 ${STUDIO_LIMITS.style} 个字`);
  return text;
}

function ratiosOf(caps: ImageCapabilities, model: string | null, offered: unknown): string[] {
  const given = Array.isArray(offered) ? offered.filter((ratio): ratio is string => typeof ratio === 'string') : null;
  // 能力表里没有的模型：调用方那张表已经按「所有模型都接受」收窄过，照用，不再砍到三个通用比例。
  if (model && !caps.models[model] && given && given.length > 0) return given;
  const accepted = model ? acceptsOf(caps, model) : channelAspects(caps).map((aspect) => aspect.label);
  if (!given) return accepted;
  // 调用方（工作台）自己那张比例表可能比能力表窄：两者都接受的才可用；交集为空时不替它清空选择。
  const both = given.filter((ratio) => accepted.includes(ratio));
  return both.length > 0 ? both : accepted;
}

export interface StudioPromptContext {
  capabilities: ImageCapabilities;
  facts?: StudioFacts | null;
  visualSpec?: VisualSpec | null;
  scenePlan?: ScenePlan | null;
}

export function buildStudioPrompt(body: Record<string, unknown>, ctx: StudioPromptContext) {
  const materialId = typeof body.materialId === 'string' ? body.materialId : '';
  const material = MATERIAL_BY_ID.get(materialId);
  const spec = MATERIAL_PROMPTS[materialId];
  if (!material || !spec) {
    return bad('unknown_material', `没有物料 ${materialId || '（空）'}。可用的物料：${MATERIALS.map((m) => `${m.id}（${m.name}）`).join('、')}`);
  }
  const size = sizeOf(material, body);
  const values = valuesOf(material, spec.fields, body.values);

  const filledFromProject: { key: string; label: string; value: string }[] = [];
  if (ctx.facts && body.fillFromProject !== false) {
    for (const field of spec.fields) {
      if (!field.from || values[field.key]) continue;
      const fact = oneLine(FACT_OF[field.from](ctx.facts) ?? '');
      // 项目资料比字段上限长时不截断带入：截出来的校名、主题是错的，留给调用方自己写。
      if (!fact || (field.max !== undefined && [...fact].length > field.max)) continue;
      values[field.key] = fact;
      filledFromProject.push({ key: field.key, label: field.label, value: fact });
    }
  }

  const missing = spec.fields.filter((field) => field.required && !values[field.key]);
  if (missing.length > 0) {
    return bad('missing_fields', `「${material.name}」还缺必填项：${missing.map((f) => `${f.key}（${f.label}）`).join('、')}`);
  }

  const extra = body.extra === undefined || body.extra === null ? '' : typeof body.extra === 'string' ? oneLine(body.extra) : bad('invalid_studio', 'extra 需要是文字');
  if ([...extra].length > STUDIO_LIMITS.extra) return bad('field_too_long', `补充要求最多 ${STUDIO_LIMITS.extra} 个字`);

  const model = typeof body.model === 'string' && body.model.trim() ? body.model.trim() : null;
  const nearest = nearestRatio(size, ratiosOf(ctx.capabilities, model, body.ratios));
  if (!nearest) return bad('no_ratio', '当前没有可用的出图比例');
  const caveat = model ? caveatsFor(ctx.capabilities, model).find((c) => c.label === nearest.value) ?? null : null;

  const prompt = buildPrompt({
    materialId, size, values, style: styleOf(body.style), extra,
    ...(nearest.exact ? {} : { canvasRatio: nearest.value }),
    visualSpec: ctx.visualSpec ?? null,
    scenePlan: ctx.scenePlan ?? null,
  });

  const notes: string[] = [];
  if (!nearest.exact) {
    notes.push(`模型没有 ${ratioLabel(size)} 这个比例，按 ${nearest.value} 出图，成品画面居中、${paddingEdges(size, nearest.value)}留白；交付前要按成品比例裁切，并核对文字是否完整。`);
  }
  if (caveat) notes.push(`${nearest.value} 在模型 ${model} 上${caveat.kind === 'rejects' ? '会被拒绝' : '出图比例会变'}：${caveat.reason}`);
  if (material.needsStructure) notes.push(`${material.name}有结构区域（缝边、夹持、刀模等），成品尺寸之外的结构要向制作厂家确认。`);
  const reserved = [...(spec.reserved ?? [])];
  if (reserved.length > 0) notes.push(`图上只留了位置、需要后续叠加真实内容：${reserved.join('、')}。`);

  return {
    material: { id: material.id, name: material.name, projectMaterialId: projectMaterialId(material.id), mode: spec.mode, modeLabel: MODE_LABEL[spec.mode] },
    size: { ...size, text: sizeLabel(size), ratio: ratioLabel(size) },
    values,
    filledFromProject,
    aspectRatio: nearest.value,
    exactRatio: nearest.exact,
    /** 画进图里、需要逐字核对的文字。 */
    drawn: spec.fields.filter((f) => (f.strategy === 'art' || f.strategy === 'text') && values[f.key]).map((f) => ({ key: f.key, label: f.label, value: values[f.key]! })),
    reserved,
    visualSpecRevision: ctx.visualSpec?.revision ?? null,
    notes,
    prompt,
    /** 原样交给 dsh-image-gen 的 generate_image。 */
    imageGenArgs: { prompt, aspect_ratio: nearest.value },
  };
}
