/**
 * OCR 语言数据供应链：tesseract chi_sim 识别模型（tessdata_fast 镜像）。
 * 文件不入 git（2.4MB 二进制），部署/克隆后跑一次即可。
 * gz 格式是 tesseract.js v6 的 langPath 读取约定（自行解压）。
 */
import { createWriteStream, existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { writeFileSync } from 'node:fs';

const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'ocrdata');
mkdirSync(dir, { recursive: true });
const target = join(dir, 'chi_sim.traineddata.gz');
if (existsSync(target)) {
  console.log('chi_sim.traineddata.gz 已存在，跳过');
  process.exit(0);
}
const url = 'https://github.com/tesseract-ocr/tessdata_fast/raw/main/chi_sim.traineddata';
console.log('下载 chi_sim 语言数据…');
const res = await fetch(url);
if (!res.ok) throw new Error(`下载失败 ${res.status}`);
const buf = Buffer.from(await res.arrayBuffer());
if (buf.length < 1_000_000) throw new Error('下载内容异常小，不是有效的语言数据');
writeFileSync(target, gzipSync(buf, 6));
console.log(`就绪：${target}（原始 ${(buf.length / 1048576).toFixed(1)}MB）`);
