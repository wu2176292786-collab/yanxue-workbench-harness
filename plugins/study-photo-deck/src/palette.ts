/**
 * 配色系统：刻意避开「米色/奶油色」这类典型 AI PPT 配色。
 * 主色走深墨蓝/深青/森绿系（纪实摄影的天然搭档），点缀色用高饱和暖色提亮。
 */
export interface Palette {
  /** 深墨主色：渐变衬底、深色面板 */
  ink: string
  /** 页面浅色底 */
  paper: string
  /** 卡片底 */
  card: string
  /** 强调色（数字、小节标、装饰条） */
  accent: string
  /** 次强调（图表/标签轮换） */
  accent2: string
  /** 正文深灰 */
  text: string
  /** 次要说明灰 */
  muted: string
  /** 深色底上的文字 */
  onInk: string
}

/** 深空蓝调：科技馆/航天/博物类研学首选 */
export const deepSpace: Palette = {
  ink: '0E2A47',
  paper: 'FFFFFF',
  card: 'F1F5F9',
  accent: 'F59E0B',
  accent2: '2EC4B6',
  text: '1F2937',
  muted: '6B7280',
  onInk: 'FFFFFF',
}

/** 森野绿调：自然/农场/湿地/户外研学 */
export const forest: Palette = {
  ink: '1A3C34',
  paper: 'FFFFFF',
  card: 'F0F5F2',
  accent: 'E76F51',
  accent2: 'E9C46A',
  text: '1F2937',
  muted: '6B7280',
  onInk: 'FFFFFF',
}

/** 窑火红调：非遗/古镇/人文历史研学 */
export const kiln: Palette = {
  ink: '3B2321',
  paper: 'FFFFFF',
  card: 'F5F1EE',
  accent: 'C2452D',
  accent2: '2A9D8F',
  text: '1F2937',
  muted: '6B7280',
  onInk: 'FFFFFF',
}

export const palettes = { deepSpace, forest, kiln }

// ── 色相种子派生系统 ──────────────────────────────────────
// 用户在色板上点任意颜色，系统派生整本配色。设计规则：
// - 种子色代表主色相（ink 家族）：深色、低明度、保色相
// - accent 用互补色（色环对面）——蓝配琥珀、绿配珊瑚、红配青，天然和谐
// - accent2 用种子色相的鲜亮版（同族提亮，层次不打架）
// - 低饱和种子（灰/棕行）：accent 降低纯度，避免灰底配艳色的廉价感

export function hexToHsl(hex: string): [number, number, number] {
  const r = parseInt(hex.slice(0, 2), 16) / 255
  const g = parseInt(hex.slice(2, 4), 16) / 255
  const b = parseInt(hex.slice(4, 6), 16) / 255
  const max = Math.max(r, g, b), min = Math.min(r, g, b)
  const l = (max + min) / 2
  if (max === min) return [0, 0, l]
  const d = max - min
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
  let h = 0
  if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6
  else if (max === g) h = ((b - r) / d + 2) / 6
  else h = ((r - g) / d + 4) / 6
  return [h * 360, s, l]
}

export function hslToHex(h: number, s: number, l: number): string {
  h = ((h % 360) + 360) % 360
  const c = (1 - Math.abs(2 * l - 1)) * s
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1))
  const m = l - c / 2
  let r = 0, g = 0, b = 0
  if (h < 60) { r = c; g = x } else if (h < 120) { r = x; g = c }
  else if (h < 180) { g = c; b = x } else if (h < 240) { g = x; b = c }
  else if (h < 300) { r = x; b = c } else { r = c; b = x }
  const to = (v: number) => Math.round((v + m) * 255).toString(16).padStart(2, '0').toUpperCase()
  return to(r) + to(g) + to(b)
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v))
}

/** 从种子色派生整本配色。seedHex 不带 # 号 */
export function derivePalette(seedHex: string): Palette {
  const [h, s] = hexToHsl(seedHex)
  // 种子纯度决定整体饱和度策略：灰棕行低保真，彩色行高保真
  const vividness = clamp(s * 1.15, 0.25, 1)
  // ink：色相压暗到 15-20% 明度，饱和度收束到 0.3-0.5（够深但不死黑）
  const ink = hslToHex(h, clamp(vividness * 0.55, 0.18, 0.5), 0.17)
  // accent：冷暖对撞原则（比严格互补可靠——严格互补在绿/紫种子上会产出紫红/草绿这类怪搭配）
  // 冷色主调 → 琥珀-橙红暖点缀（随种子色相微移，避免千册一面）；暖色主调 → 青蓝冷点缀
  const isWarmSeed = h < 65 || h > 330
  const accentH = isWarmSeed ? 195 + ((h * 3) % 20) : 20 + ((h * 7) % 25)
  const accent = hslToHex(accentH, clamp(vividness * 0.95, 0.45, 0.9), isWarmSeed ? 0.48 : 0.52)
  // accent2：种子同族鲜亮版（与 ink 同色相但明快，做层次轮换）
  const accent2 = hslToHex(h, clamp(vividness * 0.8, 0.3, 0.85), 0.55)
  // card：极浅的色相薄雾（白纸上一点点家族色温度）
  const card = hslToHex(h, clamp(vividness * 0.28, 0.06, 0.3), 0.955)
  // text/muted：带色相底色的灰（比纯灰高级）
  const text = hslToHex(h, clamp(vividness * 0.3, 0.08, 0.28), 0.16)
  const muted = hslToHex(h, clamp(vividness * 0.18, 0.05, 0.2), 0.44)
  return { ink, paper: 'FFFFFF', card, accent, accent2, text, muted, onInk: 'FFFFFF' }
}
