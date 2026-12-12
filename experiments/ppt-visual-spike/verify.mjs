#!/usr/bin/env node
/**
 * 实验 D：最终文件渲染与质量验证
 *
 * 1. PPTX XML 几何核对（EMU → 1920 画布 px），与 layout.json 逐元素比对
 * 2. LibreOffice Headless（容器内，字体映射对齐生产 harness 镜像）渲染真实 PPTX
 *    → PDF → pdftotext -bbox-layout 提取真实渲染后的文字行盒
 *    → pdftoppm 输出 1920px 宽 PNG
 * 3. 逐元素比对：文字内容、行数（换行）、首行偏移、溢出、元素重叠
 *
 * 用法：
 *   node verify.mjs [--pptx output/final.pptx] [--tag final]
 */
import fs from "node:fs/promises";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import JSZip from "jszip";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(__dirname, "output");
const IMAGE = process.env.SPIKE_RENDER_IMAGE || "ppt-spike-render";

function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  return i === -1 ? fallback : process.argv[i + 1];
}

const pptxPath = path.resolve(arg("--pptx", path.join(OUT, "final.pptx")));
const tag = arg("--tag", "final");
const layoutPath = path.resolve(arg("--layout", path.join(OUT, "layout.json")));

const EMU_PER_IN = 914400;
const PX_PER_IN = 144;
const emuToPx = (emu) => Math.round((emu / EMU_PER_IN) * PX_PER_IN * 100) / 100;
const norm = (s) => (s || "").replace(/\s+/g, "");

// ── 1. XML 几何核对 ────────────────────────────────────────────────
async function geometryCheck(layout) {
  const zip = await JSZip.loadAsync(await fs.readFile(pptxPath));
  const xml = await zip.file("ppt/slides/slide1.xml").async("string");
  const pres = await zip.file("ppt/presentation.xml").async("string");
  const sz = pres.match(/<p:sldSz[^>]*cx="(\d+)"[^>]*cy="(\d+)"/);
  const slideW = emuToPx(Number(sz[1]));
  const slideH = emuToPx(Number(sz[2]));

  // 逐个顶层元素取 name + off/ext
  const nodes = [];
  const re = /<p:(sp|pic|graphicFrame|grpSp)\b[\s\S]*?<\/p:\1>/g;
  let m;
  while ((m = re.exec(xml))) {
    const raw = m[0];
    const name = raw.match(/<p:cNvPr[^>]*name="([^"]*)"/)?.[1] ?? "";
    const off = raw.match(/<a:off\s+x="(-?\d+)"\s+y="(-?\d+)"/);
    const ext = raw.match(/<a:ext\s+cx="(\d+)"\s+cy="(\d+)"/);
    const texts = [...raw.matchAll(/<a:t>([^<]*)<\/a:t>/g)].map((t) => t[1]).join("");
    nodes.push({
      tag: m[1],
      name,
      x: off ? emuToPx(Number(off[1])) : null,
      y: off ? emuToPx(Number(off[2])) : null,
      w: ext ? emuToPx(Number(ext[1])) : null,
      h: ext ? emuToPx(Number(ext[2])) : null,
      text: texts.slice(0, 60),
    });
  }

  const byName = new Map(nodes.filter((n) => n.name).map((n) => [n.name, n]));
  const rows = [];
  for (const el of layout.elements) {
    const node = byName.get(el.elementId);
    if (!node) {
      rows.push({ id: el.elementId, found: false });
      continue;
    }
    const pad = el.padding || { top: 0, right: 0, bottom: 0, left: 0 };
    const borderLeft = el.borderLeftWidth || 0;
    const expX = el.x + borderLeft + pad.left;
    const expY = el.y + pad.top;
    const expW = el.width - borderLeft - pad.left - pad.right;
    const expH = el.height - pad.top - pad.bottom;
    rows.push({
      id: el.elementId,
      found: true,
      tag: node.tag,
      dx: Math.round((node.x - expX) * 100) / 100,
      dy: Math.round((node.y - expY) * 100) / 100,
      dw: Math.round((node.w - expW) * 100) / 100,
      dh: Math.round((node.h - expH) * 100) / 100,
      nativeText: norm(node.text).length > 0,
    });
  }
  return { slideW, slideH, nodeCount: nodes.length, rows };
}

// ── 2. LibreOffice 渲染 ────────────────────────────────────────────
function docker(args, entrypoint) {
  return execFileSync(
    "docker",
    [
      "run",
      "--rm",
      "-e",
      "HOME=/tmp",
      "-v",
      `${OUT}:/work`,
      "--entrypoint",
      entrypoint,
      IMAGE,
      ...args,
    ],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }
  );
}

