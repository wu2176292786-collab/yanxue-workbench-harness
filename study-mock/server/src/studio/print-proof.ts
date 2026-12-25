import { bannerSize, bannerPaper, bannerType, letteredPng } from './banner-press.ts';
import { createHash } from 'node:crypto';
import { Resvg } from '@resvg/resvg-js';
import { HttpError } from '../errors.ts';
import type { MaterialRow } from '../projects/store.ts';
import type { VisualDoc } from '../visual/model.ts';
import { artworkEnabled, enhanceForPrint, inspectInput, processArtwork } from './artwork.ts';
import { titleBanner } from './artwork-banner.ts';
import { measurePrint } from './check.ts';
import { scanTextResidue } from './compositor/ocr.ts';
import type { UpscaleDriver } from './compositor/upscale.ts';
import { composeMaterial, composePrint, printPixels, imageSize } from './compositor/service.ts';
import { modelTextMode } from './prompts.ts';
import { contentKey, itemView, sizeFromSpec, studioSpecOf } from './sheet.ts';

const digest = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');
export const staleProof = () =>
  new HttpError(409, 'stale_proof', '清单、视觉规范或选用的图片已变化，请重新核对成稿');

export function printContext(projectId: string, row: MaterialRow, visual: VisualDoc | null, readingExport = false, independent = false) {
  const studio = studioSpecOf(row);
  const item = itemView(row);
  if (!studio || !item.supported || !item.confirmed || item.missing.length || (!readingExport && (row.assetId || row.status === 'done')))
    throw new HttpError(409, 'print_not_ready', '请先确认并补齐这行清单，已归档物料须先撤回');
  const { material, spec } = studio;
  const placement = sizeFromSpec(material, spec.size);
  if (placement.unit === 'px' || material.digitalOnly || material.id === 'keyvisual')
    throw new HttpError(422, 'print_only', '该物料不适用印刷套版');
  const visualRevision = visual?.spec?.revision ?? null;
  if (
    // An explicitly supplied blank illustration can be re-typeset after copy edits.
    // Its preview still binds the latest row, visual revision and image bytes below.
    !(independent && material.id==='banner') && spec.request &&
    (spec.request.contentKey !== contentKey(spec) || spec.request.visualSpecRevision !== visualRevision)
  )
    throw staleProof();
  const key = digest(
    JSON.stringify([
      projectId,
      row.id,
      row.quantity,
      spec.rev,
      contentKey(spec),
      visualRevision,
      visual?.hero?.assetId ?? null,
      visual?.hero?.setAt ?? null,
    ])
  );
  return { key, placement, material, spec, visualRevision };
}

