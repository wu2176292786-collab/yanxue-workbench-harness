#!/usr/bin/env node
/**
 * 字体供应链：把印刷合成用的开源字体拉取到 study-mock/server/fonts/（gitignored，不入库）。
 * 全部 SIL OFL 或同级自由商用授权；幂等——已存在且大小匹配即跳过。
 *
 * 字体选型（M1 决策，见 docs/plans/2026-12-18-studio-print-pipeline.md）：
 * - 得意黑 Smiley Sans Oblique：物料标题展示字，OFL-1.1，atelier-anchor/smiley-sans
 * - 霞鹜文楷 LXGW WenKai：温暖正文/证书类，OFL-1.1，lxgw/LxgwWenKai
 * - 思源黑体 Source Han Sans SC VF：印刷正文标准黑体，OFL，adobe-fonts/source-han-sans
 */
import { createWriteStream, existsSync, mkdirSync, statSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const fontsDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'fonts');
mkdirSync(fontsDir, { recursive: true });

const targets = [
  { file: 'SmileySans-Oblique.ttf', minBytes: 2_000_000, note: '得意黑' },
  { file: 'LXGWWenKai-Regular.ttf', minBytes: 8_000_000, note: '霞鹜文楷' },
  { file: 'SourceHanSansCN-Regular.otf', minBytes: 5_000_000, note: '思源黑体CN-Regular' },
  { file: 'SourceHanSansCN-Bold.otf', minBytes: 5_000_000, note: '思源黑体CN-Bold' },
];

const ok = (f) => existsSync(join(fontsDir, f.file)) && statSync(join(fontsDir, f.file)).size >= f.minBytes;
if (targets.every(ok)) { console.log('fonts: 全部就位，跳过'); process.exit(0); }

const tmp = join(fontsDir, '.tmp-download');
mkdirSync(tmp, { recursive: true });
const curl = (url, out) => execFileSync('curl', ['-sfL', '--max-time', '300', '-o', out, url], { stdio: 'inherit' });

if (!ok(targets[0])) {
  console.log('fonts: 下载得意黑…');
  const zip = join(tmp, 'smiley.zip');
  curl('https://github.com/atelier-anchor/smiley-sans/releases/download/v2.0.1/smiley-sans-v2.0.1.zip', zip);
  execFileSync('unzip', ['-o', '-q', zip, '-d', join(tmp, 'smiley')]);
  const found = execFileSync('find', [join(tmp, 'smiley'), '-name', 'SmileySans-Oblique.ttf']).toString().trim().split('\n')[0];
  execFileSync('cp', [found, join(fontsDir, 'SmileySans-Oblique.ttf')]);
}
if (!ok(targets[1])) {
  console.log('fonts: 下载霞鹜文楷…');
  const zip = join(tmp, 'lxgw.zip');
  curl('https://github.com/lxgw/LxgwWenKai/releases/download/v1.530/lxgw-wenkai-v1.530.zip', zip);
  execFileSync('unzip', ['-o', '-q', zip, '-d', join(tmp, 'lxgw')]);
  const found = execFileSync('find', [join(tmp, 'lxgw'), '-name', 'LXGWWenKai-Regular.ttf']).toString().trim().split('\n')[0];
  execFileSync('cp', [found, join(fontsDir, 'LXGWWenKai-Regular.ttf')]);
}
// 静态 OTF——可变字体在 resvg/fontdb 下整段文字静默不渲染（2026-12-18 实证），不用。
for (const [i, weight] of [[2, 'Regular'], [3, 'Bold']]) {
  if (!ok(targets[i])) {
    console.log(`fonts: 下载思源黑体CN-${weight}…`);
    curl(`https://raw.githubusercontent.com/adobe-fonts/source-han-sans/release/SubsetOTF/CN/SourceHanSansCN-${weight}.otf`, join(fontsDir, `SourceHanSansCN-${weight}.otf`));
  }
}
for (const f of targets) {
  if (!ok(f)) { console.error(`fonts: ${f.note} ${f.file} 拉取失败或过小`); process.exit(1); }
}
console.log('fonts: 三款字体就位');
