#!/usr/bin/env node
/**
 * 多页验证：LibreOffice 渲染真实 PPTX → PDF → 逐页词盒 + PNG，
 * 再与设计稿逐页比对（内容准确率、元素框几何、换行、溢出、重叠）。
 *
 * 用法：
 *   node deck/verify-deck.mjs [--pptx output/deck/deck.pptx]
 */
import fs from "node:fs/promises";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import JSZip from "jszip";
import { deckDir } from "./deck-kit.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SPIKE = path.resolve(__dirname, "..");
const OUT = deckDir();
const IMAGE = process.env.SPIKE_RENDER_IMAGE || "ppt-spike-render";
const TAG = "deck";

const EMU_PER_IN = 914400;
const PX_PER_IN = 144;
const emuToPx = (emu) => Math.round((emu / EMU_PER_IN) * PX_PER_IN * 100) / 100;
const norm = (s) => (s || "").replace(/\s+/g, "");

// pdftotext -bbox-layout 输出的是 XML，词文本里的 & < > 是转义态，必须先解码
const unescapeXml = (s) =>
  s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");

function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  return i === -1 ? fallback : process.argv[i + 1];
}

const pptxPath = path.resolve(arg("--pptx", path.join(OUT, "deck.pptx")));

function docker(args, entrypoint) {
  return execFileSync(
    "docker",
    ["run", "--rm", "-e", "HOME=/tmp", "-v", `${OUT}:/work`, "--entrypoint", entrypoint, IMAGE, ...args],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }
  );
}

async function loadLayouts() {
  const out = [];
  for (let n = 1; ; n++) {
    try {
      out.push(JSON.parse(await fs.readFile(path.join(OUT, `layout-${n}.json`), "utf8")));
    } catch {
      break;
    }
  }
  return out;
}

// ── 1. XML 几何核对（逐页）────────────────────────────────────────
async function geometry(layouts) {
  const zip = await JSZip.loadAsync(await fs.readFile(pptxPath));
  const slideNames = Object.keys(zip.files)
    .filter((f) => /^ppt\/slides\/slide\d+\.xml$/.test(f))
    .sort((a, b) => Number(a.match(/\d+/)[0]) - Number(b.match(/\d+/)[0]));

  const perPage = [];
  for (let i = 0; i < layouts.length; i++) {
    const xml = await zip.file(slideNames[i]).async("string");
    const nodes = [];
    const re = /<p:(sp|pic|graphicFrame|grpSp)\b[\s\S]*?<\/p:\1>/g;
    let m;
    while ((m = re.exec(xml))) {
      const raw = m[0];
      const name = raw.match(/<p:cNvPr[^>]*name="([^"]*)"/)?.[1] ?? "";
      const off = raw.match(/<a:off\s+x="(-?\d+)"\s+y="(-?\d+)"/);
      const ext = raw.match(/<a:ext\s+cx="(\d+)"\s+cy="(\d+)"/);
      nodes.push({
        tag: m[1],
        name,
        x: off ? emuToPx(Number(off[1])) : null,
        y: off ? emuToPx(Number(off[2])) : null,
        w: ext ? emuToPx(Number(ext[1])) : null,
        h: ext ? emuToPx(Number(ext[2])) : null,
      });
    }
    const byName = new Map(nodes.filter((n) => n.name).map((n) => [n.name, n]));
    let maxDrift = 0;
    let missing = 0;
    for (const el of layouts[i].elements) {
      const node = byName.get(el.elementId);
      if (!node) {
        missing++;
        continue;
      }
      if (el.elementType === "rect") {
        maxDrift = Math.max(
          maxDrift,
          Math.abs(node.x - el.x),
          Math.abs(node.y - el.y),
          Math.abs(node.w - el.width),
          Math.abs(node.h - el.height)
        );
      }
    }
    perPage.push({
      page: i + 1,
      xmlNodes: nodes.length,
      expectedElements: layouts[i].elements.length,
      missingByName: missing,
      maxRectDriftPx: Math.round(maxDrift * 100) / 100,
      backgroundImage: nodes.some((n) => n.tag === "pic" && n.name.startsWith("art-background")),
    });
  }
  return perPage;
}

