// No SVG from the caller is ever parsed. Only internally generated numeric paths leave this worker.
const { Resvg } = require('@resvg/resvg-js');
const tracer = require('./vendor/imagetracer.cjs');
const fs = require('node:fs');

function decode(buf, width, height, mime) {
  const doc =
    '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="' +
    width +
    '" height="' +
    height +
    '"><image width="100%" height="100%" xlink:href="data:' +
    mime +
    ';base64,' +
    buf.toString('base64') +
    '"/></svg>';
  return new Resvg(doc, { font: { loadSystemFonts: false } }).render().pixels;
}

function trace(buf, width, height, mime, ink) {
  const data = decode(buf, width, height, mime);
  const histogram = new Map();
  let visible = 0;
  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3];
    if (a > 127) visible++;
    if (ink) {
      // resvg exposes premultiplied RGBA. Composite on white before binarization.
      const black = data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114 + 255 - a < 155;
      data[i] = data[i + 1] = data[i + 2] = 0;
      data[i + 3] = black ? 255 : 0;
    } else {
      if (a < 128) {
        data.fill(0, i, i + 4);
        continue;
      }
      for (let k = i; k < i + 3; k++) data[k] = Math.min(255, Math.round((data[k] * 255) / a));
      data[i + 3] = 255;
      const bin = (data[i] >> 4) * 256 + (data[i + 1] >> 4) * 16 + (data[i + 2] >> 4);
      const entry = histogram.get(bin) || { n: 0, r: 0, g: 0, b: 0 };
      entry.n++;
      entry.r += data[i];
      entry.g += data[i + 1];
      entry.b += data[i + 2];
      histogram.set(bin, entry);
    }
  }
  if (!visible) throw Error('empty');
  const clear = { r: 0, g: 0, b: 0, a: 0 };
  const pal = ink
    ? [clear, { r: 0, g: 0, b: 0, a: 255 }]
    : [...histogram.values()]
        .sort((a, b) => b.n - a.n)
        .slice(0, 16)
        .map((p) => ({ r: Math.round(p.r / p.n), g: Math.round(p.g / p.n), b: Math.round(p.b / p.n), a: 255 }));
  if (!ink && visible < width * height) pal.unshift(clear);
  // Fixed palette and no random sampling. Retain small counters in Chinese glyphs.
  const paths = tracer.imagedataToTracedata(
    { width, height, data },
    {
      pal,
      colorquantcycles: 1,
      pathomit: ink ? 2 : 6,
      mincolorratio: 0,
      ltres: 0.2,
      qtres: 0.3,
      rightangleenhance: true,
      layering: 0,
    }
  );
  for (let i = 0; i < paths.layers.length; i++) if (!paths.palette[i].a) paths.layers[i] = [];
  if (paths.layers.reduce((s, l) => s + l.length, 0) > 12000) throw Error('complex');
  const svg = tracer.getsvgstring(paths, { viewbox: true, strokewidth: 0, roundcoords: 2, desc: false });
  if (svg.length > 4 * 1024 * 1024 || !svg.includes('<path ') || /NaN|Infinity|<image|<script|href=/.test(svg))
    throw Error('unsafe');
  return svg;
}
module.exports = { trace, decode };
if (require.main === module) {
  const [w, h, mime, mode] = process.argv.slice(2);
  try {
    process.stdout.write(trace(fs.readFileSync(0), Number(w), Number(h), mime, mode === 'ink'));
  } catch {
    process.exitCode = 21;
  }
}
