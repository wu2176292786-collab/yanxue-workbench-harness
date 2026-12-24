import { Resvg } from '@resvg/resvg-js';
import type { MaterialSize } from './materials.ts';
import { FONT_REGISTRY, requiredFontFiles } from './compositor/fonts.ts';
import { esc } from './compositor/svgdoc.ts';
import { paletteFromSpec } from './compositor/service.ts';
import type { VisualSpec } from '../visual/model.ts';
import { HttpError } from '../errors.ts';

// Only the internal, single-colour tracer can supply the title paths.
// The teacher checks their spelling against Sheet. Never infer facts from the picture.
export function titleBanner(
  inkSvg: string,
  size: MaterialSize,
  values: Record<string, string>,
  spec?: VisualSpec | null
) {
  if (!values.title || size.unit === 'px' || size.w / size.h < 3 || size.w / size.h > 20)
    throw new HttpError(422, 'invalid_banner', '套版需要有标题且比例为 3:1 至 20:1 的印刷条幅');
  const width = size.w * (size.unit === 'cm' ? 10 : 1);
  const height = size.h * (size.unit === 'cm' ? 10 : 1);
  const W = Math.round((width / height) * 700);
  const shape = new Resvg(inkSvg, { font: { loadSystemFonts: false } }).getBBox();
  if (!shape || shape.height < 1 || shape.width < 1) throw new HttpError(422, 'empty_title', '未找到有效字形');
  const scale = Math.min((W * 0.86) / shape.width, 390 / shape.height);
  const x = (W - scale * shape.width) / 2 - scale * shape.x,
    y = 285 - scale * (shape.y + shape.height / 2);
  const paths = [...inkSvg.matchAll(/ d="([MLQZ0-9 .-]+)"/g)]
    .map((m) => `<path fill-rule="evenodd" d="${m[1]}"/>`)
    .join('');
  if (!paths || (paths.match(/<path /g) ?? []).length !== (inkSvg.match(/<path /g) ?? []).length)
    throw new HttpError(422, 'empty_title', '未找到有效轮廓');
  const label = [values.organization, values.subtitle, values.date].filter(Boolean).join('　·　');
  const font = FONT_REGISTRY.find((f) => f.key === 'sans-bold')!.family;
  const sizePx = Math.min(84, (W * 0.84) / Math.max(1, [...label].length * 1.15));
  const palette = paletteFromSpec(spec);
  const primary = palette.primary ?? '#064c44';
  const secondary = palette.secondary ?? palette.primary ?? '#10736a';
  const accent = palette.accent ?? '#b9e18b';
  const art = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="700" viewBox="0 0 ${W} 700">
    <defs><linearGradient id="paper"><stop stop-color="${primary}"/><stop offset="1" stop-color="${secondary}"/></linearGradient></defs>
    <rect width="${W}" height="700" fill="url(#paper)"/>
    ${palette.primary || palette.secondary ? '<rect width="100%" height="100%" fill="#000" opacity=".48"/>' : ''}
    <path fill="${accent}" d="M0 0 H${W} v14 H0Z M0 686 H${W} v14 H0Z"/>
    <g transform="translate(${x} ${y}) scale(${scale})" fill="#fff1bd">${paths}</g>
    <text x="${W / 2}" y="610" text-anchor="middle" fill="#fff" font-family="${esc(
    font
  )}" font-weight="700" font-size="${sizePx}">${esc(label)}</text>
  </svg>`;
  // Convert the caption to outlines so the printer does not need the source fonts.
  const document = new Resvg(art, {
    font: { loadSystemFonts: false, fontFiles: requiredFontFiles(), defaultFontFamily: font },
  }).toString();
  if (/<text\b|<image\b/.test(document)) throw new HttpError(422, 'outline_failed', '文字未完整转曲，请检查字体');
  return document.replace(`width="${W}" height="700"`, `width="${width}mm" height="${height}mm"`);
}
