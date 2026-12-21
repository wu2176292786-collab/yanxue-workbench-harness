/**
 * 字体注册表：合成器用的逻辑字体 → 字体文件与字族名。
 *
 * 字体文件由 scripts/fetch-fonts.mjs 拉取到 server/fonts/（不入 git）。
 * 字族名必须与字体文件内部的 name 表一致——resvg 按字族名匹配，
 * 写错不会报错，只会静默回退成缺字形（豆腐块），所以这里有测试守着。
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const fontsDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'fonts');

export interface FontDef {
  /** 逻辑名：模板里用逻辑名引用，不直接写字族名。 */
  key: 'display' | 'sans' | 'sans-bold' | 'kai';
  file: string;
  /** 字体文件内部字族名（name 表）。 */
  family: string;
  note: string;
}

export const FONT_REGISTRY: FontDef[] = [
  { key: 'display', file: 'SmileySans-Oblique.ttf', family: 'Smiley Sans', note: '得意黑——标题展示字' },
  { key: 'sans', file: 'SourceHanSansCN-Regular.otf', family: 'Source Han Sans CN', note: '思源黑体 Regular——正文标准黑体' },
  { key: 'sans-bold', file: 'SourceHanSansCN-Bold.otf', family: 'Source Han Sans CN', note: '思源黑体 Bold——强调正文' },
  { key: 'kai', file: 'LXGWWenKai-Regular.ttf', family: 'LXGW WenKai', note: '霞鹜文楷——证书/温暖正文' },
];

export function fontFilesDir(): string {
  return fontsDir;
}

/** 光栅化时传给 resvg 的字体文件绝对路径清单；缺文件时抛错——宁可 failing loud 也不出豆腐块。 */
export function requiredFontFiles(): string[] {
  return FONT_REGISTRY.map((f) => {
    const p = join(fontsDir, f.file);
    if (!existsSync(p)) {
      throw new Error(`字体文件缺失：${p}——先跑 node scripts/fetch-fonts.mjs`);
    }
    return p;
  });
}

/**
 * 解析 TTF/OTF name 表里的全部字族名候选（nameID 16 与 1，各语言）。
 * fontdb（resvg 底层）索引所有本地化字族名，任何一个命中即可用——
 * 测试用它验证 FONT_REGISTRY 的 family 至少命中一个，这是静默豆腐块唯一的防线。
 */
export function readFontFamilies(path: string): string[] {
  const buf = readFileSync(path);
  if (buf.length < 12) return [];
  const numTables = buf.readUInt16BE(4);
  let nameOffset = -1;
  for (let i = 0; i < numTables; i++) {
    const rec = 12 + i * 16;
    if (buf.toString('latin1', rec, rec + 4) === 'name') {
      nameOffset = buf.readUInt32BE(rec + 8);
      break;
    }
  }
  if (nameOffset < 0) return [];
  const count = buf.readUInt16BE(nameOffset + 2);
  const stringOffset = buf.readUInt16BE(nameOffset + 4);
  const found: string[] = [];
  for (let i = 0; i < count; i++) {
    const rec = nameOffset + 6 + i * 12;
    const platform = buf.readUInt16BE(rec);
    const nameId = buf.readUInt16BE(rec + 6);
    const length = buf.readUInt16BE(rec + 8);
    const offset = buf.readUInt16BE(rec + 10);
    if (nameId !== 16 && nameId !== 1) continue;
    const start = nameOffset + stringOffset + offset;
    const raw = buf.subarray(start, start + length);
    // Windows 平台是 UTF-16BE，Macintosh 是 latin1
    const value = platform === 3
      ? raw.swap16().toString('utf16le' as BufferEncoding, 0, raw.length & ~1)
      : raw.toString('latin1');
    if (!value || found.includes(value)) continue;
    found.push(value);
  }
  // 16（排印字族）优先排序，但全部返回
  return found.sort();
}
