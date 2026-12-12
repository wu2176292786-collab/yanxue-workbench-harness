/** Geometry hints adapted from the colleague's 4cbfd12 layer inventory.
 * Bounding boxes do not prove pixel collisions. They only guide inspection. */
import type { ParsedXmlNodeEntry } from './kernel/pptxXmlSurgicalEditor.ts'
import type { SlideSize } from './deck-file.ts'

export type GeometryNode = Pick<ParsedXmlNodeEntry, 'idx' | 'tag' | 'xIn' | 'yIn' | 'wIn' | 'hIn' | 'hasCoords' | 'text' | 'borderWidthPt' | 'borderHex' | 'fillHex'>

export function stageDiagnostics(elements: readonly GeometryNode[], canvas: SlideSize | null) {
  const byIndex = new Map<number, Set<string>>()
  const add = (id: number, hint: string) => {
    if (!byIndex.has(id)) byIndex.set(id, new Set())
    byIndex.get(id)!.add(hint)
  }
  const visible = elements.filter(el => el.hasCoords && el.wIn > 0 && el.hIn > 0)
  const x2 = (e: GeometryNode) => e.xIn + e.wIn
  const y2 = (e: GeometryNode) => e.yIn + e.hIn
  const isBackdrop = (e: GeometryNode) => canvas && !e.text.trim() && e.xIn <= 0.03 && e.yIn <= 0.03
    && x2(e) >= canvas.widthIn - 0.03 && y2(e) >= canvas.heightIn - 0.03
  const candidates = visible.filter(e => e.tag === 'p:sp' && e.text.trim() && !/^\d{1,3}$/.test(e.text.trim()))
  // Avoid a quadratic run on unusual, extremely dense pages.
  if (candidates.length <= 300) {
    for (const [i,a] of candidates.entries()) for (const b of candidates.slice(i+1)) {
      if (Math.min(x2(a),x2(b)) - Math.max(a.xIn,b.xIn) > .06 &&
          Math.min(y2(a),y2(b)) - Math.max(a.yIn,b.yIn) > .03) {
        add(a.idx,`与 #${b.idx} 文本框可能重叠`)
        add(b.idx,`与 #${a.idx} 文本框可能重叠`)
      }
    }
  }
  const cards = visible.filter(e => e.tag === 'p:sp' && e.fillHex && !e.text.trim() && !isBackdrop(e) && e.wIn >= 2 && e.hIn >= .8)
    .sort((a,b)=>a.wIn*a.hIn-b.wIn*b.hIn)
  for (const e of visible) {
    if (canvas && !isBackdrop(e) && (e.xIn < -.03 || e.yIn < -.03
        || x2(e) > canvas.widthIn + .03 || y2(e) > canvas.heightIn + .03)) add(e.idx,'可能超出画布')
    if (e.tag === 'p:sp' && e.text.trim()) {
      const card = cards.find(c => c.idx < e.idx && e.yIn >= c.yIn - .02 && y2(e) <= y2(c) + .02
        && e.xIn >= c.xIn - .02 && e.xIn < x2(c) - .05)
      if (card && x2(e) > x2(card) + .02) add(e.idx,`可能越过卡片 #${card.idx} 右边界`)
    }
    if (e.tag === 'p:sp' && !e.text.trim() && Math.min(e.wIn,e.hIn) <= .03 && Math.max(e.wIn,e.hIn) >= .3) {
      if (e.borderWidthPt >= .75) add(e.idx,'细形状带粗描边')
      else if (!e.borderHex && Math.min(e.wIn,e.hIn) <= .008) add(e.idx,'已是无描边细线')
    }
  }
  return [...byIndex].sort(([a],[b])=>a-b).map(([idx,hints])=>({ idx, hints:[...hints] }))
}
