#!/usr/bin/env node
/**
 * 造一张「替代艺术素材」（不调用生图模型），用于：
 *   1. 验证受控背景合成回退路径（compose-background.mjs）
 *   2. 作为手术式编辑「替换背景」的替换图
 *   3. 作为评分器（score-background.mjs）的对照样本
 *
 * 同时生成一张故意很脏的背景，用来验证评分器能抓出「文字区被污染」。
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(__dirname, "output");

const altArt = `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="1080">
  <defs>
    <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#FCE3C0"/>
      <stop offset="55%" stop-color="#F2B98A"/>
      <stop offset="100%" stop-color="#C96F4A"/>
    </linearGradient>
    <linearGradient id="hill" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#8A4B3A"/>
      <stop offset="100%" stop-color="#3E1F1A"/>
    </linearGradient>
  </defs>
  <rect width="800" height="1080" fill="url(#sky)"/>
  <circle cx="560" cy="210" r="90" fill="#FFF6E6" opacity="0.9"/>
  <path d="M0 560 L90 430 L180 520 L280 360 L380 500 L470 400 L560 510 L660 420 L800 520 L800 1080 L0 1080 Z" fill="#B5624A" opacity="0.85"/>
  <path d="M-20 720 L80 580 L170 660 L260 520 L350 660 L440 560 L530 670 L620 540 L820 660 L820 1080 L-20 1080 Z" fill="url(#hill)"/>
  <ellipse cx="380" cy="830" rx="240" ry="54" fill="#F6D7B8" opacity="0.85"/>
  <rect x="0" y="880" width="800" height="200" fill="#2A1411"/>
</svg>`;

// 脏背景：整页铺高频噪点 + 横竖线条，专门污染文字安全区
const noisy = `<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1080">
  <rect width="1920" height="1080" fill="#20302A"/>
  <g stroke="#E8F5E9" stroke-width="2">
    ${Array.from({ length: 120 }, (_, i) => `<line x1="0" y1="${i * 9}" x2="1920" y2="${i * 9 + 40}"/>`).join("")}
    ${Array.from({ length: 200 }, (_, i) => `<line x1="${i * 10}" y1="0" x2="${i * 10 + 30}" y2="1080"/>`).join("")}
  </g>
  <g fill="#FFFFFF" font-family="sans-serif" font-size="28">
    ${Array.from({ length: 40 }, (_, i) => `<text x="${20 + (i % 10) * 180}" y="${60 + Math.floor(i / 10) * 240}">LOREM ${i} 伪文字</text>`).join("")}
  </g>
</svg>`;

await sharp(Buffer.from(altArt)).png().toFile(path.join(OUT, "art-panel-alt.png"));
await sharp(Buffer.from(noisy)).png().toFile(path.join(OUT, "bg-dirty.png"));
console.log(JSON.stringify({ wrote: ["art-panel-alt.png", "bg-dirty.png"] }, null, 2));
