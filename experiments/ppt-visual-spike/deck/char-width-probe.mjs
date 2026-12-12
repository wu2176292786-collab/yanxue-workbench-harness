#!/usr/bin/env node
/**
 * 逐字宽度探针：同一个文本元素，浏览器逐字 Range 宽度 vs LibreOffice 渲染后的词盒宽度。
 * 用来定位「中英混排在真实 PPTX 里变宽」到底发生在哪类字符上。
 *
 * 用法：node deck/char-width-probe.mjs [--page 1] [--el coverTitle]
 */
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { deckDir } from "./deck-kit.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SPIKE = path.resolve(__dirname, "..");
const OUT = deckDir();

function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  return i === -1 ? fallback : process.argv[i + 1];
}
const pageNo = arg("--page", "1");
const elId = arg("--el", "coverTitle");

const css = `@font-face { font-family: "Noto Sans CJK SC"; src: url("file://${SPIKE}/fonts/NotoSansCJKsc-Regular.otf") format("opentype"); font-weight: 400; }
@font-face { font-family: "Noto Sans CJK SC"; src: url("file://${SPIKE}/fonts/NotoSansCJKsc-Bold.otf") format("opentype"); font-weight: 700; }
.slide, .slide * { font-family: "Noto Sans CJK SC", sans-serif !important; }`;

const browser = await chromium.launch({ channel: "chrome" });
const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
await page.goto("file://" + path.join(OUT, "deck.html"), { waitUntil: "load" });
await page.addStyleTag({ content: css });
await page.evaluate(() => document.fonts.ready);
const info = await page.evaluate(
  ({ pageNo, elId }) => {
    const slide = document.querySelector(`#p${pageNo}`);
    const o = slide.getBoundingClientRect();
    const el = slide.querySelector(`[data-el="${elId}"]`);
    if (!el) return null;
    const box = el.getBoundingClientRect();
    const chars = [];
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      for (let i = 0; i < node.nodeValue.length; i++) {
        const r = document.createRange();
        r.setStart(node, i);
        r.setEnd(node, i + 1);
        const b = r.getBoundingClientRect();
        chars.push({ ch: node.nodeValue[i], x: Math.round((b.left - o.left) * 100) / 100, w: Math.round(b.width * 100) / 100 });
      }
    }
    return { box: { x: box.left - o.left, y: box.top - o.top, w: box.width, h: box.height }, chars };
  },
  { pageNo, elId }
);
await browser.close();
if (!info) throw new Error(`找不到元素 ${elId}（第 ${pageNo} 页）`);

const xml = await fs.readFile(path.join(OUT, "render-deck", "deck.bbox.xml"), "utf8");
const pageRe = /<page width="([\d.]+)" height="([\d.]+)">([\s\S]*?)<\/page>/g;
let pm;
let idx = 0;
let words = [];
while ((pm = pageRe.exec(xml))) {
  idx++;
  if (String(idx) !== String(pageNo)) continue;
  const sx = 1920 / Number(pm[1]);
  const sy = 1080 / Number(pm[2]);
  for (const m of pm[3].matchAll(/<word xMin="([\d.-]+)" yMin="([\d.-]+)" xMax="([\d.-]+)" yMax="([\d.-]+)">([\s\S]*?)<\/word>/g)) {
    const w = { x: Number(m[1]) * sx, y: Number(m[2]) * sy, x2: Number(m[3]) * sx, y2: Number(m[4]) * sy, text: m[5] };
    const cx = (w.x + w.x2) / 2;
    const cy = (w.y + w.y2) / 2;
    if (cx >= info.box.x - 4 && cx <= info.box.x + info.box.w + 4 && cy >= info.box.y - 60 && cy <= info.box.y + info.box.h + 60) words.push(w);
  }
}
words.sort((a, b) => a.x - b.x);

const designTotal = info.chars.length ? info.chars[info.chars.length - 1].x + info.chars[info.chars.length - 1].w - info.chars[0].x : 0;
const renderTotal = words.length ? words[words.length - 1].x2 - words[0].x : 0;
console.log(`元素 ${elId}（第 ${pageNo} 页）框宽 ${info.box.w}px`);
console.log("设计稿逐字:", info.chars.map((c) => `${JSON.stringify(c.ch)}@${c.x}+${c.w}`).join(" "));
console.log("LO 词盒    :", words.map((w) => `${JSON.stringify(w.text)}@${w.x.toFixed(1)}+${(w.x2 - w.x).toFixed(1)}`).join(" "));
console.log(`总宽 设计 ${designTotal.toFixed(1)}px / LO ${renderTotal.toFixed(1)}px / 差 ${(renderTotal - designTotal).toFixed(1)}px`);
