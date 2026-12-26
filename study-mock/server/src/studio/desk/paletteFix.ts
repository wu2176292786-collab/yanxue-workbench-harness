/**
 * 方向卡配色的确定性校正（ADR 0014 第一步）。模型给三个 hex，用户看到的就是校正结果：
 * 结构规整 → 墨/纸对比压深或提亮 → 强调/纸对比压深或提亮 → 色相过近换派生强调色 →
 * 极端情况回退固定中性色板。校正是纯函数，不读写外部状态，也不产出文字错误。
 *
 * 色板角色固定为 [浓墨, 强调, 纸色]，与 palette.ts 的 legacy/withCoast 一致。
 */

export type Triple = [string, string, string];

/** 校正失败时使用的场景中性质板：自己满足全部对比与色相约束，不取自任何场景插画或天津卡。 */
export const neutralTriple: Triple = ['#2f3a45', '#b3541e', '#f6f1e3'];

const INK_PAPER_MIN = 4.5;
const ACCENT_PAPER_MIN = 3.0;
const HUE_NEAR = 30;

interface Hsl { h: number; s: number; l: number }

function hexToRgb(hex: string): [number, number, number] | null {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  const n = parseInt(m[1]!, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function toHex(r: number, g: number, b: number): string {
  const part = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  return '#' + part(r) + part(g) + part(b);
}

function rgbToHsl(r: number, g: number, b: number): Hsl {
  const [x, y, z] = [r / 255, g / 255, b / 255];
  const max = Math.max(x, y, z), min = Math.min(x, y, z);
  const l = (max + min) / 2;
  if (max === min) return { h: 0, s: 0, l };
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === x ? (y - z) / d + (y < z ? 6 : 0) : max === y ? (z - x) / d + 2 : (x - y) / d + 4;
  return { h: h * 60, s, l };
}

function hslToRgb({ h, s, l }: Hsl): [number, number, number] {
  if (!s) return [l * 255, l * 255, l * 255];
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const f = (t: number) => {
    let k = ((h / 360 + t) % 1 + 1) % 1;
    if (k < 1 / 6) return p + (q - p) * 6 * k;
    if (k < 1 / 2) return q;
    if (k < 2 / 3) return p + (q - p) * (2 / 3 - k) * 6;
    return p;
  };
  return [f(1 / 3) * 255, f(0) * 255, f(-1 / 3) * 255];
}

/** sRGB 相对亮度（WCAG）。 */
export function luminance(hex: string): number {
  const rgb = hexToRgb(hex);
  if (!rgb) return 0;
  const lin = rgb.map(v => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * lin[0]! + 0.7152 * lin[1]! + 0.0722 * lin[2]!;
}

/** 两个 hex 的对比度；非法输入按 1（无对比）计。 */
export function contrastRatio(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)];
  const [hi, lo] = x >= y ? [x, y] : [y, x];
  return (hi + 0.05) / (lo + 0.05);
}

/** HSL 色相环上的最短距离（度）。 */
export function hueDistance(a: string, b: string): number {
  const ha = hexToRgb(a), hb = hexToRgb(b);
  if (!ha || !hb) return 0;
  const d = Math.abs(rgbToHsl(...ha).h - rgbToHsl(...hb).h);
  return Math.min(d, 360 - d);
}

function hslOf(hex: string): Hsl {
  return rgbToHsl(...hexToRgb(hex)!);
}

function fromHsl(hsl: Hsl): string {
  return toHex(...hslToRgb({ h: ((hsl.h % 360) + 360) % 360, s: hsl.s, l: hsl.l }));
}

/**
 * 纸亮则压深、纸暗则提亮，每次朝目标方向走固定的明度步长，到达 min 或端点为止。
 * 保证单调收敛：白纸最终压到纯黑（对比 21），黑纸最终提到纯白（对比 21）。
 */
function adjustTowards(hex: string, paper: string, min: number): string {
  // 已经达标的颜色原样返回，hex ↔ HSL 的舍入不改动用户能看到的值。
  if (contrastRatio(hex, paper) >= min) return hex;
  // 方向不看纸色亮不亮，看哪个端点对比更高：中间明度的纸上纯白反而不如纯黑。
  const paperLum = luminance(paper);
  const darken = (paperLum + 0.05) / 0.05 >= 1.05 / (paperLum + 0.05);
  let hsl = hslOf(hex);
  let best = hex;
  for (let step = 0; step <= 12; step++) {
    hsl = { ...hsl, l: darken ? hsl.l * 0.55 : hsl.l + (1 - hsl.l) * 0.45 };
    const candidate = fromHsl(hsl);
    best = candidate;
    if (contrastRatio(candidate, paper) >= min) return candidate;
  }
  return best;
}

/**
 * 校正一组模型配色。输入不是三个合法 hex 字符串时返回 null（调用方换成 neutralTriple）；
 * 其余情况总能给出通过对比约束的三色——包括极端输入回退 neutralTriple。永不拒绝、永不抛错。
 */
export function correctPalette(ink: unknown, accent: unknown, paper: unknown): Triple | null {
  if (typeof ink !== 'string' || typeof accent !== 'string' || typeof paper !== 'string') return null;
  if ([ink, accent, paper].some(c => !hexToRgb(c))) return null;
  const norm = (c: string) => toHex(...hexToRgb(c)!);
  let paperHex = norm(paper);
  let inkHex = adjustTowards(norm(ink), paperHex, INK_PAPER_MIN);
  let accentHex = adjustTowards(norm(accent), paperHex, ACCENT_PAPER_MIN);
  // 无彩色（灰、黑、白）没有 HSL 色相，谈不上与强调色相近；近灰墨配红这类好配色不能误伤。
  const chromatic = hslOf(inkHex).s >= 0.12 && hslOf(accentHex).s >= 0.12;
  if (chromatic && hueDistance(accentHex, inkHex) < HUE_NEAR) {
    // 墨与强调色相过近时分不出层级：绕色相环 150° 取派生强调色，仍按纸色校准对比。
    const base = hslOf(inkHex);
    const rotated = fromHsl({ h: base.h + 150, s: Math.max(base.s, 0.55), l: 0.5 });
    accentHex = adjustTowards(rotated, paperHex, ACCENT_PAPER_MIN);
    if (hueDistance(accentHex, inkHex) < HUE_NEAR) return [...neutralTriple];
  }
  if (contrastRatio(inkHex, paperHex) < INK_PAPER_MIN || contrastRatio(accentHex, paperHex) < ACCENT_PAPER_MIN) {
    return [...neutralTriple];
  }
  return [inkHex, accentHex, paperHex];
}
