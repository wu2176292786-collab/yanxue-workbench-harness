#!/usr/bin/env node
/**
 * 同口径位置偏差测量：浏览器设计稿 vs LibreOffice 渲染的真实 PPTX。
 *
 * 为什么不用 layout.json 的 lines 直接比 pdftotext 词盒：
 *   浏览器 Range.getClientRects 给的是字体框（ascent+descent），
 *   pdftotext 给的是字形盒，两者定义不同，纵向偏差会被系统性放大。
 * 这里改为在两张图上取同一元素区域的「墨迹像素包围盒」，口径一致。
 *
 * 用法：
 *   node deck/ink-compare.mjs [--pages 1,2] [--tol 5]
 */
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { deckDir } from "./deck-kit.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT = deckDir();
const W = 1920;
const H = 1080;
const RING = 8; // 背景取样环宽度
const THRESH = 45; // 与背景色的最大通道差，超过即视为墨迹

function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  return i === -1 ? fallback : process.argv[i + 1];
}
const only = arg("--pages", "");
const tol = Number(arg("--tol", "5"));

async function raw(file) {
  const { data, info } = await sharp(file).resize(W, H, { fit: "fill" }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, info };
}

function inkBox(img, box) {
  const { data, info } = img;
  const ch = info.channels;
  const x0 = Math.max(0, Math.floor(box.x - RING));
  const y0 = Math.max(0, Math.floor(box.y - RING));
  const x1 = Math.min(W, Math.ceil(box.x + box.width + RING));
  const y1 = Math.min(H, Math.ceil(box.y + box.height + RING));
  const px = (x, y) => {
    const i = (y * info.width + x) * ch;
    return [data[i], data[i + 1], data[i + 2]];
  };

  // 背景色 = 元素框外环的中位数（避开框内文字）
  const ring = [];
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const inside = x >= box.x && x < box.x + box.width && y >= box.y && y < box.y + box.height;
      if (!inside) ring.push(px(x, y));
    }
  }
  if (!ring.length) return null;
  const median = (i) => {
    const v = ring.map((p) => p[i]).sort((a, b) => a - b);
    return v[Math.floor(v.length / 2)];
  };
  const bg = [median(0), median(1), median(2)];

  // 墨迹只在元素框内部找：框外的相邻元素（卡片描边、隔壁文字）会污染包围盒。
  // 越界溢出由 verify-deck.mjs 的词盒检查负责，这里只量「框内位置偏差」。
  const sx0 = Math.max(0, Math.floor(box.x));
  const sy0 = Math.max(0, Math.floor(box.y));
  const sx1 = Math.min(W, Math.ceil(box.x + box.width));
  const sy1 = Math.min(H, Math.ceil(box.y + box.height));
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let y = sy0; y < sy1; y++) {
    for (let x = sx0; x < sx1; x++) {
      const p = px(x, y);
      const diff = Math.max(Math.abs(p[0] - bg[0]), Math.abs(p[1] - bg[1]), Math.abs(p[2] - bg[2]));
      if (diff > THRESH) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (minX === Infinity) return null;
  return { x: minX, y: minY, x2: maxX + 1, y2: maxY + 1 };
}

// 含半角空格 / 拉丁字母数字 / 间隔号的文本：LibreOffice 的字宽实现与浏览器不同
const MIXED = /[A-Za-z0-9 ·\-—–]/;

async function main() {
  const pages = [];
  for (let n = 1; ; n++) {
    try {
      pages.push(JSON.parse(await fs.readFile(path.join(OUT, `layout-${n}.json`), "utf8")));
    } catch {
      break;
    }
  }

  const perPage = [];
  for (let i = 0; i < pages.length; i++) {
    const n = i + 1;
    if (only && !only.split(",").includes(String(n))) continue;
    const design = await raw(path.join(OUT, `preview-${n}.png`));
    const render = await raw(path.join(OUT, `render-deck`, `deck-${n}.png`));

    const texts = pages[i].elements.filter((e) => e.elementType === "text");
    const rows = [];
    for (const el of texts) {
      // 与其它文本框重叠的元素不测（墨迹会互相污染）
      const clash = texts.some(
        (o) =>
          o !== el &&
          Math.min(el.x + el.width, o.x + o.width) - Math.max(el.x, o.x) > 2 &&
          Math.min(el.y + el.height, o.y + o.height) - Math.max(el.y, o.y) > 2
      );
      if (clash) continue;
      const a = inkBox(design, el);
      const b = inkBox(render, el);
      if (!a || !b) {
        rows.push({ id: el.elementId, skipped: !a ? "设计稿无墨迹" : "渲染无墨迹" });
        continue;
      }
      const d = { dx: b.x - a.x, dy: b.y - a.y, dRight: b.x2 - a.x2, dBottom: b.y2 - a.y2 };
      const worst = Math.max(Math.abs(d.dx), Math.abs(d.dy), Math.abs(d.dRight), Math.abs(d.dBottom));
      rows.push({
        id: el.elementId,
        text: (el.text || "").slice(0, 40),
        mixed: MIXED.test(el.text || ""),
        fontSize: el.fontSize,
        lineHeight: el.lineHeight,
        designInk: a,
        renderInk: b,
        ...d,
        worstPx: worst,
        over: worst > tol,
      });
    }
    const measured = rows.filter((r) => !r.skipped);
    perPage.push({
      page: n,
      measured: measured.length,
      skipped: rows.filter((r) => r.skipped).length,
      overTol: measured.filter((r) => r.over).map((r) => ({ id: r.id, worstPx: r.worstPx, dy: r.dy, dx: r.dx })),
      maxWorstPx: measured.length ? Math.max(...measured.map((r) => r.worstPx)) : 0,
      rows,
    });
  }

  const all = perPage.flatMap((p) => p.rows.filter((r) => !r.skipped));
  const stat = (rows) =>
    rows.length
      ? {
          count: rows.length,
          overTol: rows.filter((r) => r.over).length,
          medianWorstPx: rows.map((r) => r.worstPx).sort((a, b) => a - b)[Math.floor(rows.length / 2)],
          maxWorstPx: Math.max(...rows.map((r) => r.worstPx)),
        }
      : { count: 0 };
  const summary = {
    tolPx: tol,
    measuredElements: all.length,
    overTolCount: all.filter((r) => r.over).length,
    maxWorstPx: all.length ? Math.max(...all.map((r) => r.worstPx)) : 0,
    medianWorstPx: all.length ? all.map((r) => r.worstPx).sort((a, b) => a - b)[Math.floor(all.length / 2)] : 0,
    pureCjk: stat(all.filter((r) => !r.mixed)),
    mixedText: stat(all.filter((r) => r.mixed)),
  };
  await fs.writeFile(path.join(OUT, "ink-compare.json"), JSON.stringify({ summary, perPage }, null, 2));
  console.log(JSON.stringify({ summary, pages: perPage.map((p) => ({ page: p.page, measured: p.measured, maxWorstPx: p.maxWorstPx, overTol: p.overTol })) }, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
