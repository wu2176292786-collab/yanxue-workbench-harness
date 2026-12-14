/**
 * Template domain model — a template is a GENERATION RECIPE, not a layout document.
 *
 * Why: this product delivers AI-generated images for 研学 materials. A template
 * therefore captures what makes a repeatable design brief: one material, a
 * theme/style vocabulary, the composition constraints the artwork must respect,
 * and the copy slots the user fills in. "Filling" a template means assembling a
 * prompt and creating ONE ordinary generation task — there is no layer editor
 * and no document renderer in v1.
 *
 * Single-material invariant: v1 templates describe exactly one material. Any
 * request that tries to express a multi-material template is rejected with 422
 * `cross_material_template_unsupported` rather than silently picking one.
 *
 * Schema evolution: records carry `schemaVersion`. Older records are upgraded
 * lazily on read through `SCHEMA_MIGRATIONS` (the pattern plakat uses for its
 * versioned template documents): each step maps version N to N+1 and stamps the
 * new version, so new fields can be introduced without a data migration.
 */
import { randomUUID } from 'node:crypto';
import { HttpError } from '../errors.ts';
import { MATERIALS, isValidMaterialId } from '../materials.ts';
import { channelAspects, loadImageCapabilities, type ChannelAspect } from './image-capabilities.ts';

/** Current template record schema. Bump together with a new SCHEMA_MIGRATIONS step. */
export const TEMPLATE_SCHEMA_VERSION = 1;

/**
 * Theme + style vocabulary mirrors the front-end `app/src/data/designStyles.ts`
 * (`designStyles`). 'AI 推荐' is a filter sentinel, not a style.
 */
export const TEMPLATE_THEMES = ['自然探索', '科技研学', '红色教育', '传统文化', '劳动教育', '冬夏令营'] as const;
export const TEMPLATE_STYLES = ['自然编辑插画', '现代东方', '瑞士平面', '复古户外', '多巴胺几何', '科技展览'] as const;

export type TemplateOrigin = 'seed' | 'user';

export interface TemplateTextSlot {
  /** Stable identifier used by fill payloads: lowercase snake_case. */
  key: string;
  /** Human label shown next to the input. */
  label: string;
  /** Pre-filled value; empty string means "optional, leave blank". */
  defaultText: string;
  /** Hard cap on the filled value, enforced by fill. */
  maxChars: number;
}

/**
 * A curated real-world design reference attached to one official template.
 *
 * References are platform content (like the seed recipes), never user input:
 * the image is served read-only from `/study/template-refs/<material>/…`, and
 * the source fields keep attribution to the original designer/platform. The
 * product only uses them as inspiration — generated artwork is always a fresh
 * AI render, never a copy of the reference.
 */
export interface TemplateReferenceImage {
  /** Shared static route under `/study/template-refs/`. */
  src: string;
  /** Original work page (attribution link). */
  sourceUrl: string;
  /** Designer / studio that made the work. */
  author: string;
  /** Source platform label, e.g. 站酷 / Behance. */
  sourceName: string;
  /** Capture date, `YYYY-MM-DD`. */
  capturedAt: string;
  /** Why this work is a good reference for the template (short Chinese line). */
  note: string;
}

