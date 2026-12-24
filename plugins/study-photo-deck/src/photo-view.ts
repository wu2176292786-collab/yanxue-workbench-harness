/** Normalized crop origin within the available overscan. The slide frame never moves. */
export type PhotoView = { x: number; y: number; zoom: number }
export type PhotoViews = Record<number, PhotoView>
export type PhotoFrame = {
  slot: number; source: string; aspect: number; zoom: number
  defaultX: number; defaultY: number
  inset: [number, number, number, number]
}
type Page = { photo?: string; photos?: string[]; photoViews?: PhotoViews }

export function readView(value: unknown): PhotoView | undefined {
  if (!value || typeof value !== 'object') return
  const { x, y, zoom } = value as PhotoView
  if (![x, y, zoom].every(Number.isFinite) || x < 0 || x > 1 || y < 0 || y > 1 || zoom < 1 || zoom > 3) return
  return { x: +x.toFixed(5), y: +y.toFixed(5), zoom: +zoom.toFixed(3) }
}

export function photoKey(page: Page, slot: number): string | undefined {
  return page.photos ? page.photos[slot] : slot === 0 ? page.photo : undefined
}

export function setView(page: Page, slot: number, view: PhotoView | null) {
  const views = { ...page.photoViews }
  if (view) views[slot] = view
  else delete views[slot]
  if (Object.keys(views).length) page.photoViews = views
  else delete page.photoViews
}

export function clearChangedViews(previous: Page, next: Page) {
  for (let i = 0; i < 3; i++) {
    if (previous.photoViews?.[i] && photoKey(previous, i) !== photoKey(next, i)) setView(next, i, null)
  }
}

export function cropBox(width: number, height: number, aspect: number, x: number, y: number, zoom = 1) {
  const cw = Math.max(1, Math.min(width, Math.round(Math.min(width, height * aspect) / zoom)))
  const ch = Math.max(1, Math.min(height, Math.round(Math.min(height, width / aspect) / zoom)))
  const ox = Math.max(0, Math.min(width - cw, Math.round((width - cw) * x)))
  const oy = Math.max(0, Math.min(height - ch, Math.round((height - ch) * y)))
  return { cw, ch, ox, oy }
}

/** Fractional top/right/bottom/left border widths used during interactive cropping. */
export function photoInset(kind: string, aspect: number, intensity = 1): PhotoFrame['inset'] {
  const i = Math.max(0.3, Math.min(1.5, intensity))
  if (kind === 'film') {
    const bar = 0.125 * i / (1 + 0.25 * i)
    return [bar, 0, bar, 0]
  }
  const width = (kind === 'polaroid' ? 0.045 : kind === 'stamp' ? 0.035 : kind === 'frame' ? 0.03 : 0) * i
  const side = width / (1 + 2 * width)
  const bottom = kind === 'polaroid' ? 0.14 * i / (1 + 2 * width) : side
  return [side * aspect, side, bottom * aspect, side]
}
