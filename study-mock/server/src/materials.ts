/**
 * Print-truth table. Material ids mirror the frontend's `app/src/data/materials.ts` exactly —
 * the frontend agent depends on this vocabulary, do not rename ids.
 *
 * Coordinate conventions:
 * - physical sizes in millimetres (width × height, portrait unless stated)
 * - bleed added on every edge; pixel sizes here are the TRIM size at the given dpi
 * - safeZone is expressed as fractions (0-1) of the full canvas: { x, y, width, height }
 *   and marks where composited text may live. Negative-space guidance for the AI image
 *   additionally lives in the prompt templates.
 */

export type MaterialId =
  | 'banner'
  | 'poster'
  | 'backdrop'
  | 'flag'
  | 'sign'
  | 'badge'
  | 'handbook'
  | 'certificate'
  | 'wristband'
  | 'award'
  | 'tent-card'
  | 'itinerary'
  | 'checkin'
  | 'rollup'
  | 'social'
  | 'brochure'
  | 'course-card'
  | 'wechat-cover'
  | 'square-post'
  | 'postcard'
  | 'road-sign'
  | 'bus-sticker'
  | 'photo-frame'
  | 'banner-vertical'
  | 'more';

export interface SafeZone {
  x: number;
  y: number;
  width: number;
  height: number;
}

export const FORMAT_CRITICAL_MATERIALS: ReadonlySet<MaterialId> = new Set([
  'flag',
  'badge',
  'sign',
  'certificate',
  'award',
  'wristband',
  'tent-card',
  'checkin',
]);

export interface MaterialSpec {
  id: MaterialId;
  name: string;
  /** Physical trim size in mm. */
  physicalMm: { width: number; height: number };
  /** Bleed per edge in mm (printing convention). */
  bleedMm: number;
  /**
   * Text-safe zone as fractions of the full canvas. Text composited in compose/
   * is constrained to this rectangle.
   */
  safeZone: SafeZone;
  /** Human description of where the generated artwork must leave room. */
  negativeSpaceHint: string;
  /** Aspect label, e.g. "4:1". */
  aspectLabel: string;
  /** Template file under prompt-templates/ if one exists. */
  hasTemplate: boolean;
}

