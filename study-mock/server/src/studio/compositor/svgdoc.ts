/**
 * SVG 文档构建器：把版式模板+表单值+配色拼成一份完整 SVG。
 *
 * 这份 SVG 不只是中间产物——它是这张物料的「设计源文件」：可存档、可 diff、
 * 可用任何矢量工具打开复查。文字全部是矢量文本元素，光栅化发生在最终导出时，
 * 所以在任何 DPI 下重新光栅化都一样锐利。这是整个文字层倒置的地基。
 */

export interface TextNode {
  kind: 'text';
  /** 锚点坐标，画布比例（0-1）。 */
  x: number;
  y: number;
  text: string;
  fontFamily: string;
  /** 字号，画布高的比例（0-1）——分辨率无关。 */
  fontSize: number;
  fill: string;
  anchor?: 'start' | 'middle' | 'end';
  /** 字距，字号的倍数（0.05 = 5% 字号宽）。 */
  letterSpacingEm?: number;
  fontWeight?: number | string;
  opacity?: number;
  stroke?: string;
  strokeWidthEm?: number;
  /** SVG 的 dominant-baseline；默认 central——锚点 y 是文字垂直中心，排版直觉最好。 */
  baseline?: 'central' | 'hanging' | 'text-before-edge' | 'alphabetic';
}

export interface RectNode {
  kind: 'rect';
  x: number;
  y: number;
  w: number;
  h: number;
  fill: string;
  opacity?: number;
  /** 圆角半径，画布宽的比例。 */
  radius?: number;
}

export interface GradientDef {
  id: string;
  stops: { offset: number; color: string; opacity?: number }[];
  /** 渐变方向：默认垂直（上→下）。 */
  horizontal?: boolean;
}

export type Node = TextNode | RectNode;

export interface SvgDocInput {
  width: number;
  height: number;
  /** 底图（插画）：data base64 与 mime。缺省时是纯排版稿（预览/打样用）。 */
  baseImage?: { data: string; mimeType: 'image/png' | 'image/jpeg' } | null;
  gradients?: GradientDef[];
  /** Optional named groups, in paint order, for independent editing after outlining. */
  layers?: { id: string; nodes: Node[] }[];
  nodes: Node[];
}

export const esc = (s: string): string =>
  s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&apos;');

function textEl(n: TextNode, W: number, H: number): string {
  const px = (n.x * W).toFixed(2);
  const py = (n.y * H).toFixed(2);
  const size = (n.fontSize * H).toFixed(2);
  const attrs: string[] = [
    `x="${px}"`, `y="${py}"`,
    `font-family="${esc(n.fontFamily)}"`,
    `font-size="${size}"`,
    `fill="${esc(n.fill)}"`,
  ];
  if (n.anchor && n.anchor !== 'start') attrs.push(`text-anchor="${n.anchor}"`);
  if (n.letterSpacingEm) attrs.push(`letter-spacing="${(n.letterSpacingEm * n.fontSize * H).toFixed(2)}"`);
  if (n.fontWeight) attrs.push(`font-weight="${n.fontWeight}"`);
  if (n.opacity !== undefined && n.opacity !== 1) attrs.push(`opacity="${n.opacity}"`);
  if (n.stroke) {
    attrs.push(`stroke="${esc(n.stroke)}"`);
    attrs.push(`stroke-width="${((n.strokeWidthEm ?? 0.03) * n.fontSize * H).toFixed(2)}"`);
    attrs.push('paint-order="stroke"', 'stroke-linejoin="round"');
  }
  attrs.push(`dominant-baseline="${n.baseline ?? 'central'}"`);
  return `<text ${attrs.join(' ')}>${esc(n.text)}</text>`;
}

function rectEl(n: RectNode, W: number, H: number): string {
  const attrs = [
    `x="${(n.x * W).toFixed(2)}"`, `y="${(n.y * H).toFixed(2)}"`,
    `width="${(n.w * W).toFixed(2)}"`, `height="${(n.h * H).toFixed(2)}"`,
    `fill="${esc(n.fill)}"`,
  ];
  if (n.opacity !== undefined && n.opacity !== 1) attrs.push(`opacity="${n.opacity}"`);
  if (n.radius) attrs.push(`rx="${(n.radius * W).toFixed(2)}"`);
  return `<rect ${attrs.join(' ')}/>`;
}

/** 构建完整 SVG 文档字符串。纯函数——同样的输入永远得到逐字节同样的输出。 */
export function buildSvg(input: SvgDocInput): string {
  const { width: W, height: H } = input;
  const defs: string[] = [];
  for (const g of input.gradients ?? []) {
    const stops = g.stops.map((s) =>
      `<stop offset="${s.offset}" stop-color="${esc(s.color)}"${s.opacity !== undefined ? ` stop-opacity="${s.opacity}"` : ''}/>`,
    ).join('');
    const dir = g.horizontal ? 'x1="0" y1="0" x2="1" y2="0"' : 'x1="0" y1="0" x2="0" y2="1"';
    defs.push(`<linearGradient id="${esc(g.id)}" ${dir}>${stops}</linearGradient>`);
  }
  const base = input.baseImage
    ? `<image href="data:${input.baseImage.mimeType};base64,${input.baseImage.data}" x="0" y="0" width="${W}" height="${H}" preserveAspectRatio="xMidYMid slice"/>`
    : '';
  const elements = (nodes: Node[]) => nodes.map((n) => (n.kind === 'text' ? textEl(n, W, H) : rectEl(n, W, H))).join('\n');
  const body = [elements(input.nodes), ...(input.layers ?? []).filter(layer => layer.nodes.length)
    .map(layer => `<g id="${esc(layer.id)}">${elements(layer.nodes)}</g>`)].filter(Boolean).join('\n');
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">`,
    defs.length ? `<defs>${defs.join('')}</defs>` : '',
    base,
    body,
    '</svg>',
  ].filter(Boolean).join('\n');
}
