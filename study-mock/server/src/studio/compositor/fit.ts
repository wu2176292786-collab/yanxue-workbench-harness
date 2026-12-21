/**
 * 文字宽度估算与收缩拟合。
 *
 * resvg 不提供 measureText；这里按字符类别估算宽度（em 倍数）。
 * 这是估算不是排版——用途只有一个：内容超长时按比例缩字号，
 * 宁可略保守（偏小一点）也不溢出。字段本就有 max 长度约束，
 * 拟合是兜底不是常态。
 */

/** 字符宽度估算（em 倍数）。CJK 全宽；ASCII 字母数字偏窄；标点按全角/半角分。 */
export function charWidthEm(ch: string): number {
  const cp = ch.codePointAt(0)!;
  // CJK 统一表意文字、扩展区、全角标点、中文标点
  if (
    (cp >= 0x4e00 && cp <= 0x9fff) || (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0x20000 && cp <= 0x2a6df) || (cp >= 0x3000 && cp <= 0x303f) ||
    (cp >= 0xff00 && cp <= 0xffef) || cp === 0x2014 || cp === 0x2026
  ) return 1.0;
  if (cp >= 0x30 && cp <= 0x39) return 0.56;   // 数字
  if (cp >= 0x41 && cp <= 0x5a) return 0.68;   // 大写字母
  if (cp >= 0x61 && cp <= 0x7a) return 0.55;   // 小写字母
  if (cp === 0x20) return 0.3;                  // 空格
  if ('·—–…'.includes(ch)) return 0.9;
  return 0.5;                                   // 其他 ASCII 标点等
}

export function estimateWidthEm(text: string): number {
  let w = 0;
  for (const ch of text) w += charWidthEm(ch);
  return w;
}

/**
 * 收缩拟合：文本估算宽度超过 maxWidthEm 时按超出比例缩字号。
 * minScale 防止缩到不可读——触底就让它溢出（界面上另有规范长度约束兜底）。
 */
export function fitFontScale(text: string, maxWidthEm: number, letterSpacingEm = 0, minScale = 0.55): number {
  const content = estimateWidthEm(text) + letterSpacingEm * Math.max(0, text.length - 1);
  if (content <= 0 || content <= maxWidthEm) return 1;
  return Math.max(minScale, maxWidthEm / content);
}

/** 按最大宽度折行（贪心）。用于多行说明文字；词边界对中文无意义，按字符折。 */
export function wrapText(text: string, maxWidthEm: number, letterSpacingEm = 0): string[] {
  const lines: string[] = [];
  for (const rawLine of text.split('\n')) {
    let line = '';
    let width = 0;
    for (const ch of rawLine) {
      const cw = charWidthEm(ch) + (line ? letterSpacingEm : 0);
      if (line && width + cw > maxWidthEm) {
        lines.push(line);
        line = ch;
        width = charWidthEm(ch);
      } else {
        line += ch;
        width += cw;
      }
    }
    if (line) lines.push(line);
  }
  return lines.length ? lines : [''];
}
