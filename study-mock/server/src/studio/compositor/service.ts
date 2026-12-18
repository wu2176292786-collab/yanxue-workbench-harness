/**
 * 合成编排：物料行 + 底图字节 → 成品 PNG + 文字层 SVG 源文件。
 *
 * 文字层倒置的最后一环：
 * - 行（sheet）是内容唯一事实来源——合成不接收调用方给的文字，只认行里的 values；
 * - 配色从项目视觉规范提取 hex，提取不到就如实退回默认色（默认色也是确定性的）；
 * - 成品分辨率 = 底图原生分辨率。印前超分是 M2 的事，这里不偷偷放大。
 */
import { HttpError } from '../../errors.ts';
import type { VisualSpec } from '../../visual/model.ts';
import { compose, DEFAULT_PALETTE, type Palette } from './compose.ts';
import { MATERIAL_TEMPLATES } from './templates.ts';

/** PNG/JPEG 尺寸嗅探——合成画布必须等于底图原生像素，靠猜会错位。 */
export function imageSize(buf: Buffer): { width: number; height: number; mimeType: 'image/png' | 'image/jpeg' } {
  if (buf.length >= 24 && buf.readUInt32BE(0) === 0x89504e47) {
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20), mimeType: 'image/png' };
  }
  if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 < buf.length) {
      if (buf[offset] !== 0xff) { offset++; continue; }
      const marker = buf[offset + 1]!;
      // SOF0-SOF15（除 DHT/DAC/RST）都带尺寸
      if (marker !== undefined && marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { width: buf.readUInt16BE(offset + 7), height: buf.readUInt16BE(offset + 5), mimeType: 'image/jpeg' };
      }
      const len = buf.readUInt16BE(offset + 2);
      if (!len || len < 2) break;
      offset += 2 + len;
    }
  }
  throw new HttpError(400, 'unsupported_image', '底图需要是 PNG 或 JPEG');
}

/** 从视觉规范的自由文本色（「湿地绿 #2E7D32」）提取 hex；没有就如实回退默认色。 */
export function hexOf(text: string | undefined): string | null {
  if (!text) return null;
  const m = /#[0-9a-fA-F]{6}\b/.exec(text) ?? /#[0-9a-fA-F]{3}\b/.exec(text);
  return m ? m[0] : null;
}

export function paletteFromSpec(spec: VisualSpec | null | undefined): Partial<Palette> {
  if (!spec) return {};
  const out: Partial<Palette> = {};
  const primary = hexOf(spec.primaryColor);
  const secondary = hexOf(spec.secondaryColor);
  const accent = hexOf(spec.accentColor);
  if (primary) out.primary = primary;
  if (secondary) out.secondary = secondary;
  if (accent) out.accent = accent;
  return out;
}

export interface ComposeMaterialInput {
  materialId: string;
  values: Record<string, string>;
  baseImage: Buffer;
  visualSpec?: VisualSpec | null;
}

export interface ComposeMaterialResult {
  png: Buffer;
  /** 只含文字层与衬底的 SVG 源文件（不内嵌底图——底图以素材 id 另行溯源，内嵌会让行数据膨胀到兆级）。 */
  svg: string;
  width: number;
  height: number;
  palette: Palette;
  slotsRendered: number;
}

/**
 * 按物料合成。没有文字层的物料（主视觉）不是错误——调用方应该跳过；
 * 真调进来了就如实说明，不静默出一张和底图一样的图骗人。
 */
export function composeMaterial(input: ComposeMaterialInput): ComposeMaterialResult {
  const template = MATERIAL_TEMPLATES[input.materialId];
  if (!template) {
    throw new HttpError(422, 'no_text_layer', '这种物料没有文字层，底图本身就是成品，不需要合成');
  }
  const size = imageSize(input.baseImage);
  const palette: Palette = { ...DEFAULT_PALETTE, ...paletteFromSpec(input.visualSpec) };
  const composed = compose({
    width: size.width,
    height: size.height,
    template,
    values: input.values,
    palette,
    baseImage: { data: input.baseImage.toString('base64'), mimeType: size.mimeType },
  });
  // 存档 SVG 重出一版不带底图的：同样的节点展开，确定性一致
  const archival = compose({ width: size.width, height: size.height, template, values: input.values, palette, baseImage: null });
  const slotsRendered = (archival.svg.match(/<text/g) ?? []).length;
  return { png: composed.png, svg: archival.svg, width: size.width, height: size.height, palette, slotsRendered };
}
