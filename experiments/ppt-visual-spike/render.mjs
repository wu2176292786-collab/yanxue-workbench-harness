#!/usr/bin/env node
/**
 * 实验 A：Playwright 渲染与布局测量
 *
 * 输出：
 *   output/preview.png        完整设计稿
 *   output/visual-guide.png   去除原生文字/结构内容后的生图参考图（布局不变）
 *   output/layout.json        元素坐标、尺寸、样式、行盒
 *   output/safe-zone-mask.png 文字与重要内容安全区蒙版（白 = 必须保持干净）
 *
 * 关键约束：隐藏原生内容时只用 visibility:hidden，绝不用 display:none，
 * 保证视觉参考图与设计稿的构图 100% 一致。
 */
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import sharp from "sharp";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(__dirname, "output");
const SLIDE_W = 1920;
const SLIDE_H = 1080;

const px = (v) => Math.round(v * 100) / 100;

function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  return i === -1 ? fallback : process.argv[i + 1];
}

// --tag base 时写规范文件名；其他 tag 写带后缀的文件名，便于同页面多字体对照
const tag = arg("--tag", "base");
const fontMode = arg("--font", "system");
const name = (base) => (tag === "base" ? base : base.replace(/(\.\w+)$/, `-${tag}$1`));

const NOTO_FONT = path.join(__dirname, "fonts", "NotoSansSC-VF.ttf");
const NOTO_CJK_REGULAR = path.join(__dirname, "fonts", "NotoSansCJKsc-Regular.otf");
const NOTO_CJK_BOLD = path.join(__dirname, "fonts", "NotoSansCJKsc-Bold.otf");