// ── 2. 渲染 ───────────────────────────────────────────────────────
async function render() {
  const dir = path.join(OUT, `render-${TAG}`);
  await fs.rm(dir, { recursive: true, force: true });
  await fs.mkdir(dir, { recursive: true });
  docker(["--headless", "--convert-to", "pdf", "--outdir", `/work/render-${TAG}`, `/work/${path.basename(pptxPath)}`], "soffice");
  const pdf = `/work/render-${TAG}/${path.basename(pptxPath).replace(/\.pptx$/, ".pdf")}`;
  docker(["-bbox-layout", pdf, `/work/render-${TAG}/deck.bbox.xml`], "pdftotext");
  docker(["-r", "144", "-png", pdf, `/work/render-${TAG}/deck`], "pdftoppm");
  return dir;
}

// ── 3. 逐页词盒（不做全局聚行，归属交给 comparePage）──────────────
function parsePages(xml) {
  const pages = [];
  const pageRe = /<page width="([\d.]+)" height="([\d.]+)">([\s\S]*?)<\/page>/g;
  let pm;
  while ((pm = pageRe.exec(xml))) {
    const pageW = Number(pm[1]);
    const pageH = Number(pm[2]);
    const sx = 1920 / pageW;
    const sy = 1080 / pageH;
    const words = [];
    for (const m of pm[3].matchAll(
      /<word xMin="([\d.-]+)" yMin="([\d.-]+)" xMax="([\d.-]+)" yMax="([\d.-]+)">([\s\S]*?)<\/word>/g
    )) {
      words.push({
        x: Number(m[1]) * sx,
        y: Number(m[2]) * sy,
        x2: Number(m[3]) * sx,
        y2: Number(m[4]) * sy,
        text: unescapeXml(m[5]),
      });
    }
    words.sort((a, b) => a.y - b.y || a.x - b.x);
    pages.push(words);
  }
  return pages;
}

// 设计稿里的「容器」：文本元素本身 + 表格的每个单元格
function buildContainers(layout) {
  const boxes = [];
  for (const el of layout.elements) {
    if (el.elementType === "text") {
      boxes.push({
        id: el.elementId,
        kind: "text",
        x: el.x,
        y: el.y,
        width: el.width,
        height: el.height,
        fontSize: el.fontSize,
        expected: norm(el.text),
        designLines: (el.lines || []).map((l) => ({ x: l.x, y: l.y, width: l.width, height: l.height })),
      });
    } else if (el.elementType === "table") {
      el.table.rows.forEach((row, ri) =>
        row.cells.forEach((cell, ci) => {
          boxes.push({
            id: `${el.elementId}#r${ri}c${ci}`,
            kind: "cell",
            x: cell.x,
            y: cell.y,
            width: cell.width,
            height: cell.height,
            fontSize: cell.fontSize,
            expected: norm(cell.text),
            designLines: null,
          });
        })
      );
    }
  }
  return boxes;
}

// 词归属：中心点落在哪个容器里就归谁；多个候选时取面积最小的那个
// （避免「01」和「活动简介」这种相邻元素被合并成一行）
function attribute(words, boxes) {
  const byBox = new Map(boxes.map((b) => [b.id, []]));
  const orphans = [];
  for (const w of words) {
    const cx = (w.x + w.x2) / 2;
    const cy = (w.y + w.y2) / 2;
    let best = null;
    let bestArea = Infinity;
    for (const b of boxes) {
      const tolY = 0.6 * b.fontSize + 4;
      if (cx >= b.x - 4 && cx <= b.x + b.width + 4 && cy >= b.y - tolY && cy <= b.y + b.height + tolY) {
        const area = b.width * b.height;
        if (area < bestArea) {
          best = b;
          bestArea = area;
        }
      }
    }
    if (best) byBox.get(best.id).push(w);
    else orphans.push(w);
  }
  return { byBox, orphans };
}

