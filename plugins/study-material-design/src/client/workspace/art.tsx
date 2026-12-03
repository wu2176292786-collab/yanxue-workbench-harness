/** Decorative SVG only — no data is encoded in these drawings. */
import type { ReactNode } from 'react'

export type QuickKind = 'plan' | 'design' | 'batch' | 'manual' | 'schedule' | 'more'

/** Wide, low-contrast mountain sunrise used behind the welcome copy. */
export function MountainScene({ className }: { className?: string }) {
  return <svg className={className} viewBox="0 0 620 210" preserveAspectRatio="xMidYMid slice" aria-hidden focusable="false">
    <defs>
      <linearGradient id="ws-sky" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stopColor="#EAF3FF" stopOpacity=".9" />
        <stop offset="1" stopColor="#F7FBFF" stopOpacity=".2" />
      </linearGradient>
      <radialGradient id="ws-sun" cx="50%" cy="50%" r="50%">
        <stop offset="0" stopColor="#FFD3A0" />
        <stop offset=".55" stopColor="#F6B57C" stopOpacity=".85" />
        <stop offset="1" stopColor="#F3A46A" stopOpacity="0" />
      </radialGradient>
      <linearGradient id="ws-m1" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stopColor="#B9D3F3" stopOpacity=".55" />
        <stop offset="1" stopColor="#DCEAFB" stopOpacity=".2" />
      </linearGradient>
      <linearGradient id="ws-m2" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stopColor="#8FB5E8" stopOpacity=".42" />
        <stop offset="1" stopColor="#CFE1F7" stopOpacity=".16" />
      </linearGradient>
      <linearGradient id="ws-cloud" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stopColor="#FFFFFF" stopOpacity=".95" />
        <stop offset="1" stopColor="#FFFFFF" stopOpacity=".25" />
      </linearGradient>
    </defs>
    <rect width="620" height="210" fill="url(#ws-sky)" />
    <circle cx="486" cy="52" r="62" fill="url(#ws-sun)" />
    <circle cx="486" cy="52" r="22" fill="#FFE0B8" />
    <path d="M300 210 390 92l36 48 24-30 92 100z" fill="url(#ws-m1)" />
    <path d="M360 210 460 62l30 40 22-26 108 134z" fill="url(#ws-m2)" />
    <path d="M455 70l13 22 10-8 12 18-35 6z" fill="#FFFFFF" fillOpacity=".8" />
    <path d="M120 150c30-18 60-14 84 3 10-12 28-16 42-9 16-10 36-6 46 7z" fill="url(#ws-cloud)" />
    <path d="M178 182c22-13 44-10 62 2 8-9 20-12 30-7 12-7 26-4 34 5z" fill="url(#ws-cloud)" />
    <path d="M0 196c90-26 180-20 260 2 90-24 210-24 360 2v10H0z" fill="#FFFFFF" fillOpacity=".5" />
  </svg>
}

