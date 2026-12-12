#!/usr/bin/env node
/**
 * 实验 C：layout.json → 原生 PPTX（pptxgenjs）
 *
 * 铁律：文字、数字、表格一律走原生元素，绝不转图片；
 * 生图结果只作为独立的艺术背景层（一张全幅图片对象）。
 *
 * 单位换算（逻辑画布 1920×1080 → 13.333×7.5in）：
 *   144 px = 1 in，1 px = 0.5 pt（不是把 CSS px 当 pt 用）
 *
 * 用法：
 *   node export-pptx.mjs [--bg output/ai-background.png] [--out output/final.pptx]
 *                       [--font "Microsoft YaHei"] [--no-bg]
 */
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import PptxGenJS from "pptxgenjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(__dirname, "output");

const PX_PER_IN = 144; // 1920px / 13.333in
const PX_TO_PT = 72 / PX_PER_IN; // 0.5

function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  return i === -1 ? fallback : process.argv[i + 1];
}

const bgPath = arg("--bg", path.join(OUT, "ai-background.png"));
const outPath = arg("--out", path.join(OUT, "final.pptx"));
const noBg = process.argv.includes("--no-bg");
const fontFace = arg("--font", "Microsoft YaHei");
const layoutPath = path.resolve(arg("--layout", path.join(OUT, "layout.json")));
const noCharSpacing = process.argv.includes("--no-char-spacing");

const inch = (px) => Math.round((px / PX_PER_IN) * 10000) / 10000;
const pt = (px) => Math.round(px * PX_TO_PT * 100) / 100;

function parseCssColor(color) {
  if (!color) return { hex: "000000", alpha: 1 };
  const m = color.match(/rgba?\(([^)]+)\)/);
  if (!m) return { hex: "000000", alpha: 1 };
  const parts = m[1].split(",").map((s) => parseFloat(s.trim()));
  const [r, g, b] = parts;
  const alpha = parts.length > 3 ? parts[3] : 1;
  const hex = (v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0");
  return { hex: `${hex(r)}${hex(g)}${hex(b)}`.toUpperCase(), alpha };
}

function cssColorToHex(color) {
  return parseCssColor(color).hex;
}

function alignOf(textAlign) {
  switch (textAlign) {
    case "right":
    case "end":
      return "right";
    case "center":
      return "center";
    default:
      return "left";
  }
}

async function main() {
  const layout = JSON.parse(await fs.readFile(layoutPath, "utf8"));
  const { width: W, height: H } = layout.canvas;

  const pptx = new PptxGenJS();
  pptx.defineLayout({ name: "SPIKE_16_9", width: inch(W), height: inch(H) });
  pptx.layout = "SPIKE_16_9";
  pptx.author = "研学实践宝 spike";
  pptx.title = "第一天｜响水河：水的溶蚀现场";

  const slide = pptx.addSlide();

  // ── 1. 艺术背景层（独立图片对象，可单独替换）────────────────────
  if (!noBg) {
    slide.addImage({
      path: bgPath,
      x: 0,
      y: 0,
      w: inch(W),
      h: inch(H),
      objectName: "art-background",
    });
  } else {
    slide.background = { color: "F6FAF4" };
  }

  // ── 2. 原生内容层（按 domIndex 顺序 = z 序）──────────────────────
  const elements = [...layout.elements].sort((a, b) => a.domIndex - b.domIndex);
  const exported = [];

  for (const el of elements) {
    if (el.elementType === "text") {
      const pad = el.padding || { top: 0, right: 0, bottom: 0, left: 0 };
      const borderLeft = el.borderLeftWidth || 0;
      const x = el.x + borderLeft + pad.left;
      const y = el.y + pad.top;
      const w = el.width - borderLeft - pad.left - pad.right;
      const h = el.height - pad.top - pad.bottom;

      // 左侧装饰条是独立结构元素，单独导出为原生矩形（不是背景的一部分）
      if (borderLeft > 0) {
        slide.addShape("rect", {
          x: inch(el.x),
          y: inch(el.y),
          w: inch(borderLeft),
          h: inch(el.height),
          fill: { color: cssColorToHex(el.borderLeftColor) },
          line: { type: "none" },
          objectName: `${el.elementId}-rule`,
        });
      }

      const runs = [];
      for (const block of el.blocks) {
        block.fragments.forEach((f, i) => {
          runs.push({
            text: f.text,
            options: {
              fontFace,
              fontSize: pt(f.fontSize),
              bold: f.fontWeight >= 600,
              italic: f.fontStyle === "italic",
              color: cssColorToHex(f.color),
              charSpacing: noCharSpacing ? 0 : f.letterSpacing ? pt(f.letterSpacing) : 0,
              breakLine: i === block.fragments.length - 1,
            },
          });
        });
      }

      const lineSpacingPt = el.lineHeight ? pt(el.lineHeight) : undefined;

      slide.addText(runs, {
        x: inch(x),
        y: inch(y),
        w: inch(w),
        h: inch(h),
        align: alignOf(el.textAlign),
        valign: "top",
        margin: 0,
        wrap: true,
        autoFit: false,
        lineSpacing: lineSpacingPt,
        objectName: el.elementId,
      });

      exported.push({ id: el.elementId, kind: "text", x, y, w, h, runs: runs.length });
    }

    if (el.elementType === "table") {
      const t = el.table;
      const rows = t.rows.map((row) =>
        row.cells.map((cell) => ({
          text: cell.text,
          options: {
            fontFace,
            fontSize: pt(cell.fontSize),
            bold: cell.fontWeight >= 600,
            color: cssColorToHex(cell.color),
            // 透明底色不能写成黑色：alpha=0 时不写 fill，交给表格默认无填充
            ...(parseCssColor(cell.backgroundColor).alpha > 0
              ? { fill: { color: cssColorToHex(cell.backgroundColor) } }
              : {}),
            align: alignOf(cell.textAlign),
            valign: "middle",
            // 坑：pptxgenjs v4 的单元格 margin 判断是「数组首项 >= 1 就按点，否则按英寸」，
            // 这里统一传英寸（<1），避免被当成英寸后放大 72 倍
            margin: [0, inch(cell.paddingRight || 14), 0, inch(cell.paddingLeft || 14)],
            // 表头无边框；正文单元格只有底边线（与设计稿一致）
            border: row.isHeader
              ? [
                  { type: "none" },
                  { type: "none" },
                  { type: "none" },
                  { type: "none" },
                ]
              : [
                  { type: "none" },
                  { type: "none" },
                  { type: "solid", color: "CFE0CF", pt: 0.75 },
                  { type: "none" },
                ],
          },
        }))
      );

      slide.addTable(rows, {
        x: inch(el.x),
        y: inch(el.y),
        w: inch(el.width),
        h: inch(el.height),
        colW: t.colWidths.map((cw) => inch(cw)),
        rowH: t.rows.map((r) => inch(r.height)),
        autoPage: false,
        objectName: el.elementId,
      });

      exported.push({
        id: el.elementId,
        kind: "table",
        x: el.x,
        y: el.y,
        w: el.width,
        h: el.height,
        rows: rows.length,
      });
    }
  }

  await pptx.writeFile({ fileName: outPath });
  await fs.writeFile(
    path.join(OUT, "export-manifest.json"),
    JSON.stringify(
      {
        out: path.basename(outPath),
        canvas: layout.canvas,
        pxPerInch: PX_PER_IN,
        fontFace,
        background: noBg ? null : path.basename(bgPath),
        elements: exported,
      },
      null,
      2
    )
  );
  console.log(JSON.stringify({ out: outPath, elements: exported.length }, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