async function renderPptx() {
  const renderDir = path.join(OUT, `render-${tag}`);
  await fs.rm(renderDir, { recursive: true, force: true });
  await fs.mkdir(renderDir, { recursive: true });
  const base = path.basename(pptxPath);
  docker(["--headless", "--convert-to", "pdf", "--outdir", `/work/render-${tag}`, `/work/${base}`], "soffice");
  docker(["-bbox-layout", `/work/render-${tag}/${base.replace(/\.pptx$/, ".pdf")}`, `/work/render-${tag}/${tag}.bbox.xml`], "pdftotext");
  docker(["-r", "144", "-png", "-f", "1", "-l", "1", `/work/render-${tag}/${base.replace(/\.pptx$/, ".pdf")}`, `/work/render-${tag}/${tag}`], "pdftoppm");
  return renderDir;
}

// ── 3. 解析 PDF 词盒 → 重建视觉行 ──────────────────────────────────
// pdftotext 会把同一视觉行拆成多个 flow/block（如「研学实践」「·」「学习手册」），
// 因此这里不依赖 <line> 结构，而是取全部 <word>，按基线 + 水平间隙重新聚类成行。
function parseBbox(xml) {
  const pageMatch = xml.match(/<page width="([\d.]+)" height="([\d.]+)"/);
  const pageW = Number(pageMatch[1]);
  const pageH = Number(pageMatch[2]);
  const scaleX = 1920 / pageW;
  const scaleY = 1080 / pageH;

  const words = [];
  for (const m of xml.matchAll(
    /<word xMin="([\d.-]+)" yMin="([\d.-]+)" xMax="([\d.-]+)" yMax="([\d.-]+)">([\s\S]*?)<\/word>/g
  )) {
    words.push({
      x: Number(m[1]) * scaleX,
      y: Number(m[2]) * scaleY,
      x2: Number(m[3]) * scaleX,
      y2: Number(m[4]) * scaleY,
      text: m[5],
    });
  }
  // 两阶段聚类：
  // ① 按「垂直重叠比例」分出视觉行带（LibreOffice 渲染同段不同字号 run 时基线并不严格对齐，
  //    实测差 10px，所以不能按基线相等判断）
  // ② 行带内按 x 排序，再用水平间隙切分成独立文本块（同一行里的不同元素/表格单元格）
  words.sort((a, b) => a.y - b.y || a.x - b.x);
  const OVERLAP_MIN = 0.4;
  const X_GAP = 28; // px
  const bands = [];
  for (const w of words) {
    const band = bands[bands.length - 1];
    if (band) {
      const overlap = Math.min(band.y2, w.y2) - Math.max(band.y, w.y);
      const minH = Math.min(band.y2 - band.y, w.y2 - w.y) || 1;
      if (overlap / minH >= OVERLAP_MIN) {
        band.words.push(w);
        band.y = Math.min(band.y, w.y);
        band.y2 = Math.max(band.y2, w.y2);
        continue;
      }
    }
    bands.push({ y: w.y, y2: w.y2, words: [w] });
  }

  const lines = [];
  for (const band of bands) {
    const ws = [...band.words].sort((a, b) => a.x - b.x);
    let cur = null;
    for (const w of ws) {
      if (cur && w.x - cur.x2 <= X_GAP) {
        cur.text += w.text;
        cur.x2 = Math.max(cur.x2, w.x2);
        cur.y = Math.min(cur.y, w.y);
        cur.y2 = Math.max(cur.y2, w.y2);
      } else {
        cur = { text: w.text, x: w.x, y: w.y, x2: w.x2, y2: w.y2 };
        lines.push(cur);
      }
    }
  }
  return {
    pageW,
    pageH,
    lines: lines.map((l) => ({
      text: l.text,
      x: Math.round(l.x * 100) / 100,
      y: Math.round(l.y * 100) / 100,
      w: Math.round((l.x2 - l.x) * 100) / 100,
      h: Math.round((l.y2 - l.y) * 100) / 100,
    })),
  };
}