const TILE: Record<QuickKind, { from: string; to: string; edge: string; glyph: ReactNode }> = {
  plan: {
    from: '#8FB5E8', to: '#327FE5', edge: '#1F5FBC',
    glyph: <><path d="M17 25h14l3 4h13v17a3 3 0 0 1-3 3H17a3 3 0 0 1-3-3V28a3 3 0 0 1 3-3Z" fill="#fff" fillOpacity=".92" /><path d="M26 37h9M26 42h13" stroke="#327FE5" strokeWidth="2" strokeLinecap="round" /><path d="M38 16l1.4 3.6L43 21l-3.6 1.4L38 26l-1.4-3.6L33 21l3.6-1.4z" fill="#FFE2B8" /></>,
  },
  design: {
    from: '#B8A6F5', to: '#7B5BE0', edge: '#5B3FC0',
    glyph: <><rect x="16" y="17" width="28" height="22" rx="4" fill="#fff" fillOpacity=".92" /><circle cx="24" cy="25" r="2.6" fill="#7B5BE0" /><path d="m18 37 8-8 6 5 5-4 7 7z" fill="#7B5BE0" fillOpacity=".8" /></>,
  },
  batch: {
    from: '#9CC5F4', to: '#4E93E8', edge: '#2D6CBF',
    glyph: <><path d="m30 16 15 8-15 8-15-8z" fill="#fff" fillOpacity=".95" /><path d="m15 29 15 8 15-8M15 36l15 8 15-8" stroke="#fff" strokeOpacity=".82" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" /></>,
  },
  manual: {
    from: '#9FE0C2', to: '#2E9F70', edge: '#1F7A54',
    glyph: <><path d="M18 17h17a6 6 0 0 1 6 6v20H24a6 6 0 0 1-6-6z" fill="#fff" fillOpacity=".95" /><path d="M18 37a6 6 0 0 1 6-6h17" stroke="#2E9F70" strokeWidth="2.2" fill="none" /><path d="M26 24h9" stroke="#2E9F70" strokeWidth="2.2" strokeLinecap="round" /></>,
  },
  schedule: {
    from: '#FFD49C', to: '#F0A03F', edge: '#C77A1F',
    glyph: <><rect x="15" y="19" width="30" height="26" rx="5" fill="#fff" fillOpacity=".95" /><path d="M15 27h30" stroke="#F0A03F" strokeWidth="2.4" /><path d="M23 16v6M37 16v6" stroke="#fff" strokeWidth="3" strokeLinecap="round" /><circle cx="24" cy="35" r="2.1" fill="#F0A03F" /><circle cx="31" cy="35" r="2.1" fill="#F0A03F" /><circle cx="38" cy="35" r="2.1" fill="#F0A03F" /></>,
  },
  more: {
    from: '#D7DFEC', to: '#A9B8CE', edge: '#7E8EA6',
    glyph: <><rect x="16" y="16" width="11" height="11" rx="3" fill="#fff" fillOpacity=".95" /><rect x="33" y="16" width="11" height="11" rx="3" fill="#fff" fillOpacity=".95" /><rect x="16" y="33" width="11" height="11" rx="3" fill="#fff" fillOpacity=".95" /><rect x="33" y="33" width="11" height="11" rx="3" fill="#fff" fillOpacity=".95" /></>,
  },
}

/** Miniature 3D-styled tile: gradient face, top highlight, soft contact shadow. */
export function QuickGlyph({ kind }: { kind: QuickKind }) {
  const tile = TILE[kind]
  const id = `wsq-${kind}`
  return <svg className="ws-quick-art" viewBox="0 0 60 60" aria-hidden focusable="false">
    <defs>
      <linearGradient id={`${id}-face`} x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stopColor={tile.from} /><stop offset="1" stopColor={tile.to} />
      </linearGradient>
      <linearGradient id={`${id}-hi`} x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stopColor="#FFFFFF" stopOpacity=".55" /><stop offset=".5" stopColor="#FFFFFF" stopOpacity="0" />
      </linearGradient>
    </defs>
    <ellipse cx="30" cy="51" rx="20" ry="4.6" fill={tile.edge} opacity=".18" />
    <rect x="9" y="8" width="42" height="40" rx="12" fill={`url(#${id}-face)`} />
    <rect x="9" y="8" width="42" height="40" rx="12" fill={`url(#${id}-hi)`} />
    <rect x="9.8" y="8.8" width="40.4" height="38.4" rx="11.4" fill="none" stroke="#FFFFFF" strokeOpacity=".55" />
    {tile.glyph}
  </svg>
}

const COVER_PALETTE = [
  ['#BFD8F6', '#7FA9DE'], ['#C9C2F2', '#8C7BD9'], ['#BFE6D5', '#5FA98A'],
  ['#F7D9B8', '#D9A05B'], ['#C6DFF2', '#6C9FCB'], ['#E3D3F0', '#A07CC7'],
]

function hashOf(text: string): number {
  let hash = 0
  for (let i = 0; i < text.length; i++) hash = (hash * 31 + text.charCodeAt(i)) >>> 0
  return hash
}

/** Deterministic decorative cover for a project row (not a photo, not fake data). */
export function ProjectCover({ projectId }: { projectId: string }) {
  const [light, dark] = COVER_PALETTE[hashOf(projectId) % COVER_PALETTE.length]!
  return <span className="ws-cover" aria-hidden>
    <svg viewBox="0 0 64 50" preserveAspectRatio="none">
      <defs>
        <linearGradient id={`cov-${projectId}`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor={light} /><stop offset="1" stopColor={dark} />
        </linearGradient>
      </defs>
      <rect width="64" height="50" fill={`url(#cov-${projectId})`} />
      <circle cx="47" cy="13" r="6.5" fill="#FFF2DC" opacity=".9" />
      <path d="M-2 50 18 22l10 13 7-8 18 23z" fill="#FFFFFF" fillOpacity=".38" />
      <path d="M24 50 40 28l8 10 5-6 14 18z" fill="#FFFFFF" fillOpacity=".24" />
    </svg>
  </span>
}