export const MATERIALS: Record<MaterialId, MaterialSpec> = {
  banner: {
    id: 'banner',
    name: '研学条幅',
    physicalMm: { width: 4000, height: 1000 },
    // 布类条幅需要折边 + 打扣，四周留 30mm 工艺余量（不是小胶印的 3mm 出血）。
    bleedMm: 30,
    safeZone: { x: 0.12, y: 0.18, width: 0.76, height: 0.64 },
    negativeSpaceHint: 'center band must be visually calm for one large slogan line; keep energy at the two ends',
    aspectLabel: '4:1',
    hasTemplate: true,
  },
  poster: {
    id: 'poster',
    name: '宣传海报',
    physicalMm: { width: 600, height: 900 },
    bleedMm: 3,
    safeZone: { x: 0.08, y: 0.06, width: 0.84, height: 0.88 },
    negativeSpaceHint: 'upper third calm for title, bottom band calm for org/date block',
    aspectLabel: '2:3',
    hasTemplate: true,
  },
  backdrop: {
    id: 'backdrop',
    name: '活动背景板',
    physicalMm: { width: 6000, height: 3000 },
    // 大型喷绘/桁架画面：四周各留 10cm，包住桁架与包边。
    bleedMm: 100,
    safeZone: { x: 0.1, y: 0.12, width: 0.8, height: 0.66 },
    negativeSpaceHint: 'center-upper area calm for event title; bottom third calm (people stand in front of it)',
    aspectLabel: '2:1',
    hasTemplate: true,
  },
  flag: {
    id: 'flag',
    name: '队旗/营旗',
    physicalMm: { width: 1500, height: 1000 },
    // 旗帜包边/缝份，四周留 15mm。
    bleedMm: 15,
    safeZone: { x: 0.18, y: 0.22, width: 0.64, height: 0.56 },
    negativeSpaceHint: 'center emblem area calm; left edge near the pole sleeve must stay simple',
    aspectLabel: '3:2',
    hasTemplate: true,
  },
  sign: {
    id: 'sign',
    name: '手举牌',
    physicalMm: { width: 400, height: 300 },
    bleedMm: 3,
    safeZone: { x: 0.1, y: 0.15, width: 0.8, height: 0.62 },
    negativeSpaceHint: 'center calm for one short punchy line; lower edge clear for hands holding the board',
    aspectLabel: '4:3',
    hasTemplate: true,
  },
  badge: {
    id: 'badge',
    name: '胸牌/工作证',
    physicalMm: { width: 90, height: 120 },
    bleedMm: 3,
    safeZone: { x: 0.1, y: 0.3, width: 0.8, height: 0.6 },
    negativeSpaceHint: 'top strip calm for event name, middle calm for large name text',
    aspectLabel: '3:4',
    hasTemplate: true,
  },
  handbook: {
    id: 'handbook',
    name: '研学手册',
    // 研学手册以 A5 竖版最常用；内容多的机构版可另开 A4。
    physicalMm: { width: 148, height: 210 },
    bleedMm: 3,
    safeZone: { x: 0.1, y: 0.1, width: 0.8, height: 0.75 },
    negativeSpaceHint: 'upper half calm for cover title, bottom strip for org line',
    aspectLabel: '1:1.414',
    hasTemplate: true,
  },
  certificate: {
    id: 'certificate',
    name: '研学证书',
    physicalMm: { width: 297, height: 210 },
    bleedMm: 3,
    safeZone: { x: 0.12, y: 0.14, width: 0.76, height: 0.7 },
    negativeSpaceHint: 'broad ornamental border with calm interior; center must be free of busy detail',
    aspectLabel: '1.414:1',
    hasTemplate: true,
  },
  wristband: {
    id: 'wristband',
    name: '分队手环',
    physicalMm: { width: 202, height: 25 },
    bleedMm: 2,
    // 展开长条：中部 40% 放队名/口号，两端各留 20% 净色区给搭接/扣件。
    safeZone: { x: 0.3, y: 0.1, width: 0.4, height: 0.8 },
    negativeSpaceHint: 'central band calm for team name and slogan; keep both ends clean for the clasp/overlap',
    aspectLabel: '8:1',
    hasTemplate: true,
  },
  award: {
    id: 'award',
    name: '结营奖状',
    physicalMm: { width: 297, height: 210 },
    bleedMm: 3,
    safeZone: { x: 0.12, y: 0.14, width: 0.76, height: 0.7 },
    negativeSpaceHint: 'ornamental border, calm interior like a certificate',
    aspectLabel: '1.414:1',
    hasTemplate: false,
  },
  'tent-card': {
    id: 'tent-card',
    name: '桌牌/座签',
    physicalMm: { width: 200, height: 100 },
    bleedMm: 3,
    safeZone: { x: 0.1, y: 0.12, width: 0.8, height: 0.72 },
    negativeSpaceHint: 'center calm for one name in large type',
    aspectLabel: '2:1',
    hasTemplate: false,
  },
  itinerary: {
    id: 'itinerary',
    name: '行程单',
    physicalMm: { width: 210, height: 297 },
    bleedMm: 3,
    safeZone: { x: 0.08, y: 0.06, width: 0.84, height: 0.88 },
    negativeSpaceHint: 'top band calm for title; body mostly light/blank for dense schedule text',
    aspectLabel: '1:1.414',
    hasTemplate: false,
  },
  checkin: {
    id: 'checkin',
    name: '打卡任务卡',
    physicalMm: { width: 100, height: 140 },
    bleedMm: 3,
    safeZone: { x: 0.1, y: 0.1, width: 0.8, height: 0.8 },
    negativeSpaceHint: 'upper third calm for task title, center free for checkbox rows',
    aspectLabel: '5:7',
    hasTemplate: false,
  },
  rollup: {
    id: 'rollup',
    name: '易拉宝',
    physicalMm: { width: 800, height: 2000 },
    // 易拉宝 10mm 出血；上下还需额外留卷入/夹头余量，见 negativeSpaceHint。
    bleedMm: 10,
    safeZone: { x: 0.08, y: 0.05, width: 0.84, height: 0.85 },
    negativeSpaceHint: 'top quarter calm for headline; leave 3-5cm clear at the top and bottom for the rail, and the lowest 15cm is hidden by the base',
    aspectLabel: '2:5',
    hasTemplate: false,
  },
  social: {
    id: 'social',
    name: '朋友圈海报',
    physicalMm: { width: 91.4, height: 162.6 },
    bleedMm: 0,
    safeZone: { x: 0.08, y: 0.06, width: 0.84, height: 0.82 },
    negativeSpaceHint: 'digital-only material; upper area calm for title, bottom calm for QR/org',
    aspectLabel: '9:16',
    hasTemplate: false,
  },
  brochure: {
    id: 'brochure',
    name: '招生简章',
    physicalMm: { width: 210, height: 297 },
    bleedMm: 3,
    safeZone: { x: 0.08, y: 0.08, width: 0.84, height: 0.84 },
    negativeSpaceHint: 'top third calm for the programme name; keep a clear middle band for course highlights',
    aspectLabel: '1:1.414',
    hasTemplate: false,
  },
  'course-card': {
    id: 'course-card',
    name: '课程卡',
    physicalMm: { width: 105, height: 148 },
    bleedMm: 3,
    safeZone: { x: 0.1, y: 0.12, width: 0.8, height: 0.76 },
    negativeSpaceHint: 'top strip calm for the course name; centre calm for one icon or scene',
    aspectLabel: '1:1.414',
    hasTemplate: false,
  },
  'wechat-cover': {
    id: 'wechat-cover',
    name: '公众号封面',
    physicalMm: { width: 235, height: 100 },
    bleedMm: 0,
    safeZone: { x: 0.1, y: 0.15, width: 0.8, height: 0.7 },
    negativeSpaceHint: 'left third calm for the account name overlay; avoid detail in the lower right corner',
    aspectLabel: '2.35:1',
    hasTemplate: false,
  },
  'square-post': {
    id: 'square-post',
    name: '方形传播图',
    physicalMm: { width: 210, height: 210 },
    bleedMm: 0,
    safeZone: { x: 0.1, y: 0.1, width: 0.8, height: 0.8 },
    negativeSpaceHint: 'centre calm for the title; keep all edges simple for cropping on social feeds',
    aspectLabel: '1:1',
    hasTemplate: false,
  },
  postcard: {
    id: 'postcard',
    name: '明信片',
    physicalMm: { width: 148, height: 100 },
    bleedMm: 3,
    safeZone: { x: 0.08, y: 0.12, width: 0.84, height: 0.76 },
    negativeSpaceHint: 'bottom-right clear for the stamp area; keep the caption band calm',
    aspectLabel: '1.48:1',
    hasTemplate: false,
  },
  'road-sign': {
    id: 'road-sign',
    name: '指引牌',
    physicalMm: { width: 600, height: 900 },
    bleedMm: 3,
    safeZone: { x: 0.1, y: 0.12, width: 0.8, height: 0.76 },
    negativeSpaceHint: 'centre must read at 5-10m: one large arrow or direction word, minimal detail',
    aspectLabel: '2:3',
    hasTemplate: false,
  },
  'bus-sticker': {
    id: 'bus-sticker',
    name: '车贴',
    physicalMm: { width: 600, height: 400 },
    bleedMm: 3,
    safeZone: { x: 0.1, y: 0.15, width: 0.8, height: 0.7 },
    negativeSpaceHint: 'single horizontal band: mark on the left, name on the right',
    aspectLabel: '3:2',
    hasTemplate: false,
  },
  'photo-frame': {
    id: 'photo-frame',
    name: '拍照框',
    physicalMm: { width: 2000, height: 1200 },
    bleedMm: 0,
    safeZone: { x: 0.25, y: 0.2, width: 0.5, height: 0.6 },
    negativeSpaceHint: 'the centre must stay empty for people to stand inside; decorate only the frame edges',
    aspectLabel: '5:3',
    hasTemplate: false,
  },
  'banner-vertical': {
    id: 'banner-vertical',
    name: '竖幅',
    physicalMm: { width: 1000, height: 3000 },
    bleedMm: 3,
    safeZone: { x: 0.15, y: 0.1, width: 0.7, height: 0.8 },
    negativeSpaceHint: 'one vertical column of stacked text; keep both long edges quiet for the pole sleeves',
    aspectLabel: '1:3',
    hasTemplate: false,
  },
  more: {
    id: 'more',
    name: '其他物料',
    physicalMm: { width: 210, height: 297 },
    bleedMm: 3,
    safeZone: { x: 0.1, y: 0.1, width: 0.8, height: 0.8 },
    negativeSpaceHint: 'generic fallback — keep center calm',
    aspectLabel: '1:1.414',
    hasTemplate: false,
  },
};

