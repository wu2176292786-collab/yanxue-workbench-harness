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
import { modelTextMode } from '../prompts.ts';
import { compose, DEFAULT_PALETTE, expandNodes, renderNodes, type Palette } from './compose.ts';
import type { Node } from './svgdoc.ts';
import type { UpscaleDriver } from './upscale.ts';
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
  // 模型画字模式：文字已在底图里，程序一个字都不叠——空模板展开为零节点，
  // 合成结果就是底图本身，slotsRendered=0 如实告诉调用方「没有程序文字层」。
  const effective = modelTextMode() ? { ...template, scrims: [], slots: [] } : template;
  const size = imageSize(input.baseImage);
  const palette: Palette = { ...DEFAULT_PALETTE, ...paletteFromSpec(input.visualSpec) };
  const composed = compose({
    width: size.width,
    height: size.height,
    template: effective,
    values: input.values,
    palette,
    baseImage: { data: input.baseImage.toString('base64'), mimeType: size.mimeType },
  });
  // 存档 SVG 重出一版不带底图的：同样的节点展开，确定性一致
  const archival = compose({ width: size.width, height: size.height, template: effective, values: input.values, palette, baseImage: null });
  const slotsRendered = (archival.svg.match(/<text/g) ?? []).length;
  return { png: composed.png, svg: archival.svg, width: size.width, height: size.height, palette, slotsRendered };
}

// ─── M2 印前管线 ─────────────────────────────────────────────────────────────

/** 印刷像素上限：100MP（易拉宝 80×180cm@150dpi ≈ 50MP，条幅 500×70cm@100dpi ≈ 54MP，余量一倍）。
 *  再往上不是不能渲，是单张 RGBA 缓冲数百 MB——生产上应该用分块渲染，那是另一个工程。 */
export const PRINT_PIXEL_CAP = 100_000_000;

export interface PhysicalSize { w: number; h: number; unit: 'cm' | 'mm' }

/** 成品物理尺寸 → 指定 DPI 下的像素尺寸。bleedMm 是四边各加的出血（毫米）。 */
export function printPixels(spec: PhysicalSize, dpi: number, bleedMm = 0): { trimW: number; trimH: number; canvasW: number; canvasH: number; bleedX: number; bleedY: number } {
  if (!Number.isFinite(dpi) || dpi < 72 || dpi > 400) {
    throw new HttpError(400, 'invalid_dpi', '印刷 DPI 需要在 72–400 之间');
  }
  const mmW = spec.unit === 'cm' ? spec.w * 10 : spec.w;
  const mmH = spec.unit === 'cm' ? spec.h * 10 : spec.h;
  if (!(mmW > 0) || !(mmH > 0) || mmW > 20000 || mmH > 20000) {
    throw new HttpError(400, 'invalid_size', '成品尺寸不对');
  }
  const trimW = Math.round((mmW / 25.4) * dpi);
  const trimH = Math.round((mmH / 25.4) * dpi);
  const bleedX = Math.round((bleedMm / 25.4) * dpi);
  const bleedY = bleedX;
  const canvasW = trimW + bleedX * 2;
  const canvasH = trimH + bleedY * 2;
  if (canvasW * canvasH > PRINT_PIXEL_CAP) {
    const mp = Math.round((canvasW * canvasH) / 1_000_000);
    throw new HttpError(413, 'print_too_large', `按这个 DPI 和出血算是 ${mp}MP，超过单张上限 100MP——降低 DPI 或去掉出血`);
  }
  return { trimW, trimH, canvasW, canvasH, bleedX, bleedY };
}

/** 出血仿射：节点坐标从「成品画布比例」重映射到「含出血画布比例」。
 *  文字/衬底始终落在成品区内——出血区只有延伸出去的插画，印刷裁切后文字位置分毫不差。 */