async function main() {
  await fs.mkdir(OUT, { recursive: true });

  const browser = await chromium.launch({ channel: "chrome" });
  const page = await browser.newPage({
    viewport: { width: SLIDE_W, height: SLIDE_H },
    deviceScaleFactor: 1,
  });

  const htmlPath = path.join(__dirname, "slide.html");
  await page.goto("file://" + htmlPath, { waitUntil: "load" });
  if (fontMode === "noto" || fontMode === "noto-cjk") {
    // 用与渲染容器相同的字体测量，验证「字体不一致」是不是位置偏差的根因。
    // noto      = Google Fonts 可变字体 Noto Sans SC（与容器里的静态 CJK 字体同族但不同文件）
    // noto-cjk  = 从容器镜像里抽出来的同一份静态 Noto Sans CJK SC（真正的同字体对照）
    const faces =
      fontMode === "noto"
        ? `@font-face { font-family: "Noto Sans SC"; src: url("file://${NOTO_FONT}") format("truetype"); font-weight: 100 900; }
           body, #slide, #slide * { font-family: "Noto Sans SC", sans-serif !important; }`
        : `@font-face { font-family: "Noto Sans CJK SC"; src: url("file://${NOTO_CJK_REGULAR}") format("opentype"); font-weight: 400; }
           @font-face { font-family: "Noto Sans CJK SC"; src: url("file://${NOTO_CJK_BOLD}") format("opentype"); font-weight: 700; }
           body, #slide, #slide * { font-family: "Noto Sans CJK SC", sans-serif !important; }`;
    await page.addStyleTag({
      content: faces,
    });
  }
  // 字体与异步内容就绪
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all(
      Array.from(document.images).map((img) =>
        img.complete ? Promise.resolve() : new Promise((r) => (img.onload = img.onerror = r))
      )
    );
  });

  const slide = page.locator("#slide");
  const slideBox = await slide.boundingBox();
  if (!slideBox || slideBox.width !== SLIDE_W || slideBox.height !== SLIDE_H) {
    throw new Error(`画布尺寸异常: ${JSON.stringify(slideBox)}`);
  }

  // ── 1. 完整设计稿 ────────────────────────────────────────────────
  await slide.screenshot({ path: path.join(OUT, name("preview.png")) });

  // ── 2. 布局测量（隐藏之前测，保证文字真实参与排版）───────────────
  const layout = await page.evaluate(({ SLIDE_W, SLIDE_H }) => {
    const slideEl = document.getElementById("slide");
    const origin = slideEl.getBoundingClientRect();
    const rel = (r) => ({
      x: r.left - origin.left,
      y: r.top - origin.top,
      width: r.width,
      height: r.height,
    });
    const round = (v) => Math.round(v * 100) / 100;

    function extractLines(el) {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      const lines = [];
      let node;
      while ((node = walker.nextNode())) {
        const text = node.nodeValue || "";
        for (let i = 0; i < text.length; i++) {
          const range = document.createRange();
          range.setStart(node, i);
          range.setEnd(node, i + 1);
          const rects = range.getClientRects();
          if (!rects.length) continue;
          const r = rects[0];
          if (r.width === 0 && r.height === 0) continue;
          const last = lines[lines.length - 1];
          const overlap = last
            ? Math.min(last.bottom, r.bottom) - Math.max(last.top, r.top)
            : 0;
          const minH = Math.min(last ? last.bottom - last.top : 0, r.height) || 1;
          if (last && overlap / minH > 0.4) {
            last.text += text[i];
            last.left = Math.min(last.left, r.left);
            last.right = Math.max(last.right, r.right);
            last.bottom = Math.max(last.bottom, r.bottom);
          } else {
            lines.push({
              text: text[i],
              top: r.top,
              bottom: r.bottom,
              left: r.left,
              right: r.right,
            });
          }
        }
      }
      return lines.map((l) => ({
        text: l.text,
        x: round(l.left - origin.left),
        y: round(l.top - origin.top),
        width: round(l.right - l.left),
        height: round(l.bottom - l.top),
      }));
    }

    const elements = [];
    const nodes = Array.from(slideEl.querySelectorAll("[data-el]"));
    nodes.forEach((el, domIndex) => {
      const cs = getComputedStyle(el);
      const box = rel(el.getBoundingClientRect());
      const type = el.dataset.type || "text";
      const base = {
        elementId: el.dataset.el,
        elementType: type,
        domIndex,
        zIndex: cs.zIndex === "auto" ? domIndex : Number(cs.zIndex),
        x: round(box.x),
        y: round(box.y),
        width: round(box.width),
        height: round(box.height),
        fontFamily: cs.fontFamily,
        fontSize: parseFloat(cs.fontSize),
        fontWeight: Number(cs.fontWeight),
        lineHeight: cs.lineHeight === "normal" ? null : parseFloat(cs.lineHeight),
        letterSpacing: cs.letterSpacing === "normal" ? 0 : parseFloat(cs.letterSpacing),
        color: cs.color,
        textAlign: cs.textAlign,
        text: (el.innerText || "").replace(/\s+/g, " ").trim(),
      };

      if (type === "text") {
        base.lines = extractLines(el);
        base.padding = {
          top: parseFloat(cs.paddingTop),
          right: parseFloat(cs.paddingRight),
          bottom: parseFloat(cs.paddingBottom),
          left: parseFloat(cs.paddingLeft),
        };
        base.borderLeftWidth = parseFloat(cs.borderLeftWidth);
        base.borderLeftColor = cs.borderLeftColor;

        // 段落 → 行内片段（叶子文本节点），保留每段的字号/字重/颜色/斜体
        const blockOf = (node) => {
          let cur = node.parentElement;
          while (cur && cur !== el) {
            const d = getComputedStyle(cur).display;
            if (/^(block|flex|list-item|table-cell|grid)$/.test(d)) return cur;
            cur = cur.parentElement;
          }
          return el;
        };
        const blocks = [];
        let current = null;
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        let node;
        while ((node = walker.nextNode())) {
          const text = node.nodeValue || "";
          if (!text.trim()) continue;
          const parent = node.parentElement;
          const pcs = getComputedStyle(parent);
          const owner = blockOf(node);
          if (!current || current.owner !== owner) {
            current = { owner, fragments: [] };
            blocks.push(current);
          }
          const range = document.createRange();
          range.selectNodeContents(node);
          const rects = Array.from(range.getClientRects());
          const r = rects[0];
          current.fragments.push({
            text,
            tag: parent.tagName.toLowerCase(),
            fontFamily: pcs.fontFamily,
            fontSize: parseFloat(pcs.fontSize),
            fontWeight: Number(pcs.fontWeight),
            fontStyle: pcs.fontStyle,
            color: pcs.color,
            letterSpacing: pcs.letterSpacing === "normal" ? 0 : parseFloat(pcs.letterSpacing),
            lineHeight: pcs.lineHeight === "normal" ? null : parseFloat(pcs.lineHeight),
            x: r ? round(r.left - origin.left) : null,
            y: r ? round(r.top - origin.top) : null,
            width: r ? round(r.width) : null,
            height: r ? round(r.height) : null,
          });
        }
        base.blocks = blocks;
      }

      if (type === "table") {
        const table = el.querySelector("table");
        const cols = Array.from(table.querySelectorAll("col")).map((c) =>
          round(parseFloat(getComputedStyle(c).width))
        );
        const rows = Array.from(table.querySelectorAll("tr")).map((tr) => {
          const rb = rel(tr.getBoundingClientRect());
          return {
            y: round(rb.y),
            height: round(rb.height),
            isHeader: !!tr.querySelector("th"),
            cells: Array.from(tr.children).map((cell) => {
              const ccs = getComputedStyle(cell);
              const cb = rel(cell.getBoundingClientRect());
              return {
                text: (cell.innerText || "").trim(),
                x: round(cb.x),
                y: round(cb.y),
                width: round(cb.width),
                height: round(cb.height),
                fontSize: parseFloat(ccs.fontSize),
                fontWeight: Number(ccs.fontWeight),
                color: ccs.color,
                backgroundColor: ccs.backgroundColor,
                textAlign: ccs.textAlign,
                paddingLeft: parseFloat(ccs.paddingLeft),
                paddingRight: parseFloat(ccs.paddingRight),
              };
            }),
          };
        });
        base.table = { colWidths: cols, rows };
      }

      elements.push(base);
    });

    return {
      canvas: { width: SLIDE_W, height: SLIDE_H },
      slideRect: { x: 0, y: 0, width: SLIDE_W, height: SLIDE_H },
      userAgent: navigator.userAgent,
      elements,
    };
  }, { SLIDE_W, SLIDE_H });

  // ── 3. 去文字/去原生内容的生图参考图 ─────────────────────────────
  await page.addStyleTag({
    content: `[data-el] { visibility: hidden !important; }`,
  });
  await slide.screenshot({ path: path.join(OUT, name("visual-guide.png")) });

  // 复测：隐藏后元素几何必须完全不变（证明没有触发重排）
  const afterHide = await page.evaluate(() => {
    const slideEl = document.getElementById("slide");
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
  });
  const drift = [];
  for (const el of layout.elements) {
    const now = afterHide.find((a) => a.id === el.elementId);
    if (!now) continue;
    const d = Math.max(
      Math.abs(now.x - el.x),
      Math.abs(now.y - el.y),
      Math.abs(now.width - el.width),
      Math.abs(now.height - el.height)
    );
    if (d > 0.01) drift.push({ id: el.elementId, delta: d });
  }
  layout.hideLayoutDrift = drift;

  await browser.close();

  // ── 4. 安全区蒙版（白 = 原生内容必须落在这里，生图需保持干净）────
  const pad = 12;
  const svgRects = layout.elements
    .map((el) => {
      const x = Math.max(0, el.x - pad);
      const y = Math.max(0, el.y - pad);
      const w = Math.min(SLIDE_W - x, el.width + pad * 2);
      const h = Math.min(SLIDE_H - y, el.height + pad * 2);
      return `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="#ffffff"/>`;
    })
    .join("");
  const maskSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${SLIDE_W}" height="${SLIDE_H}"><rect width="100%" height="100%" fill="#000000"/>${svgRects}</svg>`;
  await sharp(Buffer.from(maskSvg))
    .png()
    .toFile(path.join(OUT, name("safe-zone-mask.png")));

  layout.measurement = { tag, fontMode };
  await fs.writeFile(path.join(OUT, name("layout.json")), JSON.stringify(layout, null, 2));

  console.log(
    JSON.stringify(
      {
        elements: layout.elements.length,
        textElements: layout.elements.filter((e) => e.elementType === "text").length,
        hideLayoutDrift: drift.length,
        tag,
        fontMode,
        outputs: [name("preview.png"), name("visual-guide.png"), name("layout.json"), name("safe-zone-mask.png")],
      },
      null,
      2
    )
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
