#!/usr/bin/env node
/**
 * 多页渲染与测量：逐页输出 preview / visual-guide / layout / safe-zone-mask。
 *
 * 用法：
 *   node deck/render-deck.mjs [--font system|noto|noto-cjk] [--pages 1,2,3]
 */
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import sharp from "sharp";
import { measureSlide } from "../measure.mjs";
import { deckDir } from "./deck-kit.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SPIKE = path.resolve(__dirname, "..");
const OUT = deckDir();
const SLIDE_W = 1920;
const SLIDE_H = 1080;

function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  return i === -1 ? fallback : process.argv[i + 1];
}

const fontMode = arg("--font", "noto-cjk");
const only = arg("--pages", "");

const NOTO_FONT = path.join(SPIKE, "fonts", "NotoSansSC-VF.ttf");
const NOTO_CJK_REGULAR = path.join(SPIKE, "fonts", "NotoSansCJKsc-Regular.otf");
const NOTO_CJK_BOLD = path.join(SPIKE, "fonts", "NotoSansCJKsc-Bold.otf");

function fontCss() {
  if (fontMode === "noto") {
    return `@font-face { font-family: "Noto Sans SC"; src: url("file://${NOTO_FONT}") format("truetype"); font-weight: 100 900; }
            .slide, .slide * { font-family: "Noto Sans SC", sans-serif !important; }`;
  }
  if (fontMode === "noto-cjk") {
    return `@font-face { font-family: "Noto Sans CJK SC"; src: url("file://${NOTO_CJK_REGULAR}") format("opentype"); font-weight: 400; }
            @font-face { font-family: "Noto Sans CJK SC"; src: url("file://${NOTO_CJK_BOLD}") format("opentype"); font-weight: 700; }
            .slide, .slide * { font-family: "Noto Sans CJK SC", sans-serif !important; }`;
  }
  return "";
}

async function main() {
  await fs.mkdir(OUT, { recursive: true });
  const browser = await chromium.launch({ channel: "chrome" });
  const page = await browser.newPage({
    viewport: { width: SLIDE_W, height: SLIDE_H },
    deviceScaleFactor: 1,
  });
  await page.goto("file://" + path.join(OUT, "deck.html"), { waitUntil: "load" });
  if (fontCss()) await page.addStyleTag({ content: fontCss() });
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all(
      Array.from(document.images).map((img) =>
        img.complete ? Promise.resolve() : new Promise((r) => (img.onload = img.onerror = r))
      )
    );
  });

  const ids = await page.evaluate(() =>
    Array.from(document.querySelectorAll("section.slide")).map((s) => s.id)
  );
  const targets = only ? ids.filter((id) => only.split(",").includes(id.replace("p", ""))) : ids;

  const results = [];
  for (const id of targets) {
    const n = id.replace("p", "");
    const slide = page.locator(`#${id}`);
    const box = await slide.boundingBox();
    if (!box || Math.round(box.width) !== SLIDE_W || Math.round(box.height) !== SLIDE_H) {
      throw new Error(`${id} 画布尺寸异常：${JSON.stringify(box)}`);
    }

    const layout = await page.evaluate(measureSlide, { selector: `#${id}`, SLIDE_W, SLIDE_H });
    layout.pageId = id;
    layout.measurement = { fontMode };

    await slide.screenshot({ path: path.join(OUT, `preview-${n}.png`) });

    // 逐页隐藏原生内容后截图（visibility:hidden，不触发重排）
    await page.addStyleTag({ content: `#${id} [data-el] { visibility: hidden !important; }` });
    await slide.screenshot({ path: path.join(OUT, `visual-guide-${n}.png`) });

    const drift = await page.evaluate((sel) => {
      const slideEl = document.querySelector(sel);
      const origin = slideEl.getBoundingClientRect();
      return Array.from(slideEl.querySelectorAll("[data-el]")).map((el) => {
        const r = el.getBoundingClientRect();
        return {
          id: el.dataset.el,
          x: Math.round((r.left - origin.left) * 100) / 100,
          y: Math.round((r.top - origin.top) * 100) / 100,
          width: Math.round(r.width * 100) / 100,
          height: Math.round(r.height * 100) / 100,
        };
      });
    }, `#${id}`);
    layout.hideLayoutDrift = [];
    for (const el of layout.elements) {
      const now = drift.find((d) => d.id === el.elementId);
      if (!now) continue;
      const delta = Math.max(
        Math.abs(now.x - el.x),
        Math.abs(now.y - el.y),
        Math.abs(now.width - el.width),
        Math.abs(now.height - el.height)
      );
      if (delta > 0.01) layout.hideLayoutDrift.push({ id: el.elementId, delta });
    }

    // 安全区蒙版
    const pad = 12;
    const rects = layout.elements
      .map((el) => {
        const x = Math.max(0, el.x - pad);
        const y = Math.max(0, el.y - pad);
        const w = Math.min(SLIDE_W - x, el.width + pad * 2);
        const h = Math.min(SLIDE_H - y, el.height + pad * 2);
        return `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="#ffffff"/>`;
      })
      .join("");
    await sharp(
      Buffer.from(
        `<svg xmlns="http://www.w3.org/2000/svg" width="${SLIDE_W}" height="${SLIDE_H}"><rect width="100%" height="100%" fill="#000000"/>${rects}</svg>`
      )
    )
      .png()
      .toFile(path.join(OUT, `safe-zone-mask-${n}.png`));

    await fs.writeFile(path.join(OUT, `layout-${n}.json`), JSON.stringify(layout, null, 2));
    results.push({
      page: n,
      elements: layout.elements.length,
      text: layout.elements.filter((e) => e.elementType === "text").length,
      table: layout.elements.filter((e) => e.elementType === "table").length,
      rect: layout.elements.filter((e) => e.elementType === "rect").length,
      hideLayoutDrift: layout.hideLayoutDrift.length,
    });
  }

  await browser.close();
  console.log(JSON.stringify({ fontMode, pages: results }, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
