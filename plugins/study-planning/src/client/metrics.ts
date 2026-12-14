import type { StageKey } from './api.ts'

export type Outcome = 'sent' | 'discarded' | 'unknown'
export function track(project: string, stage: StageKey, event: Outcome | 'stage' | 'draft' | 'confirm', ms?: number) {
  void fetch('/study/api/projects/' + encodeURIComponent(project) + '/planning/metrics', {
    method: 'POST', headers: { 'content-type': 'application/json' }, keepalive: true,
    body: JSON.stringify({ event, stage, ms }),
  }).catch(() => {})
}

type DraftStore = {
  getSnapshot(): { draft: string; phase: string }
  subscribe(callback: () => void): () => void
}
// Clearing the draft alone is not a send. Wait for the Host send cycle to settle.
export function observeSend(store: DraftStore, report: (outcome: Outcome) => void) {
  let sending = false, finished = false
  let unsubscribe = () => {}
  const finish = (outcome: Outcome) => {
    if (finished) return
    finished = true
    unsubscribe()
    clearTimeout(timeout)
    report(outcome)
  }
  const timeout = setTimeout(() => finish('unknown'), 300000)
  unsubscribe = store.subscribe(() => {
    const { phase, draft } = store.getSnapshot()
    if (phase === 'sending') sending = true
    if (phase !== 'plain') return
    if (!draft.trim()) finish(sending ? 'sent' : 'discarded')
    sending = false
  })
  return () => finish('unknown')
}