function rowsOf(words) {
  const ws = [...words].sort((a, b) => a.y - b.y || a.x - b.x);
  const rows = [];
  for (const w of ws) {
    const last = rows[rows.length - 1];
    if (last) {
      const overlap = Math.min(last.y2, w.y2) - Math.max(last.y, w.y);
      const minH = Math.min(last.y2 - last.y, w.y2 - w.y) || 1;
      if (overlap / minH >= 0.4) {
        last.words.push(w);
        last.y = Math.min(last.y, w.y);
        last.y2 = Math.max(last.y2, w.y2);
        continue;
      }
    }
    rows.push({ y: w.y, y2: w.y2, words: [w] });
  }
  return rows.map((r) => {
    const sorted = [...r.words].sort((a, b) => a.x - b.x);
    return {
      text: sorted.map((w) => w.text).join(""),
      x: sorted[0].x,
      y: r.y,
      x2: Math.max(...sorted.map((w) => w.x2)),
      y2: r.y2,
    };
  });
}

function comparePage(layout, words) {
  const boxes = buildContainers(layout);
  const { byBox, orphans } = attribute(words, boxes);
  const rows = [];
  const wrapChanged = [];
  let maxLineDrift = 0;
  let maxLineWidthDrift = 0;
  let worstLine = null;
  let worstWidth = null;
  for (const box of boxes) {
    const mine = rowsOf(byBox.get(box.id) || []);
    const renderedText = norm(mine.map((l) => l.text).join(""));
    // 词盒是字形盒（含上下伸部），比 CSS 行盒高，所以纵向留出按字号缩放的容差
    const tolX = 4;
    const tolY = Math.round((0.35 * box.fontSize + 4) * 100) / 100;
    const spilled = mine.filter(
      (l) => l.y2 > box.y + box.height + tolY || l.x2 > box.x + box.width + tolX || l.x < box.x - tolX || l.y < box.y - tolY
    );
    const spillDetail = spilled.length
      ? {
          bottomPx: Math.round(Math.max(0, ...spilled.map((l) => l.y2 - (box.y + box.height) - tolY)) * 100) / 100,
          rightPx: Math.round(Math.max(0, ...spilled.map((l) => l.x2 - (box.x + box.width) - tolX)) * 100) / 100,
          topPx: Math.round(Math.max(0, ...spilled.map((l) => box.y - l.y - tolY)) * 100) / 100,
          leftPx: Math.round(Math.max(0, ...spilled.map((l) => box.x - l.x - tolX)) * 100) / 100,
          lastLine: spilled[spilled.length - 1].text.slice(0, 24),
          renderedLines: mine.length,
        }
      : null;
    if (box.designLines && box.designLines.length && mine.length !== box.designLines.length) {
      wrapChanged.push({ id: box.id, design: box.designLines.length, rendered: mine.length });
    } else if (box.designLines && box.designLines.length === mine.length) {
      for (let i = 0; i < mine.length; i++) {
        const dx = mine[i].x - box.designLines[i].x;
        const dy = mine[i].y - box.designLines[i].y;
        const dw = mine[i].x2 - mine[i].x - box.designLines[i].width;
        if (Math.max(Math.abs(dx), Math.abs(dy)) > maxLineDrift) {
          maxLineDrift = Math.max(Math.abs(dx), Math.abs(dy));
          worstLine = { id: box.id, line: i, dx: Math.round(dx * 100) / 100, dy: Math.round(dy * 100) / 100 };
        }
        if (Math.abs(dw) > maxLineWidthDrift) {
          maxLineWidthDrift = Math.abs(dw);
          worstWidth = { id: box.id, line: i, dw: Math.round(dw * 100) / 100 };
        }
      }
    }
    rows.push({
      id: box.id,
      contentMatch: box.expected === renderedText,
      expectedText: box.expected.slice(0, 120),
      renderedText: renderedText.slice(0, 120),
      expectedChars: box.expected.length,
      renderedChars: renderedText.length,
      lines: mine.length,
      overflowPx: spilled.length
        ? Math.round(
            Math.max(
              ...spilled.map((l) =>
                Math.max(l.y2 - (box.y + box.height) - tolY, l.x2 - (box.x + box.width) - tolX, box.x - l.x - tolX, box.y - l.y - tolY)
              )
            )
          )
        : 0,
      spillDetail,
    });
  }

  const overlaps = [];
  for (let i = 0; i < layout.elements.length; i++) {
    for (let j = i + 1; j < layout.elements.length; j++) {
      const a = layout.elements[i];
      const b = layout.elements[j];
      if (a.elementType === "rect" || b.elementType === "rect") continue; // 卡片是容器，天然包住文字
      const ox = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
      const oy = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
      if (ox > 2 && oy > 2) overlaps.push({ a: a.elementId, b: b.elementId, ox: Math.round(ox), oy: Math.round(oy) });
    }
  }

  return {
    contentMismatch: rows.filter((r) => !r.contentMatch).map((r) => r.id),
    mismatchDetail: rows
      .filter((r) => !r.contentMatch)
      .map((r) => ({ id: r.id, expected: r.expectedText, rendered: r.renderedText })),
    overflow: rows.filter((r) => r.overflowPx > 0).map((r) => ({ id: r.id, px: r.overflowPx, ...r.spillDetail })),
    wrapChanged,
    worstLine,
    worstWidth,
    orphanWords: orphans.length,
    orphanSample: orphans.slice(0, 5).map((w) => ({ text: w.text, x: Math.round(w.x), y: Math.round(w.y) })),
    maxLineDriftPx: Math.round(maxLineDrift * 100) / 100,
    maxLineWidthDriftPx: Math.round(maxLineWidthDrift * 100) / 100,
    overlaps,
    textElements: rows.length,
    totalChars: rows.reduce((s, r) => s + r.expectedChars, 0),
  };
}

