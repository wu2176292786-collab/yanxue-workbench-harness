import type { Artifact } from './api.ts'

export type DeckFeedbackKind = 'edit' | 'undo'
export type DeckFeedbackRequest = { project: string; source: string; token: string; kind: DeckFeedbackKind; at: number }
export type DeckFeedbackResult = { artifactId: string; page: number; kind: DeckFeedbackKind; source: string }

const receipt = /^deck-feedback:v1:([0-9a-f-]{36}):([A-Za-z0-9_-]{1,100}):(edit|undo):([1-9]\d{0,2})$/
const managedDraft = /^\/study-deck\/files\/proposal-edit-[0-9a-f-]{36}\.pptx$/i

export function deckFeedbackNote(note: string | null) {
  const m = note?.match(receipt)
  return m && Number(m[4]) <= 180 ? { token: m[1], source: m[2], kind: m[3] as DeckFeedbackKind, page: Number(m[4]) } : null
}

export function resolveDeckFeedback(project: string, files: Artifact[], pending: DeckFeedbackRequest | null, now = Date.now()): DeckFeedbackResult | null {
  if (!pending || project !== pending.project || now - pending.at > 10 * 60_000) return null
  for (const artifact of files) {
    if (artifact.artifactId === pending.source || artifact.type !== 'proposal' || artifact.stale ||
        artifact.reviewStatus !== 'draft' || artifact.createdBy !== 'agent' ||
        artifact.createdAt < pending.at - 5000 || !managedDraft.test(artifact.url ?? '')) continue
    const note = deckFeedbackNote(artifact.note)
    if (note && note.token === pending.token && note.source === pending.source && note.kind === pending.kind)
      return { artifactId: artifact.artifactId, page: note.page, kind: note.kind, source: note.source }
  }
  return null
}

export function chooseDeckPage(items: { slideIndex: number; visibleRatio: number }[]) {
  const ranked = items.filter(x => x.visibleRatio >= .5).sort((a, b) => b.visibleRatio - a.visibleRatio)
  // If two pages are similarly visible, ask rather than guessing.
  return ranked[0] && (!ranked[1] || ranked[0].visibleRatio - ranked[1].visibleRatio >= .16) ? ranked[0] : null
}
