import { Resvg } from '@resvg/resvg-js';
import { requiredFontFiles } from '../src/studio/compositor/fonts.ts';
import { processArtwork } from '../src/studio/artwork.ts';
import { titleBanner } from '../src/studio/artwork-banner.ts';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const out = process.argv[2];
if (!out) throw Error('Provide a new sample output directory');
mkdirSync(out, { recursive: true });
const font = { fontFiles: requiredFontFiles(), loadSystemFonts: false, defaultFontFamily: 'Source Han Sans CN' };
const names = ['自然探索', '走读大运河', '研学实践', '春日播种', '湿地观鸟'];
const results = [];
for (let i = 0; i < 10; i++) {
  const ink = i < 5,
    w = ink ? 1080 : 480,
    h = ink ? 240 : 360;
  const label = names[i] ?? 'shape-' + i;
  const family = ['Smiley Sans', 'Source Han Sans CN', 'LXGW WenKai', 'Source Han Sans CN', 'Smiley Sans'][i];
  const subject = ink
    ? `<text fill="black" x="540" y="183" text-anchor="middle" font-size="165" font-family="${family}">${label}</text>`
    : `<g transform="rotate(${(i - 5) * 13} 240 180)">
      <circle cx="240" cy="180" r="${105 + (i - 5) * 8}" fill="#254939"/>
      <path d="M240 269 Q92 180 154 122 Q260 122 240 269" fill="#c8e190"/>
      <path d="M240 269 Q215 93 330 97 Q370 182 240 269" fill="#ffad44"/>
      <circle cx="221" cy="120" r="16" fill="white"/></g>`;
  const original = new Resvg(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="100%" height="100%" fill="white"/>${subject}</svg>`,
    { font }
  ).render();
  const file = Buffer.from(original.asPng());
  const size = { unit: 'cm', w: 800, h: 70 };
  const start = performance.now();
  const r = await processArtwork(file, ink ? 'ink' : 'color', 'banner', size);
  const svg = Buffer.from(r.data, 'base64').toString();
  assert.ok(r.paths > 0 && r.paths <= 12000 && svg.length < 4194304);
  assert.doesNotMatch(svg, /<image|href=|<script|<text|NaN/);
  const rendered = new Resvg(svg, { background: 'white' }).render();
  assert.equal(rendered.width, w);
  assert.equal(rendered.height, h);
  const src = original.pixels,
    dst = rendered.pixels;
  let intersection = 0,
    union = 0,
    diff = 0;
  for (let j = 0; j < src.length; j += 4) {
    const before = Math.min(src[j], src[j + 1], src[j + 2]) < 155;
    const after = Math.min(dst[j], dst[j + 1], dst[j + 2]) < 155;
    if (before && after) intersection++;
    if (before || after) union++;
    for (let k = j; k < j + 3; k++) diff += Math.abs(src[k] - dst[k]);
  }
  assert.ok(union > 1000);
  const iou = intersection / union;
  results.push({
    label,
    paths: r.paths,
    iou,
    meanAbsRgb: diff / (w * h * 3),
    bytes: svg.length,
    ms: Math.round(performance.now() - start),
  });
  writeFileSync(join(out, i + '.png'), file);
  writeFileSync(join(out, i + '.svg'), svg);
  if (!i)
    writeFileSync(
      join(out, 'banner.svg'),
      titleBanner(svg, size, { title: label, organization: '示例学校', date: '2027年4月17日' })
    );
}
console.table(results);
writeFileSync(join(out, 'vectors.json'), JSON.stringify(results, null, 2));
assert.ok(
  results.every((r) => r.iou >= 0.94),
  'Foreground IoU below release threshold'
);
