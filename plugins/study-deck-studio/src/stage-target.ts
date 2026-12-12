/**
 * Native adaptation of YanxueAgent's 4cbfd12 active-stage preference.
 * This is a read-side hint, never permission to edit. The edit tool takes a concrete
 * page from inspection; no mutable viewport is consulted while applying a patch.
 */
import { DeckFileError } from './deck-file.ts'

const maxAgeMs = 60_000

function validPage(page: number, total: number): number {
  if (!Number.isSafeInteger(page) || page < 1 || page > total) {
    throw new DeckFileError('stage_page_out_of_range', `页码不在这份文稿的范围内（共 ${total} 页）。请重新选页。`)
  }
  return page
}

export function resolveStageTarget(params: {
  deckPath: string
  totalPages: number
  explicitPage?: number
  stage?: unknown
  nowMs?: number
  documentVersion?: string
}): { slideIndex: number; source: 'explicit' | 'stage' } {
  const { deckPath, totalPages, explicitPage, nowMs = Date.now() } = params
  if (explicitPage !== undefined) {
    return { slideIndex: validPage(explicitPage, totalPages), source: 'explicit' }
  }
  const stage = params.stage && typeof params.stage === 'object' && !Array.isArray(params.stage)
    ? params.stage as Record<string, unknown>
    : null
  if (
    stage?.follow !== true || stage.deckPath !== deckPath || stage.totalPages !== totalPages
    || (stage.version !== undefined && stage.version !== params.documentVersion)
    || typeof stage.observedAt !== 'number' || !Number.isFinite(stage.observedAt)
    || stage.observedAt > nowMs || nowMs - stage.observedAt > maxAgeMs
    || typeof stage.visibleRatio !== 'number' || !Number.isFinite(stage.visibleRatio)
    || stage.visibleRatio < 0.5 || stage.visibleRatio > 1
    || typeof stage.slideIndex !== 'number'
  ) {
    throw new DeckFileError('stage_page_required', '不能确定你要看的那一页。请明确指定页码，或在展播厅选中一页后再试。')
  }
  return { slideIndex: validPage(stage.slideIndex, totalPages), source: 'stage' }
}