export function remapForBleed(nodes: Node[], trimW: number, trimH: number, canvasW: number, canvasH: number, bleedX: number, bleedY: number): Node[] {
  if (!bleedX && !bleedY) return nodes;
  return nodes.map((n) => {
    if (n.kind === 'text') {
      return {
        ...n,
        x: (bleedX + n.x * trimW) / canvasW,
        y: (bleedY + n.y * trimH) / canvasH,
        fontSize: n.fontSize * (trimH / canvasH),
      };
    }
    return {
      ...n,
      x: (bleedX + n.x * trimW) / canvasW,
      y: (bleedY + n.y * trimH) / canvasH,
      w: n.w * (trimW / canvasW),
      h: n.h * (trimH / canvasH),
      radius: n.radius ? n.radius * (trimW / canvasW) : undefined,
    };
  });
}

export interface ComposePrintInput extends ComposeMaterialInput {
  size: PhysicalSize;
  dpi: number;
  /** 四边出血（毫米），默认 0——喷绘类物料（条幅/易拉宝）惯例无出血，纸品（海报/证书）一般 3mm。 */
  bleedMm?: number;
  upscale: UpscaleDriver | null;
}

export interface ComposePrintResult extends ComposeMaterialResult {
  dpi: number;
  bleedMm: number;
  trimW: number;
  trimH: number;
  scaleFactor: number;
}

/**
 * 印前合成：成品物理尺寸 × DPI → 像素画布；底图超分到位后，文字在最终分辨率下一次光栅化。
 * 没有超分驱动不是降级问题——印刷级承诺做不到就照实 503，绝不静默出一张拉伸模糊的图骗人。
 */
export async function composePrint(input: ComposePrintInput): Promise<ComposePrintResult> {
  const template = MATERIAL_TEMPLATES[input.materialId];
  if (!template) {
    throw new HttpError(422, 'no_text_layer', '这种物料没有文字层，底图本身就是成品，不需要合成');
  }
  if (!input.upscale) {
    throw new HttpError(503, 'upscale_unavailable', '印刷级输出需要超分服务放大插画底图，但服务端还没配置——可配 YX_UPSCALE_URL（自托管超分服务）或 YX_UPSCALE_LOCAL=on（本机 ncnn CPU 链），详情见印前管线计划');
  }
  const bleedMm = input.bleedMm ?? 0;
  const px = printPixels(input.size, input.dpi, bleedMm);
  const native = imageSize(input.baseImage);
  // 底图超分到含出血画布：插画延伸进出血区，裁切后成品边缘无白边
  const upscaled = await input.upscale.upscale(input.baseImage, px.canvasW, px.canvasH);
  const upSize = imageSize(upscaled);
  if (upSize.width !== px.canvasW || upSize.height !== px.canvasH) {
    throw new HttpError(502, 'upscale_bad_output', `超分服务返回的尺寸是 ${upSize.width}×${upSize.height}，应为 ${px.canvasW}×${px.canvasH}`);
  }
  const palette: Palette = { ...DEFAULT_PALETTE, ...paletteFromSpec(input.visualSpec) };
  // 模型画字模式：同样零节点——超分/缩放到印刷尺寸照做，程序文字一层不加。
  const effective = modelTextMode() ? { ...template, scrims: [], slots: [] } : template;
  const nodes = expandNodes(effective, input.values, palette, px.trimW / px.trimH);
  const remapped = remapForBleed(nodes, px.trimW, px.trimH, px.canvasW, px.canvasH, px.bleedX, px.bleedY);
  const rendered = renderNodes({
    width: px.canvasW, height: px.canvasH, nodes: remapped,
    baseImage: { data: upscaled.toString('base64'), mimeType: upSize.mimeType },
  });
  const archival = renderNodes({ width: px.canvasW, height: px.canvasH, nodes: remapped, baseImage: null });
  const slotsRendered = (archival.svg.match(/<text/g) ?? []).length;
  return {
    png: rendered.png, svg: archival.svg,
    width: px.canvasW, height: px.canvasH, palette, slotsRendered,
    dpi: input.dpi, bleedMm, trimW: px.trimW, trimH: px.trimH,
    scaleFactor: px.canvasW / native.width,
  };
}
