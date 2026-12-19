/**
 * 合成器主入口：版式模板 + 表单值 + 配色 + 底图 → SVG 源文件 + PNG 终稿。
 *
 * 文字层倒置的核心主张：
 * - 文字零模型参与——这里写的每一个字都来自用户表单，逐字精确；
 * - SVG 是设计源文件，PNG 只是它在某个分辨率下的投影；
 * - 同样的输入永远得到同样的输出（确定性），测试可以逐字节断言。
 */
import { Resvg } from '@resvg/resvg-js';
import { FONT_REGISTRY, requiredFontFiles } from './fonts.ts';
import { buildSvg, type GradientDef, type Node, type TextNode } from './svgdoc.ts';
import { fitFontScale, wrapText } from './fit.ts';

export interface Palette {
  primary: string;
  secondary: string;
  accent: string;
  /** 文字主色（压在插画上要够深/够浅——模板决定用哪个）。 */
  ink: string;
  paper: string;
}

export const DEFAULT_PALETTE: Palette = {
  primary: '#1d4ed8',
  secondary: '#0f766e',
  accent: '#f59e0b',
  ink: '#111827',
  paper: '#ffffff',
};

/**
 * 模板文本槽。坐标全部是画布比例——同一个模板在任何分辨率/比例下语义一致。
 */
export interface TemplateSlot {
  /** 表单字段 key；特殊值 'literal:*' 表示固定文案（如「研学证书」字样）。 */
  field: string;
  font: 'display' | 'sans' | 'sans-bold' | 'kai';
  x: number;
  y: number;
  fontSize: number;
  anchor?: 'start' | 'middle' | 'end';
  /** 配色槽：primary/secondary/accent/ink/paper，或直接 CSS 颜色。 */
  color: string;
  maxWidth?: number;
  letterSpacingEm?: number;
  strokeColor?: string;
  strokeWidthEm?: number;
  opacity?: number;
  /** 多行模式：按 maxWidth 折行，lineHeightEm 行距。 */
  multiline?: boolean;
  lineHeightEm?: number;
  baseline?: TextNode['baseline'];
}

export interface ScrimSlot {
  x: number;
  y: number;
  w: number;
  h: number;
  /** 颜色槽或 CSS 颜色。 */
  color: string;
  opacity?: number;
  radius?: number;
}

export interface MaterialTemplate {
  materialId: string;
  /** 压字衬底（提高文字在插画上的可读性），按从底到顶顺序渲染。 */
  scrims?: ScrimSlot[];
  slots: TemplateSlot[];
}

export interface ComposeInput {
  width: number;
  height: number;
  template: MaterialTemplate;
  values: Record<string, string>;
  palette?: Partial<Palette>;
  baseImage?: { data: string; mimeType: 'image/png' | 'image/jpeg' } | null;
}

export interface ComposeResult {
  svg: string;
  png: Buffer;
}

const FONT_WEIGHTS: Record<string, number | undefined> = { 'sans-bold': 700, display: undefined, sans: undefined, kai: undefined };

function fontDefOf(key: 'display' | 'sans' | 'sans-bold' | 'kai'): { family: string; weight?: number } {
  const def = FONT_REGISTRY.find((f) => f.key === key);
  if (!def) throw new Error(`未知字体逻辑名：${key}`);
  return { family: def.family, weight: FONT_WEIGHTS[key] };
}

function colorOf(slot: string, palette: Palette): string {
  if (slot in palette) return palette[slot as keyof Palette];
  return slot;
}

/** 把模板槽位+表单值展开成 SVG 节点。空值字段整体跳过——没填的不画，和提示词拼装同一哲学。 */
export function expandNodes(template: MaterialTemplate, values: Record<string, string>, palette: Palette, aspect = 1): Node[] {
  const nodes: Node[] = [];
  for (const s of template.scrims ?? []) {
    nodes.push({ kind: 'rect', x: s.x, y: s.y, w: s.w, h: s.h, fill: colorOf(s.color, palette), opacity: s.opacity, radius: s.radius });
  }
  for (const slot of template.slots) {
    const raw = slot.field.startsWith('literal:') ? slot.field.slice('literal:'.length) : (values[slot.field] ?? '').trim();
    if (!raw) continue;
    // maxWidth 是相对画布宽、fontSize 是相对画布高——em 预算必须乘宽高比，否则非方形画布横向溢出（2026-12-18 实证 bug）
    const maxWidthEm = slot.maxWidth ? (slot.maxWidth / slot.fontSize) * aspect : Infinity;
    const lines = slot.multiline && slot.maxWidth
      ? wrapText(raw, maxWidthEm, slot.letterSpacingEm)
      : [raw];
    const lineHeight = (slot.lineHeightEm ?? 1.3);
    lines.forEach((line, i) => {
      const scale = slot.multiline ? 1 : fitFontScale(line, maxWidthEm, slot.letterSpacingEm);
      // 多行：首行锚在 slot.y，后续行按行距下推（比例坐标）
      const yOff = slot.multiline ? i * slot.fontSize * lineHeight : 0;
      nodes.push({
        kind: 'text',
        x: slot.x,
        y: slot.y + yOff,
        text: line,
        fontFamily: fontDefOf(slot.font).family,
        fontWeight: fontDefOf(slot.font).weight,
        fontSize: slot.fontSize * scale,
        fill: colorOf(slot.color, palette),
        anchor: slot.anchor ?? 'middle',
        letterSpacingEm: slot.letterSpacingEm,
        opacity: slot.opacity,
        stroke: slot.strokeColor ? colorOf(slot.strokeColor, palette) : undefined,
        strokeWidthEm: slot.strokeWidthEm,
        baseline: slot.baseline,
      });
    });
  }
  return nodes;
}

/** 底层渲染：节点已就位时的 SVG 构建 + 光栅化。印前合成（出血仿射后）也走这里——全场只有一条光栅化路径。 */
export function renderNodes(input: { width: number; height: number; nodes: Node[]; baseImage?: { data: string; mimeType: 'image/png' | 'image/jpeg' } | null }): ComposeResult {
  const svg = buildSvg({
    width: input.width,
    height: input.height,
    baseImage: input.baseImage ?? null,
    gradients: [],
    nodes: input.nodes,
  });
  const resvg = new Resvg(svg, {
    font: {
      fontFiles: requiredFontFiles(),
      loadSystemFonts: false,
      defaultFontFamily: fontDefOf('sans').family,
    },
    fitTo: { mode: 'original' },
    background: 'rgba(255,255,255,0)',
  });
  const png = Buffer.from(resvg.render().asPng());
  return { svg, png };
}

/** 合成：返回 SVG 源文件与光栅化 PNG。底图缺省时出纯排版稿（预览/打样）。 */
export function compose(input: ComposeInput): ComposeResult {
  const palette: Palette = { ...DEFAULT_PALETTE, ...(input.palette ?? {}) };
  const nodes = expandNodes(input.template, input.values, palette, input.width / input.height);
  return renderNodes({ width: input.width, height: input.height, nodes, baseImage: input.baseImage ?? null });
}
