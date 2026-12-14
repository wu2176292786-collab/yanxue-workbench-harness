import type { Artifact } from './api.ts'

// Same filename boundary as study-deck-studio/stage-preview.ts. External links
// and handbook exports remain ordinary attachments, not paid proposal jobs.
const prefix = '/study-deck/files/'
const handbook = /^p_[a-z0-9]{1,40}-(?:student|teacher)-v[0-9]+-r[0-9]+-/i
function deckFile(url: string | null): string | null {
  if (!url?.startsWith(prefix)) return null
  try {
    const file = decodeURIComponent(url.slice(prefix.length))
    return /^[^./\\?#\x00-\x1f][^/\\?#\x00-\x1f]*\.pptx$/i.test(file) ? file : null
  } catch { return null }
}

export function isStageDeck(url: string | null): boolean {
  return deckFile(url) !== null
}

export function currentProposalDeck(files: readonly Artifact[]): Artifact | undefined {
  let current: Artifact | undefined
  for (const item of files) {
    if (item.type !== 'proposal' || item.stale !== false) continue
    const file = deckFile(item.url)
    if (!file || handbook.test(file)) continue
    if (!current || item.version > current.version ||
        (item.version === current.version && item.createdAt > current.createdAt)) current = item
  }
  return current
}

export interface StageInfo { deckPath: string; pages: number; version: string; editable: boolean }

// Quotes must refer to the actual registered document, never a page count
// parsed from an Agent's message or a response for a superseded copy.
export function stageInfo(raw: unknown, url: string | null): StageInfo | null {
  const data = raw as Partial<StageInfo> | null
  if (!data || !data.deckPath || data.deckPath !== deckFile(url) ||
      typeof data.version !== 'string' || !/^[a-f0-9]{64}$/.test(data.version) ||
      typeof data.pages !== 'number' || !Number.isSafeInteger(data.pages) || data.pages < 1 || data.pages > 180 ||
      typeof data.editable !== 'boolean') return null
  return { deckPath: data.deckPath, pages: data.pages, version: data.version, editable: data.editable }
}