export const MATERIAL_IDS: readonly MaterialId[] = Object.keys(MATERIALS) as MaterialId[];

/**
 * The 15 materials the product UI and the plan-suggestion prompt expose.
 * The catalogue keeps extra ids for legacy/user data, but the Agent should
 * only recommend this closed set (邀请函 has been replaced by 分队手环).
 */
export const CORE_MATERIAL_IDS: readonly MaterialId[] = [
  'banner',
  'poster',
  'backdrop',
  'flag',
  'sign',
  'badge',
  'handbook',
  'certificate',
  'wristband',
  'award',
  'tent-card',
  'itinerary',
  'checkin',
  'rollup',
  'social',
];

export const MM_PER_INCH = 25.4;
/** DPI used for the AI-generated background bitmap. */
export const GENERATION_DPI = 150;
/** Target DPI for the print render (capped, see printPixelsFor). */
export const PRINT_DPI = 300;
/** Long-edge pixel cap for the print PNG — beyond this the PNG balloons past usefulness. */
export const PRINT_MAX_LONG_EDGE = 8192;
/** Preview render width. */
export const PREVIEW_WIDTH = 1600;

export function mmToPx(mm: number, dpi: number): number {
  return Math.round((mm / MM_PER_INCH) * dpi);
}

/** Pixels for the AI-generation canvas at 150dpi trim size. */
export function generationPixelsFor(material: MaterialSpec): { width: number; height: number } {
  return {
    width: mmToPx(material.physicalMm.width, GENERATION_DPI),
    height: mmToPx(material.physicalMm.height, GENERATION_DPI),
  };
}

