#!/usr/bin/env node
/**
 * 多页 PPTX 导出：layout-N.json → 一份多页原生 PPTX。
 *
 * 相比单页 export-pptx.mjs 增加了 rect 类型（卡片/色条/圆形徽标 → 原生形状），
 * 这是真实设计稿的必备能力：没有它，卡片底色和结构装饰会全部丢失。
 *
 * 用法：
 *   node deck/export-deck.mjs [--out output/deck/deck.pptx] [--font "Noto Sans CJK SC"]
 */
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import PptxGenJS from "pptxgenjs";
import { deckDir } from "./deck-kit.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SPIKE = path.resolve(__dirname, "..");
const OUT = deckDir();

const PX_PER_IN = 144;
const PX_TO_PT = 72 / PX_PER_IN;
const inch = (px) => Math.round((px / PX_PER_IN) * 10000) / 10000;
const pt = (px) => Math.round(px * PX_TO_PT * 100) / 100;

function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  return i === -1 ? fallback : process.argv[i + 1];
}

const outPath = path.resolve(arg("--out", path.join(OUT, "deck.pptx")));
const fontFace = arg("--font", "Noto Sans CJK SC");
// 对照实验开关：--linespacing off 时不写 spcPts 精确行距，用来验证首行基线下移的成因
const lineSpacingMode = arg("--linespacing", "on");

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
const cssColorToHex = (c) => parseCssColor(c).hex;

function alignOf(textAlign) {
  if (textAlign === "right" || textAlign === "end") return "right";
  if (textAlign === "center") return "center";
  return "left";
}

function addText(slide, el) {
  const pad = el.padding || { top: 0, right: 0, bottom: 0, left: 0 };
  const borderLeft = el.borderLeftWidth || 0;
  const x = el.x + borderLeft + pad.left;
  const y = el.y + pad.top;
  const w = el.width - borderLeft - pad.left - pad.right;
  const h = el.height - pad.top - pad.bottom;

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
          charSpacing: f.letterSpacing ? pt(f.letterSpacing) : 0,
          breakLine: i === block.fragments.length - 1,
        },
      });
    });
  }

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
    lineSpacing: lineSpacingMode === "off" ? undefined : el.lineHeight ? pt(el.lineHeight) : undefined,
    objectName: el.elementId,
  });
}

function addRect(slide, el) {
  const r = el.rect;
  const radius = r.borderRadius || 0;
  const useRound = radius >= 8;
  const fill = parseCssColor(r.backgroundColor);
  const lineW = Math.max(r.borderTopWidth, r.borderLeftWidth, r.borderRightWidth, r.borderBottomWidth);
  const lineColor = parseCssColor(r.borderColor);

  slide.addShape(useRound ? "roundRect" : "rect", {
    x: inch(el.x),
    y: inch(el.y),
    w: inch(el.width),
    h: inch(el.height),
    ...(useRound ? { rectRadius: inch(radius) } : {}),
    ...(fill.alpha > 0 ? { fill: { color: fill.hex } } : { fill: { type: "none" } }),
    ...(lineW > 0 && lineColor.alpha > 0
      ? { line: { color: lineColor.hex, width: pt(lineW) } }
      : { line: { type: "none" } }),
    objectName: el.elementId,
  });
}

function addTable(slide, el) {
  const t = el.table;
  const rows = t.rows.map((row) =>
    row.cells.map((cell) => ({
      text: cell.text,
      options: {
        fontFace,
        fontSize: pt(cell.fontSize),
        bold: cell.fontWeight >= 600,
        color: cssColorToHex(cell.color),
        ...(parseCssColor(cell.backgroundColor).alpha > 0
          ? { fill: { color: cssColorToHex(cell.backgroundColor) } }
          : {}),
        align: alignOf(cell.textAlign),
        valign: "middle",
        margin: [0, inch(cell.paddingRight || 14), 0, inch(cell.paddingLeft || 14)],
        border: row.isHeader
          ? [{ type: "none" }, { type: "none" }, { type: "none" }, { type: "none" }]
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
}

/**
 * 换行风险预检：浏览器里测到的最宽行 / 文本框可用宽度。
 * LibreOffice / PowerPoint 的字宽实现与浏览器不同（尤其半角空格、字距），
 * 实测会再宽几个百分点；比例过高就会在真实 PPTX 里折行，压住下方元素。
 * 这里只报告、不偷偷改宽度，保真度优先。
 */
function wrapRiskOf(el) {
  const pad = el.padding || { top: 0, right: 0, bottom: 0, left: 0 };
  const inner = el.width - (el.borderLeftWidth || 0) - pad.left - pad.right;
  const widest = Math.max(0, ...(el.lines || []).map((l) => l.width));
  if (!inner || !widest) return null;
  const ratio = widest / inner;
  return ratio >= 0.9 ? { id: el.elementId, widestLinePx: widest, innerWidthPx: inner, ratio: Math.round(ratio * 1000) / 1000 } : null;
}

async function main() {
  const layouts = [];
  for (let n = 1; ; n++) {
    const p = path.join(OUT, `layout-${n}.json`);
    try {
      layouts.push(JSON.parse(await fs.readFile(p, "utf8")));
    } catch {
      break;
    }
  }
  if (!layouts.length) throw new Error("没有找到 layout-N.json");

  const pptx = new PptxGenJS();
  pptx.defineLayout({ name: "SPIKE_16_9", width: inch(1920), height: inch(1080) });
  pptx.layout = "SPIKE_16_9";
  pptx.author = "研学实践宝 spike";
  pptx.title = "探秘喀斯特·地质研学 3 日（多页测试）";

  const manifest = [];
  for (let i = 0; i < layouts.length; i++) {
    const layout = layouts[i];
    const n = i + 1;
    const slide = pptx.addSlide();

    // 艺术背景层：一张独立图片对象，可单独替换
    slide.addImage({
      path: path.join(OUT, `visual-guide-${n}.png`),
      x: 0,
      y: 0,
      w: inch(1920),
      h: inch(1080),
      objectName: `art-background-${n}`,
    });

    const elements = [...layout.elements].sort((a, b) => a.domIndex - b.domIndex);
    const counts = { text: 0, rect: 0, table: 0 };
    const wrapRisk = [];
    for (const el of elements) {
      if (el.elementType === "text") {
        const risk = wrapRiskOf(el);
        if (risk) wrapRisk.push(risk);
        addText(slide, el);
        counts.text++;
      } else if (el.elementType === "rect") {
        addRect(slide, el);
        counts.rect++;
      } else if (el.elementType === "table") {
        addTable(slide, el);
        counts.table++;
      }
    }
    manifest.push({ page: n, elements: elements.length, ...counts, wrapRisk });
  }

  await pptx.writeFile({ fileName: outPath });
  await fs.writeFile(
    path.join(OUT, "export-manifest.json"),
    JSON.stringify(
      {
        out: path.basename(outPath),
        fontFace,
        pxPerInch: PX_PER_IN,
        wrapRiskTotal: manifest.reduce((s, p) => s + p.wrapRisk.length, 0),
        pages: manifest,
      },
      null,
      2
    )
  );
  console.log(JSON.stringify({ out: path.basename(outPath), pages: manifest }, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