// Preview is read-only. On explicit save, recompute from the same input and compare fingerprints
// before writing to the existing asset store. The browser supplies neither SVG nor sheet text.
export async function renderPrint(
  projectId: string,
  row: MaterialRow,
  visual: VisualDoc | null,
  mode: string,
  input: Buffer,
  driver: UpscaleDriver | null
) {
  if (!artworkEnabled()) throw new HttpError(503, 'artwork_off', '当前环境未开放素材处理');
  if (mode !== 'standard' && mode !== 'upscale' && mode !== 'ink' && mode !== 'physical' && mode !== 'banner')
    throw new HttpError(400, 'print_mode', '未知的成稿类型');
  const { key, placement, material, spec, visualRevision } = printContext(projectId, row, visual, false, mode==='banner');
  const source = inspectInput(input);
  const ratio = placement.w / placement.h;
  // Only the explicitly enabled CPU driver may handle interactive proofs. Never send originals to HTTP.
  const local = driver?.name === 'ncnn-animevideov3-x4chain' ? driver : null;
  const size = { w: placement.w, h: placement.h, unit: placement.unit };
  if (size.unit === 'px' || !material.minPpi) throw new HttpError(422, 'print_only', '当前物料未配置印刷精度');
  const physicalSize = { ...size, unit: size.unit };
  // Pixel rounding can put one edge just below the required PPI.
  let dpi = material.minPpi;
  let physical: { width: number; height: number; dpi: number } | null = null;
  if (local && mode !== 'ink' && mode !== 'banner') {
    try {
      let px = printPixels(physicalSize, dpi);
      if (!measurePrint(material.id, placement, px.trimW, px.trimH)?.pass) px = printPixels(physicalSize, ++dpi);
      if (
        px.trimW * px.trimH <= 12000000 &&
        Math.max(px.trimH, px.trimW) <= 20000 &&
        Math.min(px.trimW, px.trimH) >= 8 &&
        px.trimW <= source.width * 16 &&
        px.trimH <= source.height * 16
      )
        physical = { width: px.trimW, height: px.trimH, dpi };
    } catch (e) {
      if (!(e instanceof HttpError)) throw e;
    }
  }
  let baseScan: 'skipped' | 'residue' | 'unavailable' | 'clean' = 'skipped';
  let png: Buffer,
    svg: string,
    cropped = false;
  let paper: Buffer | undefined;
  if (mode === 'banner') {
    const {trimW,trimH}=bannerSize(material.id, placement, spec.values);
    svg=bannerType(spec.values,trimW,trimH);
    paper=await bannerPaper(input, ratio);
    png=await letteredPng(paper,svg,3072,Math.round(3072/ratio));
    try {
      baseScan = (await scanTextResidue(input)).words > 0 ? 'residue' : 'clean';
    } catch { baseScan='unavailable'; }
  } else if (mode === 'ink') {
    if (material.id !== 'banner' || !spec.values.title || ratio < 3 || ratio > 20)
      throw new HttpError(422, 'invalid_banner', '艺术字套版仅适用于有标题的 3∶1 至 20∶1 印刷条幅');
    const layer = await processArtwork(input, 'ink', material.id, placement);
    svg = titleBanner(Buffer.from(layer.data, 'base64').toString(), placement, spec.values, visual?.spec);
    if (Buffer.byteLength(svg) > 512 * 1024)
      throw new HttpError(422, 'complex_title', '字形过于复杂，请使用简洁的黑白字样');
    // SVG is the scalable master. The asset centre receives a bounded PNG proof.
    const width = Math.min(8192, Math.round(960 * ratio));
    png = Buffer.from(
      new Resvg(svg, { fitTo: { mode: 'width', value: width }, font: { loadSystemFonts: false } }).render().asPng()
    );
  } else {
    let baseImage = input;
    if (mode === 'upscale') {
      const enhanced = await enhanceForPrint(input, ratio);
      baseImage = enhanced.png;
      cropped = enhanced.cropped;
    }
    const args = { materialId: material.id, values: spec.values, baseImage, visualSpec: visual?.spec };
    let result;
    if (mode === 'physical') {
      if (!physical || !local)
        throw new HttpError(422, 'physical_unavailable', '未启用本机超分或目标超出本机预览能力，请核对其他版本');
      cropped = Math.abs(source.width / source.height / (physical.width / physical.height) - 1) > 0.005;
      result = await composePrint({
        ...args,
        size: physicalSize,
        dpi,
        bleedMm: 0,
        upscale: { name: local.name, upscale: (image, w, h) => local.upscale(image, w, h, true) },
      });
    } else result = composeMaterial(args);
    try {
      baseScan = (await scanTextResidue(input)).words > 0 ? 'residue' : 'clean';
    } catch {
      baseScan = 'unavailable';
    }
    // 模型画字模式：slotsRendered 恒为 0 是设计使然（文字在底图里），不是模板故障。
    if (!result.slotsRendered && Object.values(spec.values).some(Boolean) && !modelTextMode())
      throw new HttpError(422, 'no_text_rendered', '未能排入清单文字，请检查这张物料的模板');
    png = result.png;
    svg = result.svg;
  }
  if (png.length > 24 * 1024 * 1024)
    throw new HttpError(413, 'proof_large', '成稿超过 24 MiB，请改用原尺寸或拆分素材');
  const { width, height } = imageSize(png);
  const originalHash = digest(input),
    outputHash = digest(png);
  const proofId = digest(JSON.stringify([key, mode, originalHash, outputHash, digest(svg), baseScan]));
  const label = mode === 'banner' ? '条幅独立排版' :
    mode === 'physical'
      ? '成品尺寸版'
      : mode === 'ink'
      ? '艺术字套版'
      : mode === 'upscale'
      ? '高清版'
      : '原尺寸版';
  const meta = {
    projectId,
    rowId: row.id,
    revision: spec.rev,
    visualRevision,
    baseScan,
    physical,
    mode,
    label,
    proofId,
    width,
    height,
    sourceWidth: paper ? imageSize(paper).width : source.width,
    sourceHeight: paper ? imageSize(paper).height : source.height,
    cropped,
    print: measurePrint(material.id, placement, width, height),
    offRatio: Math.abs(width / height / ratio - 1) > 0.01,
    title: spec.values.title ?? '',
  };
  const recipe = {
    ...meta,
    contextKey: key,
    contentKey: contentKey(spec),
    originalHash,
    outputHash,
    svg,
    engine:
      mode === 'physical'
        ? 'ncnn-animevideov3-x4chain+resvg'
        : mode === 'ink'
        ? 'imagetracer-1.2.6+resvg'
        : mode === 'upscale'
        ? 'ncnn-animevideov3-x4x2+resvg'
        : 'resvg-1',
  };
  return { meta, recipe, png, paper };
}
export type PrintRecipe = Awaited<ReturnType<typeof renderPrint>>['recipe'];