async function main() {
  const layouts = await loadLayouts();
  const geo = await geometry(layouts);
  const dir = await render();
  const bbox = await fs.readFile(path.join(dir, "deck.bbox.xml"), "utf8");
  const pages = parsePages(bbox);

  const perPage = [];
  for (let i = 0; i < layouts.length; i++) {
    const cmp = comparePage(layouts[i], pages[i] || []);
    perPage.push({ page: i + 1, ...geo[i], ...cmp });
  }

  const summary = {
    pptx: path.basename(pptxPath),
    pages: layouts.length,
    contentMismatchPages: perPage.filter((p) => p.contentMismatch.length).map((p) => p.page),
    overflowPages: perPage.filter((p) => p.overflow.length).map((p) => p.page),
    overlapPages: perPage.filter((p) => p.overlaps.length).map((p) => p.page),
    wrapChangedPages: perPage.filter((p) => p.wrapChanged.length).map((p) => p.page),
    orphanWordPages: perPage.filter((p) => p.orphanWords > 0).map((p) => p.page),
    maxLineDriftPx: Math.max(...perPage.map((p) => p.maxLineDriftPx)),
    maxLineWidthDriftPx: Math.max(...perPage.map((p) => p.maxLineWidthDriftPx)),
    maxRectDriftPx: Math.max(...perPage.map((p) => p.maxRectDriftPx)),
    missingByName: perPage.reduce((s, p) => s + p.missingByName, 0),
    allBackgroundsPresent: perPage.every((p) => p.backgroundImage),
    totalCharsChecked: perPage.reduce((s, p) => s + p.totalChars, 0),
  };

  await fs.writeFile(path.join(OUT, "verify-deck.json"), JSON.stringify({ summary, perPage }, null, 2));
  console.log(JSON.stringify({ summary, perPage }, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
