import type { SlideSpec } from './deck-builder.ts'

/** 只计算版式中的内容卡片，不包含装饰条、序号块与照片。 */
export function cardCount(page: SlideSpec): number {
  switch (page.kind) {
    case 'split': return page.cards.length
    case 'stats': return page.stats.length
    case 'rules': return page.rules.length
    case 'collage': return 1
    default: return 0
  }
}

export function setCardColor(page: SlideSpec, index: unknown, hex: unknown): boolean {
  if (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index >= cardCount(page)) return false
  const colors = { ...page.cardColors }
  if (hex === null) delete colors[index]
  else if (typeof hex === 'string' && /^[0-9a-fA-F]{6}$/.test(hex)) colors[index] = hex.toUpperCase()
  else return false
  if (Object.keys(colors).length) page.cardColors = colors
  else delete page.cardColors
  return true
}

function rows(page: SlideSpec): string[] {
  switch (page.kind) {
    case 'split':
    case 'rules':
      return (page.kind === 'split' ? page.cards : page.rules).map(r => JSON.stringify([r.title, r.body]))
    case 'stats':
      return page.stats.map(r => JSON.stringify([r.value, r.label, r.caption || '']))
    default: return []
  }
}

/** 编辑行文时保持颜色，插入、移除或重排时优先匹配仍然存在的行。 */
export function reconcileCards(before: SlideSpec, next: SlideSpec) {
  if (!before.cardColors || before.kind === 'collage') return
  const old = rows(before)
  const updated = rows(next)
  const positions = new Map<string, number[]>()
  old.forEach((key, i) => {
    if (!positions.has(key)) positions.set(key, [])
    positions.get(key)!.push(i)
  })
  const matches = updated.map(key => positions.get(key)?.shift())
  const used = new Set(matches)
  const colors: Record<number, string> = {}
  matches.forEach((previous, i) => {
    // 原位置只在行数相同、原卡片没有移动到别处时用于承接改写的文字。
    const from = previous ?? (old.length === updated.length && !used.has(i) ? i : undefined)
    if (from !== undefined && before.cardColors?.[from]) colors[i] = before.cardColors[from]
  })
  if (Object.keys(colors).length) next.cardColors = colors
  else delete next.cardColors
}
