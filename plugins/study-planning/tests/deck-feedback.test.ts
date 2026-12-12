import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chooseDeckPage, deckFeedbackNote, resolveDeckFeedback } from '../src/client/deck-feedback.ts'
import type { Artifact } from '../src/client/api.ts'

const token = '2e5a13ed-a67e-4f58-85ed-08f13d2b0bdc'
const pending = { project: 'p_school', source: 'old-draft', token, kind: 'edit' as const, at: 80_000 }
const a: Artifact = {
  artifactId: 'new-draft', type: 'proposal', title: '样稿', version: 2, inputRevision: 5,
  reviewStatus: 'draft', stale: false, staleReason: null, createdBy: 'agent', createdAt: 81_000,
  url: '/study-deck/files/proposal-edit-2e5a13ed-a67e-4f58-85ed-08f13d2b0bdc.pptx',
  note: 'deck-feedback:v1:' + token + ':old-draft:edit:17',
}

test('回到真实精修页，不假设用户正在看的页或第一页', () => {
  assert.deepEqual(resolveDeckFeedback('p_school', [a], pending, 82_000),
    { artifactId: 'new-draft', page: 17, kind: 'edit', source: 'old-draft' })
  const undone = { ...a, note: a.note!.replace(':edit:', ':undo:') }
  assert.equal(resolveDeckFeedback('p_school', [undone], { ...pending, kind: 'undo' }, 82_000)?.page, 17)
})

test('同时间的其他成果、不同项目、已过期和已审核成果不抢展播', () => {
  const rejects: Artifact[] = [{ ...a, note: null }, { ...a, note: a.note!.replace('old-draft','other') },
    { ...a, stale: true }, { ...a, createdBy: 'user' }, { ...a, reviewStatus: 'approved' },
    { ...a, url: 'https://example.org/deck.pptx' }]
  assert.equal(resolveDeckFeedback('p_school', rejects, pending, 82_000), null)
  assert.equal(resolveDeckFeedback('p_else', [a], pending, 82_000), null)
  assert.equal(resolveDeckFeedback('p_school', [a], pending, 800_000), null)
  assert.equal(deckFeedbackNote(a.note!.replace(':17', ':181')), null)
})

test('同屏多页：明显占优就用该页，难分则询问', () => {
  const v = (slideIndex: number, visibleRatio: number) => ({ slideIndex, visibleRatio })
  assert.deepEqual(chooseDeckPage([v(5,.54),v(6,.91)]),v(6,.91))
  assert.equal(chooseDeckPage([v(5,.54),v(6,.60)]),null)
  assert.equal(chooseDeckPage([v(5,.48)]),null)
})