export interface TemplateRecord {
  id: string;
  title: string;
  /** Material id from server/src/materials.ts (single-material invariant). */
  materialId: string;
  theme: string;
  style: string;
  /** Composition constraints in natural language (negative space, text zone…). */
  compositionNotes: string;
  textSlots: TemplateTextSlot[];
  /** Curated real design references for this template (seeds only; may be empty). */
  referenceImages: TemplateReferenceImage[];
  origin: TemplateOrigin;
  schemaVersion: number;
  /** Optional task whose successful output previews this template. */
  previewTaskId?: string | null;
  /** Owning user; null for seed templates and (dev-mode) anonymous creates. */
  userId: string | null;
  /** 租户归属（JWT sub）；seed 与 legacy 数据为 null。 */
  tenantId: string | null;
  /** Owning workspace; null = personal / official seed. Team template library is P16. */
  workspaceId: string | null;
  /** Anonymous browser key captured at create; consumed once at login adoption. */
  anonKey?: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface TemplateListFilter {
  material?: string;
  theme?: string;
  origin?: TemplateOrigin;
  /**
   * Read visibility:
   *   undefined — no scoping (dev / auth off)
   *   null      — anonymous: seeds + anonymous user templates only
   *   string    — seeds + this user's templates
   */
  viewerUserId?: string | null;
  /** Workspaces the viewer belongs to; their templates are readable too. */
  workspaceIds?: string[];
  /** 租户凭据范围；设置时只按 tenant_id 过滤（seed 仍公开）。 */
  tenantId?: string | null;
  limit?: number;
  offset?: number;
}

export interface TemplateListResult {
  templates: TemplateRecord[];
  total: number;
}

export function newTemplateId(): string {
  return `tpl_${randomUUID().replace(/-/g, '').slice(0, 20)}`;
}

// ---------------------------------------------------------------- schema evolution

/** Version 0 = pre-release mock shape: Chinese material label + a free-form prompt. */
const MATERIAL_LABEL_TO_ID: Record<string, string> = {
  海报: 'poster',
  条幅: 'banner',
  背景板: 'backdrop',
  队旗: 'flag',
  手举牌: 'sign',
  胸牌: 'badge',
  手册: 'handbook',
  证书: 'certificate',
};

type RawRecord = Record<string, unknown>;

const SCHEMA_MIGRATIONS: Record<number, (raw: RawRecord) => RawRecord> = {
  0: (raw) => {
    const label = typeof raw.material === 'string' ? raw.material : '';
    return {
      ...raw,
      materialId: typeof raw.materialId === 'string' ? raw.materialId : (MATERIAL_LABEL_TO_ID[label] ?? ''),
      compositionNotes:
        typeof raw.compositionNotes === 'string'
          ? raw.compositionNotes
          : typeof raw.prompt === 'string'
            ? raw.prompt
            : '',
      textSlots: Array.isArray(raw.textSlots) ? raw.textSlots : [],
      origin: raw.origin === 'seed' ? 'seed' : 'user',
      schemaVersion: 1,
    };
  },
};

function isRecord(value: unknown): value is RawRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stringOf(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function normalizeSlot(raw: unknown): TemplateTextSlot | null {
  if (!isRecord(raw)) return null;
  const key = stringOf(raw.key).trim();
  if (!/^[a-z][a-z0-9_]{0,31}$/.test(key)) return null;
  const label = stringOf(raw.label).trim() || key;
  const maxChars =
    typeof raw.maxChars === 'number' && Number.isInteger(raw.maxChars) && raw.maxChars > 0
      ? Math.min(raw.maxChars, 200)
      : 30;
  const defaultText = stringOf(raw.defaultText).slice(0, maxChars);
  return { key, label: label.slice(0, 20), defaultText, maxChars };
}

/**
 * Path a reference image may use: one material directory + a safe filename.
 * Mirrors the server-side guard in templates/refs.ts so a stored record can
 * never point outside the platform reference directory.
 */
const REFERENCE_SRC_RE = /^\/study\/template-refs\/[a-z0-9][a-z0-9-]*\/[a-z0-9][a-z0-9._-]*\.(?:jpe?g|png|webp)$/;

function referenceImageOf(raw: unknown): TemplateReferenceImage | null {
  if (!isRecord(raw)) return null;
  const src = stringOf(raw.src).trim();
  if (!REFERENCE_SRC_RE.test(src)) return null;
  const sourceUrl = stringOf(raw.sourceUrl).trim();
  // Attribution is mandatory: without a source page the reference is uncredited.
  if (!/^https?:\/\//.test(sourceUrl)) return null;
  const author = stringOf(raw.author).trim();
  if (!author) return null;
  return {
    src,
    sourceUrl,
    author: author.slice(0, 80),
    sourceName: (stringOf(raw.sourceName).trim() || '设计原作').slice(0, 40),
    capturedAt: stringOf(raw.capturedAt).trim().slice(0, 10),
    note: stringOf(raw.note).trim().slice(0, 120),
  };
}

/** Curated references, capped; entries that fail validation are dropped. */
export function normalizeReferenceImages(raw: unknown): TemplateReferenceImage[] {
  if (!Array.isArray(raw)) return [];
  const out: TemplateReferenceImage[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const ref = referenceImageOf(item);
    if (!ref || seen.has(ref.src)) continue;
    seen.add(ref.src);
    out.push(ref);
    if (out.length >= 6) break;
  }
  return out;
}

/**
 * Coerce a stored record into the current shape. Returns null when the record
 * is structurally unusable (no id / not an object) — callers treat that as a
 * missing row rather than crashing a list request.
 */
export function normalizeTemplateRecord(raw: unknown): TemplateRecord | null {
  if (!isRecord(raw)) return null;
  let r: RawRecord = { ...raw };
  let version =
    typeof r.schemaVersion === 'number' && Number.isInteger(r.schemaVersion) && r.schemaVersion >= 0
      ? r.schemaVersion
      : 0;
  while (version < TEMPLATE_SCHEMA_VERSION) {
    const step = SCHEMA_MIGRATIONS[version];
    if (!step) break;
    r = step(r);
    version = typeof r.schemaVersion === 'number' ? r.schemaVersion : version + 1;
  }

  const id = stringOf(r.id).trim();
  if (!id) return null;

  const slots: TemplateTextSlot[] = [];
  const seen = new Set<string>();
  if (Array.isArray(r.textSlots)) {
    for (const rawSlot of r.textSlots) {
      const slot = normalizeSlot(rawSlot);
      if (!slot || seen.has(slot.key)) continue;
      seen.add(slot.key);
      slots.push(slot);
      if (slots.length >= 6) break;
    }
  }

  const createdAt = typeof r.createdAt === 'number' && Number.isFinite(r.createdAt) ? r.createdAt : 0;
  const updatedAt = typeof r.updatedAt === 'number' && Number.isFinite(r.updatedAt) ? r.updatedAt : createdAt;
  const previewTaskId = typeof r.previewTaskId === 'string' && r.previewTaskId.trim() ? r.previewTaskId.trim() : null;

  return {
    id,
    title: stringOf(r.title).slice(0, 60),
    materialId: stringOf(r.materialId),
    theme: stringOf(r.theme).slice(0, 30),
    style: stringOf(r.style).slice(0, 40),
    compositionNotes: stringOf(r.compositionNotes).slice(0, 600),
    textSlots: slots,
    referenceImages: normalizeReferenceImages(r.referenceImages),
    origin: r.origin === 'seed' ? 'seed' : 'user',
    schemaVersion: Math.max(version, TEMPLATE_SCHEMA_VERSION),
    previewTaskId,
    userId: typeof r.userId === 'string' && r.userId ? r.userId : null,
    tenantId: typeof r.tenantId === 'string' && r.tenantId ? r.tenantId : null,
    workspaceId: typeof r.workspaceId === 'string' && r.workspaceId ? r.workspaceId : null,
    anonKey: typeof r.anonKey === 'string' && r.anonKey ? r.anonKey : null,
    createdAt,
    updatedAt,
  };
}

// ---------------------------------------------------------------- create validation

const READONLY_FIELDS = new Set(['id', 'origin', 'schemaVersion', 'createdAt', 'updatedAt', 'userId', 'referenceImages']);

function bad(status: number, code: string, message: string): never {
  throw new HttpError(status, code, message);
}

function requireBody(body: unknown): RawRecord {
  if (!isRecord(body)) bad(400, 'invalid_body', '请求体必须是 JSON 对象');
  return body;
}

function optionalText(raw: unknown, field: string, max: number): string {
  if (raw === undefined || raw === null) return '';
  if (typeof raw !== 'string') bad(400, 'invalid_field', `${field} 必须是字符串`);
  const text = raw.trim();
  if (text.length > max) bad(400, 'invalid_field', `${field} 最多 ${max} 个字符`);
  return text;
}

/** Reject shapes that imply a multi-material template (v1 invariant). */
export function rejectMultiMaterial(obj: RawRecord, surface: string): void {
  if ('materials' in obj || 'materialIds' in obj) {
    bad(
      422,
      'cross_material_template_unsupported',
      `${surface}：模板中心 v1 只支持单物料模板——一个模板只对应一种物料，跨物料请分别创建模板`,
    );
  }
}

function validateSlots(raw: unknown): TemplateTextSlot[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) bad(400, 'invalid_text_slots', 'textSlots 必须是数组');
  if (raw.length > 6) bad(400, 'invalid_text_slots', 'textSlots 最多 6 个槽位');
  const slots: TemplateTextSlot[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!isRecord(item)) bad(400, 'invalid_text_slots', '每个 textSlot 必须是对象');
    const key = typeof item.key === 'string' ? item.key.trim() : '';
    if (!/^[a-z][a-z0-9_]{0,31}$/.test(key)) {
      bad(400, 'invalid_text_slots', `槽位 key「${key || '(缺失)'}」必须是小写 snake_case（a-z0-9_，字母开头）`);
    }
    if (seen.has(key)) bad(400, 'invalid_text_slots', `槽位 key「${key}」重复`);
    seen.add(key);
    const label = typeof item.label === 'string' ? item.label.trim() : '';
    if (!label) bad(400, 'invalid_text_slots', `槽位「${key}」缺少 label`);
    if (label.length > 20) bad(400, 'invalid_text_slots', `槽位「${key}」label 最多 20 个字符`);
    const maxChars = item.maxChars === undefined ? 30 : item.maxChars;
    if (typeof maxChars !== 'number' || !Number.isInteger(maxChars) || maxChars < 1 || maxChars > 200) {
      bad(400, 'invalid_text_slots', `槽位「${key}」maxChars 必须是 1..200 的整数`);
    }
    const defaultText = item.defaultText === undefined ? '' : item.defaultText;
    if (typeof defaultText !== 'string') bad(400, 'invalid_text_slots', `槽位「${key}」defaultText 必须是字符串`);
    if (defaultText.length > maxChars) {
      bad(400, 'invalid_text_slots', `槽位「${key}」defaultText 超过 maxChars（${maxChars}）`);
    }
    slots.push({ key, label, defaultText, maxChars });
  }
  return slots;
}

/**
 * Validate POST /api/templates into a fresh record. `origin` is always 'user'
 * (seeds are server-owned), and the server allocates the id.
 */
export function validateTemplateCreate(
  body: unknown,
  userId: string | null,
  opts: { anonKey?: string | null; tenantId?: string | null } = {},
): TemplateRecord {
  const b = requireBody(body);
  rejectMultiMaterial(b, '创建模板');

  for (const key of Object.keys(b)) {
    if (READONLY_FIELDS.has(key)) bad(400, 'readonly_field', `${key} 不可直接设置`);
  }

  const title = typeof b.title === 'string' ? b.title.trim() : '';
  if (!title) bad(400, 'missing_title', '模板标题 title 必填');
  if (title.length > 60) bad(400, 'invalid_title', '模板标题最多 60 个字符');

  const materialId = typeof b.materialId === 'string' ? b.materialId.trim() : '';
  if (!isValidMaterialId(materialId)) {
    const known = Object.keys(MATERIALS).join(', ');
    bad(400, 'invalid_material', `未知物料 materialId「${materialId || '(缺失)'}」。可用值：${known}`);
  }

  // Unknown themes are allowed (user vocabulary grows faster than seed data);
  // TEMPLATE_THEMES is the recommended set, not a closed enum.
  const theme = optionalText(b.theme, 'theme', 30);
  const style = optionalText(b.style, 'style', 40);
  const compositionNotes = optionalText(b.compositionNotes, 'compositionNotes', 600);
  const textSlots = validateSlots(b.textSlots);

  // previewTaskId belonged to the retired generation pipeline; it stays on the
  // record shape for old data but is never accepted or written on new creates.
  const previewTaskId: string | null = null;

  const now = Date.now();
  return {
    id: newTemplateId(),
    title,
    materialId,
    theme,
    style,
    compositionNotes,
    textSlots,
    // References are curated platform content; user templates never add them.
    referenceImages: [],
    origin: 'user',
    schemaVersion: TEMPLATE_SCHEMA_VERSION,
    previewTaskId,
    userId,
    tenantId: opts.tenantId ?? null,
    workspaceId: null,
    anonKey: opts.anonKey ?? null,
    createdAt: now,
    updatedAt: now,
  };
}

// ---------------------------------------------------------------- fill

export interface FillInput {
  /** Slot key → user value. Missing keys fall back to defaultText. */
  values: Record<string, string>;
  /** Free-form extra instruction from the user. */
  supplement: string;
}

export function resolveSlotValues(template: TemplateRecord, values: Record<string, string>): Record<string, string> {
  const resolved: Record<string, string> = {};
  for (const slot of template.textSlots) {
    const supplied = values[slot.key];
    const value = typeof supplied === 'string' && supplied.trim() ? supplied.trim() : slot.defaultText.trim();
    if (value) resolved[slot.key] = value.slice(0, slot.maxChars);
  }
  return resolved;
}

/** Validate POST /api/templates/:id/fill for one template. */
export function validateFillInput(body: unknown, template: TemplateRecord): FillInput {
  const b = requireBody(body);
  rejectMultiMaterial(b, '填充模板');
  // An explicit materialId on fill would silently contradict the recipe.
  if ('materialId' in b) {
    bad(422, 'cross_material_template_unsupported', '模板已绑定单一物料，fill 不接受 materialId——请直接使用模板的物料');
  }

  let rawValues: Record<string, unknown> = {};
  if (b.textSlots !== undefined && b.textSlots !== null) {
    if (!isRecord(b.textSlots)) bad(400, 'invalid_text_slots', 'textSlots 填充值必须是 { key: value } 对象（v1 不支持批量填充数组）');
    rawValues = b.textSlots;
  }

  const known = new Set(template.textSlots.map((s) => s.key));
  // Name the usable keys in the error: callers (especially the Agent) can then
  // correct the payload instead of guessing another generic slot name.
  const available = template.textSlots.length
    ? template.textSlots.map((s) => `${s.key}（${s.label}）`).join('、')
    : '该模板没有文案槽位';
  const values: Record<string, string> = {};
  for (const [key, raw] of Object.entries(rawValues)) {
    if (!known.has(key)) {
      bad(400, 'unknown_text_slot', `模板没有槽位「${key}」，可用槽位：${available}`);
    }
    if (typeof raw !== 'string') bad(400, 'invalid_text_slot', `槽位「${key}」的填充值必须是字符串`);
    const slot = template.textSlots.find((s) => s.key === key)!;
    const value = raw.trim();
    if (value.length > slot.maxChars) {
      bad(400, 'invalid_text_slot', `槽位「${key}」最多 ${slot.maxChars} 个字符（当前 ${value.length}）`);
    }
    values[key] = value;
  }

  let supplement = '';
  if (b.prompt !== undefined && b.prompt !== null) {
    if (typeof b.prompt !== 'string') bad(400, 'invalid_field', 'prompt 必须是字符串');
    supplement = b.prompt.trim();
    if (supplement.length > 500) bad(400, 'prompt_too_long', '用户提示词补充最多 500 个字符');
  }

  return { values, supplement };
}

/**
 * The ratios the DEPLOYED image channel can actually produce.
 *
 * Read from the shared capability table (`src/image-model-capabilities.json`),
 * which the instance entrypoint also reads when it builds the studio's
 * `openaiCompatSizes`. There is deliberately no second list here: this used to
 * be a hard-coded 1:1 / 3:2 / 2:3 (correct back when the channel only had three
 * sizes, commit 5d12d83) and silently rewrote every other ratio to 3:2 / 2:3
 * long after the studio had grown to twelve.
 *
 * The set is the intersection over every known model: a label is only an
 * honest input for imageGenArgs if no model we ship would reject it (7:1 is
 * out because minimax-H3 answers 400 for anything wider than 3:1).
 */
const CAPABILITIES = loadImageCapabilities();
const CHANNEL_ASPECTS: ReadonlyArray<ChannelAspect> = channelAspects(CAPABILITIES);

/** The channel's full aspect list, for callers that need to enumerate it. */
export function channelAspectList(): ReadonlyArray<ChannelAspect> {
  return CHANNEL_ASPECTS;
}

/** Nearest channel-reachable aspect for a material's print ratio (log distance). */
export function channelAspectFor(materialId: string): ChannelAspect {
  const material = MATERIALS[materialId as keyof typeof MATERIALS];
  if (!material) return CHANNEL_ASPECTS[0]!;
  const ratio = material.physicalMm.width / material.physicalMm.height;
  let best = CHANNEL_ASPECTS[0]!;
  let bestDistance = Infinity;
  for (const candidate of CHANNEL_ASPECTS) {
    const distance = Math.abs(Math.log(candidate.ratio) - Math.log(ratio));
    if (distance < bestDistance) {
      best = candidate;
      bestDistance = distance;
    }
  }
  return best;
}

export function imageGenAspectFor(materialId: string): string {
  return channelAspectFor(materialId).label;
}

/**
 * How a generated frame becomes the print frame when their ratios differ.
 * `keepPercent` is the share of the generated dimension that survives cropping.
 */
function cropFor(
  printRatio: number,
  genRatio: number,
): { direction: 'top-bottom' | 'left-right'; text: string; keepPercent: number } | null {
  if (Math.abs(printRatio - genRatio) / printRatio < 0.01) return null;
  if (genRatio < printRatio) {
    const keepPercent = Math.round((genRatio / printRatio) * 100);
    return { direction: 'top-bottom', keepPercent, text: `裁掉上下，保留约 ${keepPercent}% 画面高度` };
  }
  const keepPercent = Math.round((printRatio / genRatio) * 100);
  return { direction: 'left-right', keepPercent, text: `裁掉左右，保留约 ${keepPercent}% 画面宽度` };
}

/**
 * Common avoidances for 研学 print artwork. Text errors are the top risk when
 * an image model renders Chinese copy, so they lead the list.
 */
const NEGATIVE_BASE = [
  '错别字',
  '乱码',
  '变形汉字',
  '多余文字',
  '水印',
  '二维码',
  '模糊',
  '低分辨率',
  '过曝',
  '杂乱背景',
  '主体被裁切',
  '图文边框',
  '拼贴感',
];

export interface TemplatePromptPackage {
  templateId: string;
  title: string;
  materialId: string;
  material: {
    id: string;
    name: string;
    aspectLabel: string;
    physicalMm: { width: number; height: number };
    bleedMm: number;
    safeZone: { x: number; y: number; width: number; height: number };
    negativeSpaceHint: string;
  };
  /** Complete, directly usable image prompt (Chinese). */
  prompt: string;
  /** Avoidances — append to providers that support a negative prompt. */
  negativePrompt: string;
  /**
   * Aspect ratio actually reachable on the configured channel (1:1 / 3:2 / 2:3),
   * nearest to the material's print ratio.
   */
  aspectRatio: string;
  /** Real print size in millimetres. */
  printSizeMm: { width: number; height: number };
  /** Resolved copy, in template slot order. */
  copy: { key: string; label: string; value: string }[];
  /** Delivery caveats the Agent should relay. */
  notes: string[];
  /** Ready-to-use arguments for dsh-image-gen's generate_image tool. */
  imageGenArgs: { prompt: string; aspect_ratio: string };
}

/**
 * A template fill no longer creates a task. It expands the recipe + filled copy
 * into a complete prompt package that the Agent (or the user) hands to
 * dsh-image-gen. Material spec text, negative words and an aspect-ratio
 * suggestion are all included so the image plugin needs no 研学 knowledge.
 */
export function buildPromptPackage(
  template: TemplateRecord,
  resolved: Record<string, string>,
  supplement: string,
): TemplatePromptPackage {
  const material = MATERIALS[template.materialId as keyof typeof MATERIALS];
  if (!material) bad(400, 'invalid_material', `模板物料「${template.materialId}」不在物料目录中`);
  const channelAspect = channelAspectFor(template.materialId);
  const aspectRatio = channelAspect.label;
  const printRatio = material.physicalMm.width / material.physicalMm.height;
  const crop = cropFor(printRatio, channelAspect.ratio);
  const copy = template.textSlots
    .map((slot) => ({ key: slot.key, label: slot.label, value: resolved[slot.key] ?? '' }))
    .filter((item) => item.value);

  const sentence = (text: string) => text.replace(/[。；;,\s]+$/, '');
  const parts: string[] = [
    `为${material.name}设计一张研学活动物料画面（实际印刷尺寸 ${material.physicalMm.width} × ${material.physicalMm.height} mm，印刷画幅 ${material.aspectLabel}）。`,
  ];
  if (template.theme) parts.push(`主题方向：${sentence(template.theme)}。`);
  if (template.style) parts.push(`视觉风格：${sentence(template.style)}。`);
  if (template.compositionNotes) parts.push(`构图约束：${sentence(template.compositionNotes)}。`);
  parts.push(`留白要求：${sentence(material.negativeSpaceHint)}。`);
  if (copy.length) {
    parts.push(`画面中需要出现的文字（请逐字准确渲染，不要增删改字）：${copy.map((item) => `${item.label}「${item.value}」`).join('；')}。`);
  } else {
    parts.push('画面中不要出现任何文字。');
  }
  if (supplement) parts.push(`补充要求：${sentence(supplement)}。`);
  parts.push(`避免：${NEGATIVE_BASE.join('、')}。`);
  if (crop) {
    const band = crop.direction === 'top-bottom' ? '中央横向带' : '中央画面';
    parts.push(
      `画幅要求：生图通道只支持 ${CHANNEL_ASPECTS.map((a) => a.label).join('、')}，与印刷画幅 ${material.aspectLabel} 最接近的是 ${aspectRatio}（${channelAspect.size} px），请按 ${aspectRatio} 生成；交付前按 ${material.aspectLabel} 裁切（${crop.text}），不要整体拉伸，主体、留白和文字请集中在${band}，为裁切留出余量。所有文字放在画面中央安全区内，四周留出 ${material.bleedMm}mm 出血余量。`,
    );
    if (crop.keepPercent < 60) {
      parts.push(
        `注意：${material.aspectLabel} 与 ${aspectRatio} 差距较大，单次生成无法直接得到成品比例；生成图只作为主视觉底图，成品需按 ${material.aspectLabel} 重新排版或延展，不要直接拉伸变形。`,
      );
    }
  } else {
    parts.push(
      `画幅要求：按 ${aspectRatio}（${channelAspect.size} px）生成，与印刷画幅一致；所有文字放在画面中央安全区内，四周留出 ${material.bleedMm}mm 出血余量。`,
    );
  }
  const prompt = parts.join('');
  if (prompt.length > 3000) bad(400, 'prompt_too_long', '组装后的提示词超过 3000 个字符——请缩短补充说明或槽位文案');

  const notes = [
    '中文校名、日期等硬信息由图像模型直接渲染时可能出错，生成后请逐字校对；出现错字可重试或改用后期排版覆盖。',
    crop
      ? `生图通道不支持 ${material.aspectLabel}，将按最接近的 ${aspectRatio}（${channelAspect.size}）生成；印刷前需按 ${material.aspectLabel} ${crop.text}，或由设计按实物比例重排。`
      : `生图通道按 ${aspectRatio}（${channelAspect.size}）生成，与印刷画幅一致；印刷前保留 ${material.bleedMm}mm 出血。`,
  ];
  if (crop && crop.keepPercent < 60) {
    notes.push(
      `${material.name}的 ${material.aspectLabel} 画幅超出单次生图能力：${aspectRatio} 底图只能保留约 ${crop.keepPercent}% 的${crop.direction === 'top-bottom' ? '高度' : '宽度'}，成品需重新延展或排版。`,
    );
  }

  return {
    templateId: template.id,
    title: template.title,
    materialId: template.materialId,
    material: {
      id: material.id,
      name: material.name,
      aspectLabel: material.aspectLabel,
      physicalMm: material.physicalMm,
      bleedMm: material.bleedMm,
      safeZone: material.safeZone,
      negativeSpaceHint: material.negativeSpaceHint,
    },
    prompt,
    negativePrompt: NEGATIVE_BASE.join('、'),
    aspectRatio,
    printSizeMm: material.physicalMm,
    copy,
    notes,
    imageGenArgs: { prompt, aspect_ratio: aspectRatio },
  };
}

/** Human-readable one-line summary used by logs/reports. */
export function describeTemplate(t: TemplateRecord): string {
  return `${t.id} · ${t.title} · ${t.materialId} · ${t.theme || '无主题'} / ${t.style || '无风格'} · ${t.origin}`;
}
