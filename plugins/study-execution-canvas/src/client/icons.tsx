/** Lucide glyphs and the raised tool tiles used across the canvas. */
import { Activity, BookOpen, Bot, Check, ClipboardCheck, Folder, Image, Images, Layers, LayoutTemplate, List, LoaderCircle, Package, PenLine, ScanSearch, ShieldCheck, Sparkles, TriangleAlert, User, WandSparkles, Wrench, X } from 'lucide-react'
import type { CSSProperties } from 'react'

const GLYPH = { book: BookOpen, list: List, clipboard: ClipboardCheck, image: Image, activity: Activity, shield: ShieldCheck, wrench: Wrench, user: User, scan: ScanSearch, package: Package, sparkle: Sparkles, bot: Bot, folder: Folder, layout: LayoutTemplate, wand: WandSparkles, images: Images, pen: PenLine, layers: Layers } as const

export function Tile({ icon, hue, large }: { icon: string; hue: [string, string]; large?: boolean }) {
  const Glyph = GLYPH[icon as keyof typeof GLYPH] ?? Sparkles
  return <span className={`xc-tile${large ? ' lg' : ''}`} style={{ '--a': hue[0], '--b': hue[1] } as CSSProperties} aria-hidden><Glyph strokeWidth={2.1} /></span>
}

export function StatusGlyph({ status }: { status: string }) {
  if (status === 'done' || status === 'succeeded') return <Check strokeWidth={3} />
  if (status === 'failed' || status === 'denied') return <X strokeWidth={3} />
  if (status === 'running' || status === 'retrying') return <LoaderCircle strokeWidth={3} className="xc-spin" />
  if (status === 'waiting' || status === 'awaiting_approval' || status === 'waiting_human') return <User strokeWidth={3} />
  if (status === 'interrupted' || status === 'cancelled') return <TriangleAlert strokeWidth={2.6} />
  return null
}

/** Miniature dimensional object: a glossy emoji over a warm pedestal with a floor shadow. */
export function Figure({ glyph, hue }: { glyph: string; hue: [string, string] }) {
  return <span className="xc-fig" aria-hidden="true">
    <span className="xc-fig-back" style={{ background: `radial-gradient(120% 120% at 30% 20%, ${hue[0]}33, ${hue[1]}14 70%)` }} />
    <span className="xc-fig-glyph">{glyph}</span>
    <span className="xc-fig-floor" />
  </span>
}
