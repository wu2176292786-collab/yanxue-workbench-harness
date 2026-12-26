import type { Snapshot, QualityReview } from './api.ts'

export interface Suggestion {
  suggestionId: string
  kind: 'proposal' | 'requirement' | 'quote' | 'teacherPolicy' | 'supplierChange'
  reviewOnly?: boolean
  label: string
  before: string
  after: string
  sourceRef: string
  excerpt: string
  stale: boolean
  key?: string
  field?: string
  itemId?: string
}

// 批量操作只面向表内值，不读建议的值或编号。
export function pendingFields(snap: Pick<Snapshot, 'requirements' | 'fields' | 'suggestions'>) {
  return Object.keys(snap.requirements).filter(key =>
    !snap.suggestions?.some(s => s.kind === 'requirement' && s.field === key && !s.stale) &&
    snap.fields[key] && snap.requirements[key].value !== null && snap.requirements[key].status === 'pending')
}

export function visibleSuggestions(rows: Suggestion[], kind: 'requirement'|'quote'|'proposal') {
  return rows.filter(row => kind === 'quote' ? row.kind !== 'requirement' && row.kind !== 'proposal' : row.kind === kind)
}

export function decisionRequest(row: Suggestion, decision: 'accept' | 'dismiss', revision: number) {
  if (row.reviewOnly && decision === 'accept') throw new Error('请在原记录核对，不能直接采用')
  if (row.stale && decision === 'accept') throw new Error('原资料已变，请重新提取')
  if (!/^[a-zA-Z0-9_-]+$/.test(row.suggestionId)) throw new Error('找不到这条建议')
  return { path: 'suggestions/' + row.suggestionId + '/decision', body: { decision, expectedRevision: revision } }
}

export function moduleIssues(review: QualityReview | null, title: string) {
  return review?.issues.filter(issue => {
    const at = issue.location?.trim()
    return at === title || at?.startsWith(title + '：') || at?.startsWith(title + ' / ')
  }) ?? []
}
