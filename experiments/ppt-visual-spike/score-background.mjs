/**
 * 生图背景的「构图服从度 / 文字区可用性」自动评分器
 *
 * 生图实验（实验 B）本身因凭据阻塞未能跑通，但评分器可以先落地并自检：
 * 等 provider 恢复后，5 次生成结果可以直接用它做客观打分，而不是靠肉眼。
 *
 * 指标（全部在 1920×1080 画布上计算）：
 *   contrast      文字色 vs 文字区平均底色的 WCAG 对比度
 *   clutter       文字区亮度标准差（越低越干净）
 *   edgeDensity   文字区强边缘像素占比（过高 = 视觉干扰/伪文字风险）
 *   composition   与无文字底稿的边缘图归一化互相关（越高 = 构图越服从）
 *
 * 用法：
 *   node score-background.mjs --bg output/ai-background.png [--ref output/visual-guide.png]
 */
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(__dirname, "output");

function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  return i === -1 ? fallback : process.argv[i + 1];
}

const bgPath = path.resolve(arg("--bg", path.join(OUT, "ai-background.png")));
const refPath = path.resolve(arg("--ref", path.join(OUT, "visual-guide.png")));
const W = 1920;
const H = 1080;

const THRESHOLDS = {
  contrastBody: 4.5,
  contrastLarge: 3.0,
  clutterMax: 28,
  edgeDensityMax: 0.06,
  compositionMin: 0.6,
};

async function loadGray(file) {
  const { data } = await sharp(file)
    .resize({ width: W, height: H, fit: "cover" })
    .greyscale()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return data;
}

async function loadRgb(file) {
  const { data } = await sharp(file)
    .resize({ width: W, height: H, fit: "cover" })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return data;
}

function sobel(gray) {
  const out = new Float32Array(W * H);
  for (let y = 1; y < H - 1; y++) {
    for (let x = 1; x < W - 1; x++) {
      const i = y * W + x;
      const gx =
        -gray[i - W - 1] + gray[i - W + 1] - 2 * gray[i - 1] + 2 * gray[i + 1] - gray[i + W - 1] + gray[i + W + 1];
      const gy =
        -gray[i - W - 1] - 2 * gray[i - W] - gray[i - W + 1] + gray[i + W - 1] + 2 * gray[i + W] + gray[i + W + 1];
      out[i] = Math.sqrt(gx * gx + gy * gy);
    }
  }
  return out;
}

function zoneStats(gray, edges, rgb, box) {
  const x0 = Math.max(1, Math.round(box.x));
  const y0 = Math.max(1, Math.round(box.y));
  const x1 = Math.min(W - 2, Math.round(box.x + box.width));
  const y1 = Math.min(H - 2, Math.round(box.y + box.height));
  let n = 0;
  let sum = 0;
  let sumSq = 0;
  let strong = 0;
  let r = 0;
  let g = 0;
  let b = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = y * W + x;
      const v = gray[i];
      sum += v;
      sumSq += v * v;
      if (edges[i] > 60) strong++;
      r += rgb[i * 3];
      g += rgb[i * 3 + 1];
      b += rgb[i * 3 + 2];
      n++;
    }
  }
  const mean = sum / n;
  const variance = Math.max(0, sumSq / n - mean * mean);
  return {
    meanLuma: Math.round(mean * 100) / 100,
    clutter: Math.round(Math.sqrt(variance) * 100) / 100,
    edgeDensity: Math.round((strong / n) * 10000) / 10000,
    meanRgb: [Math.round(r / n), Math.round(g / n), Math.round(b / n)],
  };
}

function relLuminance([r, g, b]) {
  const f = (v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

function contrastRatio(rgbA, rgbB) {
  const l1 = relLuminance(rgbA);
  const l2 = relLuminance(rgbB);
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100;
}

function parseColor(css) {
  const m = (css || "").match(/rgba?\(([^)]+)\)/);
  if (!m) return [0, 0, 0];
  const p = m[1].split(",").map((s) => parseFloat(s.trim()));
  return [p[0], p[1], p[2]];
}

function ncc(a, b, box) {
  const x0 = Math.max(1, Math.round(box.x));
  const y0 = Math.max(1, Math.round(box.y));
  const x1 = Math.min(W - 2, Math.round(box.x + box.width));
  const y1 = Math.min(H - 2, Math.round(box.y + box.height));
  let sa = 0;
  let sb = 0;
  let saa = 0;
  let sbb = 0;
  let sab = 0;
  let n = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = y * W + x;
      const va = a[i];
      const vb = b[i];
      sa += va;
      sb += vb;
      saa += va * va;
      sbb += vb * vb;
      sab += va * vb;
      n++;
    }
  }
  const ma = sa / n;
  const mb = sb / n;
  const cov = sab / n - ma * mb;
  const va = Math.sqrt(Math.max(1e-9, saa / n - ma * ma));
  const vb = Math.sqrt(Math.max(1e-9, sbb / n - mb * mb));
  return Math.round((cov / (va * vb)) * 1000) / 1000;
}

async function main() {
  const layout = JSON.parse(await fs.readFile(path.join(OUT, "layout.json"), "utf8"));
  const bgGray = await loadGray(bgPath);
  const bgRgb = await loadRgb(bgPath);
  const refGray = await loadGray(refPath);
  const bgEdges = sobel(bgGray);
  const refEdges = sobel(refGray);

  const rows = [];
  for (const el of layout.elements) {
    if (el.elementType !== "text") continue;
    const stats = zoneStats(bgGray, bgEdges, bgRgb, el);
    const textColor = parseColor(el.color);
    const isLarge = el.fontSize >= 24 || el.fontWeight >= 600;
    const contrast = contrastRatio(textColor, stats.meanRgb);
    const minContrast = isLarge ? THRESHOLDS.contrastLarge : THRESHOLDS.contrastBody;
    rows.push({
      id: el.elementId,
      fontSize: el.fontSize,
      contrast,
      contrastOk: contrast >= minContrast,
      clutter: stats.clutter,
      clutterOk: stats.clutter <= THRESHOLDS.clutterMax,
      edgeDensity: stats.edgeDensity,
      edgeOk: stats.edgeDensity <= THRESHOLDS.edgeDensityMax,
      meanRgb: stats.meanRgb,
    });
  }

  const fullBox = { x: 0, y: 0, width: W, height: H };
  const artBox = { x: 1120, y: 0, width: 800, height: 1080 };
  const composition = {
    full: ncc(bgEdges, refEdges, fullBox),
    artRegion: ncc(bgEdges, refEdges, artBox),
  };

  const summary = {
    background: path.basename(bgPath),
    thresholds: THRESHOLDS,
    zones: rows.length,
    contrastFail: rows.filter((r) => !r.contrastOk).map((r) => r.id),
    clutterFail: rows.filter((r) => !r.clutterOk).map((r) => r.id),
    edgeFail: rows.filter((r) => !r.edgeOk).map((r) => r.id),
    composition,
    compositionOk: composition.artRegion >= THRESHOLDS.compositionMin,
  };
  summary.pass =
    summary.contrastFail.length === 0 &&
    summary.clutterFail.length === 0 &&
    summary.edgeFail.length === 0 &&
    summary.compositionOk;

  await fs.writeFile(
    path.join(OUT, `score-${path.basename(bgPath, ".png")}.json`),
    JSON.stringify({ summary, zones: rows }, null, 2)
  );
  console.log(JSON.stringify(summary, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
