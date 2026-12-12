#!/usr/bin/env node
/**
 * 实验 D（视觉口径）：设计稿 vs 真实 PPTX 渲染图的逐元素「墨迹」比对
 *
 * 为什么不用字体盒坐标做唯一判据：浏览器 Range 矩形是「内容区」，
 * pdftotext 的词盒是「字形盒」，两者在不同字体下定义不同，跨字体比较会失真。
 * 这里改为像素口径：把设计稿与渲染图分别减去同一张背景层，
 * 得到每个元素区域内的「文字/结构墨迹」，再比较墨迹外接框。
 *
 * 用法：
 *   node compare-render.mjs --render output/render-final/final-1.png \
 *        --preview output/preview.png --bg output/visual-guide.png \
 *        --layout output/layout.json --tag final
 */
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(__dirname, "output");
const W = 1920;
const H = 1080;

function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  return i === -1 ? fallback : process.argv[i + 1];
}

const renderPath = path.resolve(arg("--render", path.join(OUT, "render-final", "final-1.png")));
const previewPath = path.resolve(arg("--preview", path.join(OUT, "preview.png")));
const bgPath = path.resolve(arg("--bg", path.join(OUT, "visual-guide.png")));
const layoutPath = path.resolve(arg("--layout", path.join(OUT, "layout.json")));
const tag = arg("--tag", "final");
const THRESH = Number(arg("--thresh", "36"));

async function loadRgb(file) {
  const { data } = await sharp(file)
    .resize({ width: W, height: H, fit: "fill" })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return data;
}

/**
 * 逐像素归属：每个墨迹像素归给「包含它的元素框」。
 * 落在所有元素框之外的墨迹记为 orphan（= 溢出/错位的直接证据）。
 */
function inkByOwner(img, bg, elements) {
  const boxes = elements.map((el) => ({
    id: el.elementId,
    x0: Math.max(0, Math.round(el.x)),
    y0: Math.max(0, Math.round(el.y)),
    x1: Math.min(W, Math.round(el.x + el.width)),
    y1: Math.min(H, Math.round(el.y + el.height)),
  }));
  const acc = new Map(elements.map((el) => [el.elementId, { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity, ink: 0 }]));
  const orphan = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity, ink: 0 };

  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 3;
      const d = Math.max(
        Math.abs(img[i] - bg[i]),
        Math.abs(img[i + 1] - bg[i + 1]),
        Math.abs(img[i + 2] - bg[i + 2])
      );
      if (d <= THRESH) continue;
      let owner = null;
      for (const b of boxes) {
        if (x >= b.x0 && x < b.x1 && y >= b.y0 && y < b.y1) {
          owner = b.id;
          break;
        }
      }
      const target = owner ? acc.get(owner) : orphan;
      target.ink++;
      if (x < target.minX) target.minX = x;
      if (x > target.maxX) target.maxX = x;
      if (y < target.minY) target.minY = y;
      if (y > target.maxY) target.maxY = y;
    }
  }

  const toBox = (a) =>
    a.ink
      ? { x: a.minX, y: a.minY, w: a.maxX - a.minX + 1, h: a.maxY - a.minY + 1, ink: a.ink }
      : null;
  const out = {};
  for (const [id, a] of acc) out[id] = toBox(a);
  return { byElement: out, orphan: toBox(orphan) };
}

async function main() {
  const layout = JSON.parse(await fs.readFile(layoutPath, "utf8"));
  const [preview, render, bg] = await Promise.all([
    loadRgb(previewPath),
    loadRgb(renderPath),
    loadRgb(bgPath),
  ]);

  // 视觉对照图：|设计稿 - 渲染图| 放大后写出，便于肉眼核对
  const diff = Buffer.alloc(W * H * 3);
  for (let i = 0; i < W * H * 3; i++) {
    diff[i] = Math.min(255, Math.abs(preview[i] - render[i]) * 3);
  }
  await sharp(diff, { raw: { width: W, height: H, channels: 3 } })
    .png()
    .toFile(path.join(OUT, `diff-${tag}.png`));

  const prevInk = inkByOwner(preview, bg, layout.elements);
  const rendInk = inkByOwner(render, bg, layout.elements);

  // orphan 墨迹分布（16×9 网格），用于判断是背景重采样噪声还是真的溢出
  const orphanGrid = (img, bgInk) => {
    const grid = Array.from({ length: 9 }, () => Array(16).fill(0));
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = (y * W + x) * 3;
        const d = Math.max(
          Math.abs(img[i] - bgInk[i]),
          Math.abs(img[i + 1] - bgInk[i + 1]),
          Math.abs(img[i + 2] - bgInk[i + 2])
        );
        if (d > THRESH) grid[Math.floor((y / H) * 9)][Math.floor((x / W) * 16)]++;
      }
    }
    return grid;
  };

  const rows = [];
  for (const el of layout.elements) {
    const a = prevInk.byElement[el.elementId];
    const b = rendInk.byElement[el.elementId];
    if (!a || !b) {
      rows.push({ id: el.elementId, previewInk: !!a, renderInk: !!b });
      continue;
    }
    rows.push({
      id: el.elementId,
      dx: b.x - a.x,
      dy: b.y - a.y,
      dw: b.w - a.w,
      dh: b.h - a.h,
      inkRatio: Math.round((b.ink / a.ink) * 1000) / 1000,
      preview: a,
      render: b,
    });
  }

  const numeric = rows.filter((r) => r.dx !== undefined);
  const summary = {
    tag,
    render: path.relative(OUT, renderPath),
    elements: rows.length,
    missingInk: rows.filter((r) => r.previewInk === false || r.renderInk === false).map((r) => r.id),
    maxAbsDx: Math.max(...numeric.map((r) => Math.abs(r.dx))),
    maxAbsDy: Math.max(...numeric.map((r) => Math.abs(r.dy))),
    maxAbsDw: Math.max(...numeric.map((r) => Math.abs(r.dw))),
    maxAbsDh: Math.max(...numeric.map((r) => Math.abs(r.dh))),
    medianAbsDy: [...numeric].map((r) => Math.abs(r.dy)).sort((x, y) => x - y)[Math.floor(numeric.length / 2)],
    inkRatioMin: Math.min(...numeric.map((r) => r.inkRatio)),
    inkRatioMax: Math.max(...numeric.map((r) => r.inkRatio)),
    previewOrphanInk: prevInk.orphan,
    renderOrphanInk: rendInk.orphan,
    renderInkGrid: orphanGrid(render, bg),
  };
  summary.within5px = summary.maxAbsDx <= 5 && summary.maxAbsDy <= 5;

  await fs.writeFile(
    path.join(OUT, `ink-compare-${tag}.json`),
    JSON.stringify({ summary, rows, previewOrphan: prevInk.orphan, renderOrphan: rendInk.orphan }, null, 2)
  );
  console.log(JSON.stringify(summary, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
