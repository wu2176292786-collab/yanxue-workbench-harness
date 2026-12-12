/**
 * 多页 deck 的共享设计工具：画布常量、通用样式、页眉页脚、输出目录解析。
 * build-deck.mjs（deck-a）与 build-deck-b.mjs（deck-b）共用，保证两套版式
 * 用同一套字号、配色与元素约定，测出来的偏差才有可比性。
 */
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const SPIKE = path.resolve(__dirname, "..");

/** 输出目录：默认 output/deck，可用 SPIKE_DECK_DIR 换成另一套 deck */
export function deckDir() {
  const rel = process.env.SPIKE_DECK_DIR || "output/deck";
  return path.isAbsolute(rel) ? rel : path.join(SPIKE, rel);
}

/** 真实业务数据：研学手册示例 JSON */
export function manualPath() {
  return (
    process.env.SPIKE_MANUAL_JSON ||
    path.resolve(SPIKE, "../../plugins/study-manual/examples/karst-geology-3d.json")
  );
}

export const esc = (s) =>
  String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

// 估算一行文字的像素宽度（设计期排版用；真实结果以 Playwright 截图为准）
export function textWidth(str, fontSize) {
  let w = 0;
  for (const ch of String(str)) {
    w += /[\u0000-\u00ff]/.test(ch) ? fontSize * 0.55 : fontSize;
  }
  return w;
}

export function lineCount(str, fontSize, availWidth) {
  return Math.max(1, Math.ceil(textWidth(str, fontSize) / availWidth));
}

export const CSS = `
:root {
  --ink: #1D2A24; --muted: #5E6E65; --primary: #12805C; --accent: #8BC34A;
  --accent-soft: #DDF2D5; --paper: #F6FAF4; --line: #CFE0CF; --deep: #073327;
}
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; background: #2b2b2b; }
.slide {
  position: relative; width: 1920px; height: 1080px; overflow: hidden;
  background: var(--paper); margin: 0 0 40px 0;
  font-family: "Noto Sans CJK SC", "Hiragino Sans GB", "Heiti SC", sans-serif;
}
.art { position: absolute; inset: 0; }
.native { position: absolute; }
h1, h2, h3, p, ul, ol { margin: 0; padding: 0; }

/* ── 通用页眉页脚 ── */
.band { position: absolute; left: 0; top: 0; width: 1920px; height: 12px;
  background: linear-gradient(90deg, var(--primary) 0%, var(--accent) 58%, #0E4A39 100%); }
.rule { position: absolute; left: 96px; top: 122px; width: 1728px; height: 2px;
  background: linear-gradient(90deg, var(--primary) 0%, rgba(18,128,92,0.1) 100%); }
.eyebrow { left: 96px; top: 66px; width: 700px; height: 32px; font-size: 22px; font-weight: 500;
  letter-spacing: 6px; color: var(--primary); line-height: 32px; }
.runhead { left: 1124px; top: 66px; width: 700px; height: 32px; font-size: 20px; font-weight: 400;
  letter-spacing: 2px; color: var(--muted); line-height: 32px; text-align: right; }
.pagetitle { left: 96px; top: 148px; width: 1728px; height: 84px; font-size: 58px; font-weight: 700;
  letter-spacing: 1px; color: var(--ink); line-height: 84px; }
.pagesub { left: 96px; top: 238px; width: 1728px; height: 36px; font-size: 24px; font-weight: 500;
  color: var(--primary); line-height: 36px; letter-spacing: 1px; }
.pageno { left: 1744px; top: 1000px; width: 80px; height: 28px; font-size: 18px; font-weight: 700;
  color: var(--primary); line-height: 28px; text-align: right; }
.footer { left: 96px; top: 1000px; width: 1500px; height: 28px; font-size: 17px; font-weight: 400;
  color: var(--muted); line-height: 28px; letter-spacing: 1px; }

/* ── 表格 ── */
table { width: 100%; border-collapse: collapse; table-layout: fixed; }
th, td { padding: 0 14px; text-align: left; vertical-align: middle; }
thead th { color: #FFFFFF; background: var(--primary); font-weight: 700; letter-spacing: 2px; }
tbody td { color: #2C3A33; font-weight: 400; border-bottom: 1px solid var(--line); }
tbody tr:last-child td { border-bottom: none; }
td.num { font-weight: 700; color: var(--primary); }

/* ── 卡片 ── */
.card { background: #FFFFFF; border: 1px solid var(--line); border-radius: 10px; }
.chip { background: var(--accent-soft); border-radius: 6px; }
.label { font-size: 19px; font-weight: 500; color: var(--primary); letter-spacing: 3px; line-height: 28px; }
`;

export function header(manual) {
  return `
  <div class="art"><div class="band"></div><div class="rule"></div></div>
  <div class="native eyebrow" data-el="eyebrow" data-type="text">研学实践 · 学习手册</div>
  <div class="native runhead" data-el="runhead" data-type="text">${esc(manual.meta.title)}</div>`;
}

export function footer(text, pageNo) {
  return `
  <div class="native footer" data-el="footer" data-type="text">${esc(text)}</div>
  <div class="native pageno" data-el="pageno" data-type="text">P.${String(pageNo).padStart(2, "0")}</div>`;
}

/** 把若干 <section class="slide"> 写成一份 deck.html */
export async function writeDeck({ outDir, pages, title, source }) {
  await fs.mkdir(outDir, { recursive: true });
  const html = `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8" /><title>${esc(title)}</title><style>${CSS}</style></head>
<body>
${pages.join("\n")}
</body>
</html>`;
  await fs.writeFile(path.join(outDir, "deck.html"), html);
  return { html: path.join(path.basename(outDir), "deck.html"), pages: pages.length, source };
}