/**
 * Pixels for the print render. 300dpi-equivalent aspect; huge materials (6m backdrop)
 * would exceed reasonable PNG sizes, so the long edge is capped and the short edge
 * scales proportionally — aspect is always exact.
 */
export function printPixelsFor(material: MaterialSpec): { width: number; height: number; capped: boolean } {
  const w = mmToPx(material.physicalMm.width, PRINT_DPI);
  const h = mmToPx(material.physicalMm.height, PRINT_DPI);
  const longEdge = Math.max(w, h);
  if (longEdge <= PRINT_MAX_LONG_EDGE) return { width: w, height: h, capped: false };
  const scale = PRINT_MAX_LONG_EDGE / longEdge;
  return { width: Math.round(w * scale), height: Math.round(h * scale), capped: true };
}

export function getMaterial(id: string): MaterialSpec | null {
  return (MATERIALS as Record<string, MaterialSpec>)[id] ?? null;
}

export function isValidMaterialId(id: string): id is MaterialId {
  return id in MATERIALS;
}

/**
 * Resolve the material the print/composite stages should render.
 *
 * A request may carry an explicit `customSize` (pixels). The generation canvas
 * then differs from the material's default aspect, so the physical page used by
 * the print renderer and the compositing safe zone must follow that canvas —
 * otherwise a 2:1 poster would still be laid out on a 2:3 page.
 */
export function materialForRequestSize(
  material: MaterialSpec,
  size?: { width: number; height: number } | null,
): MaterialSpec {
  if (!size || !Number.isInteger(size.width) || !Number.isInteger(size.height) || size.width < 64 || size.height < 64) {
    return material;
  }
  const base = generationPixelsFor(material);
  if (base.width === size.width && base.height === size.height) return material;
  const mm = (px: number) => Math.max(10, Math.round((px / GENERATION_DPI) * MM_PER_INCH));
  const ratio = size.width / size.height;
  return {
    ...material,
    physicalMm: { width: mm(size.width), height: mm(size.height) },
    aspectLabel: `${ratio.toFixed(2).replace(/\.?0+$/, '')}:1`,
    negativeSpaceHint: material.negativeSpaceHint,
  };
}
