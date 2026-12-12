#!/usr/bin/env node
/**
 * 受控背景合成（方案 B 的回退路径，不依赖生图模型的构图服从度）
 *
 * 思路：把「艺术区」当独立素材生成（任意尺寸/比例），再由确定性代码按
 * 设计稿坐标贴回底稿，得到 1920×1080 的完整背景层。文字安全区完全不被触碰。
 *
 * 用法：
 *   node compose-background.mjs --art <素材图> [--out output/ai-background.png]
 *                               [--region 1120,0,800,1080]
 */
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(__dirname, "output");

function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  return i === -1 ? fallback : process.argv[i + 1];
}

const artPath = arg("--art", path.join(OUT, "art-panel.png"));
const outPath = arg("--out", path.join(OUT, "ai-background.png"));
const [rx, ry, rw, rh] = arg("--region", "1120,0,800,1080").split(",").map(Number);

async function main() {
  const base = await fs.readFile(path.join(OUT, "visual-guide.png"));
  const art = await fs.readFile(artPath);

  // 素材按 cover 方式铺满艺术区（不拉伸变形），多余部分居中裁掉
  const fitted = await sharp(art)
    .resize({ width: rw, height: rh, fit: "cover", position: "centre" })
    .png()
    .toBuffer();

  await sharp(base)
    .composite([{ input: fitted, left: rx, top: ry }])
    .png()
    .toFile(outPath);

  const meta = await sharp(outPath).metadata();
  console.log(JSON.stringify({ out: path.basename(outPath), width: meta.width, height: meta.height, region: [rx, ry, rw, rh] }, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