function compare(layout, rendered) {
  const rows = [];
  const used = new Set();
  for (const el of layout.elements) {
    const box = { x: el.x, y: el.y, w: el.width, h: el.height };
    const inside = rendered.lines.filter((l) => {
      const cx = l.x + l.w / 2;
      const cy = l.y + l.h / 2;
      return cx >= box.x - 24 && cx <= box.x + box.w + 24 && cy >= box.y - 24 && cy <= box.y + box.h + 24;
    });
    inside.forEach((l) => used.add(l));

    const expectedText = el.elementType === "table"
      ? norm(el.table.rows.flatMap((r) => r.cells.map((c) => c.text)).join(""))
      : norm(el.text);
    const renderedText = norm(inside.map((l) => l.text).join(""));
    const expectedLines = el.elementType === "table"
      ? el.table.rows.length
      : (el.lines || []).length;
    // 表格按「不同基线」计数（单元格各自成块，不能按行盒数算）
    const renderedLineCount = el.elementType === "table"
      ? new Set(inside.map((l) => Math.round(l.y / 6))).size
      : inside.length;

    const overflow = inside.filter(
      (l) => l.x < box.x - 3 || l.y < box.y - 3 || l.x + l.w > box.x + box.w + 3 || l.y + l.h > box.y + box.h + 3
    );
    const overflowDetail = inside
      .map((l) => ({
        text: l.text.slice(0, 18),
        left: Math.round((box.x - l.x) * 100) / 100,
        top: Math.round((box.y - l.y) * 100) / 100,
        right: Math.round((l.x + l.w - (box.x + box.w)) * 100) / 100,
        bottom: Math.round((l.y + l.h - (box.y + box.h)) * 100) / 100,
      }))
      .filter((d) => d.left > 3 || d.top > 3 || d.right > 3 || d.bottom > 3);

    rows.push({
      id: el.elementId,
      type: el.elementType,
      contentMatch: expectedText === renderedText,
      expectedChars: expectedText.length,
      renderedChars: renderedText.length,
      expectedLines,
      renderedLines: renderedLineCount,
      lineCountMatch: expectedLines === renderedLineCount,
      firstLineDy: inside.length && el.lines?.length
        ? Math.round((inside[0].y - el.lines[0].y) * 100) / 100
        : null,
      firstLineDx: inside.length && el.lines?.length
        ? Math.round((inside[0].x - el.lines[0].x) * 100) / 100
        : null,
      overflowLines: overflow.length,
      overflowDetail,
      renderedSample: inside.map((l) => l.text).slice(0, 6),
    });
  }

  // 元素重叠检测（基于渲染后的真实行盒）
  const overlaps = [];
  const els = layout.elements;
  for (let i = 0; i < els.length; i++) {
    for (let j = i + 1; j < els.length; j++) {
      const a = els[i];
      const b = els[j];
      const ox = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
      const oy = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
      if (ox > 2 && oy > 2) overlaps.push({ a: a.elementId, b: b.elementId, ox: Math.round(ox), oy: Math.round(oy) });
    }
  }

  return { rows, overlaps, unmatchedLines: rendered.lines.filter((l) => !used.has(l)).map((l) => l.text) };
}

async function main() {
  const layout = JSON.parse(await fs.readFile(layoutPath, "utf8"));
  const geometry = await geometryCheck(layout);
  const renderDir = await renderPptx();
  const bboxXml = await fs.readFile(path.join(renderDir, `${tag}.bbox.xml`), "utf8");
  const rendered = parseBbox(bboxXml);
  const cmp = compare(layout, rendered);

  const maxGeomDrift = Math.max(
    ...geometry.rows.filter((r) => r.found).flatMap((r) => [Math.abs(r.dx), Math.abs(r.dy), Math.abs(r.dw), Math.abs(r.dh)])
  );
  const summary = {
    pptx: path.basename(pptxPath),
    slideSizePx: { w: geometry.slideW, h: geometry.slideH },
    xmlNodes: geometry.nodeCount,
    maxGeometryDriftPx: maxGeomDrift,
    elementsChecked: cmp.rows.length,
    contentMismatch: cmp.rows.filter((r) => !r.contentMatch).map((r) => r.id),
    lineCountMismatch: cmp.rows.filter((r) => !r.lineCountMatch).map((r) => ({ id: r.id, expected: r.expectedLines, rendered: r.renderedLines })),
    overflowElements: cmp.rows.filter((r) => r.overflowLines > 0).map((r) => r.id),
    overlaps: cmp.overlaps,
    unmatchedRenderedLines: cmp.unmatchedLines,
    maxFirstLineDy: Math.max(...cmp.rows.map((r) => Math.abs(r.firstLineDy ?? 0))),
    maxFirstLineDx: Math.max(...cmp.rows.map((r) => Math.abs(r.firstLineDx ?? 0))),
  };

  const report = { summary, geometry: geometry.rows, render: cmp.rows, renderedLines: rendered.lines };
  await fs.writeFile(path.join(OUT, `verify-${tag}.json`), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(summary, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
