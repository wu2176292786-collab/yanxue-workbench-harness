// Inserted into the verified 0.3.5 host's apply() scope (see package-jobs.py).
export function generationTools() {
  function progress(job) {
    return (job.kind === 'photos' ? '配图已完成 ' + job.completed + ' / ' + job.total + ' 张。' : '文案进度　') +
      job.message + (job.status === 'running' ? ' 请用 study_deck_status 查进度，不要再次提交。' : '')
  }
  async function startJob(doc, projectId, kind, body, signal, receipt) {
    const call = forDoc(doc)
    if (!body.expectedRevision) {
      const state = await call('GET', '/api/state', projectId, undefined, signal)
      body.expectedRevision = state.revision
    }
    if (!body.expectedRevision) throw new Error('请先重新打开当前稿件。')
    const requestId = receipt?.requestId || globalThis.crypto.randomUUID()
    const result = await call('POST', '/api/jobs/' + kind, projectId, {
      ...body, requestId, acknowledge: receipt?.acknowledge
    }, signal)
    if (!result.job || result.document !== doc) throw new Error('尚未确认任务，请先查进度，切勿重复生成。')
    const job = result.job
    return {
      ok:job.status==='running'||job.status==='succeeded', document:doc, job,
      text:(result.reused?'已找到原任务，未重复提交。':'')+progress(job)
    }
  }
  return { progress, startJob }
}
