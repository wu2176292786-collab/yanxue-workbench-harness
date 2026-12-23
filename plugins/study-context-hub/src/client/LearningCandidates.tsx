import { useState } from 'react'
import { CtxError } from './api.ts'
import { fmtDateTime } from './format.ts'
import { CandidateConflict, learnApi, type Candidate, type Decision, type LearningSettings, type RejectReason } from './learning-api.ts'
import { currentMode, retryId, SCOPE, TYPES } from './learning-policy.ts'
import { ErrorBox, Tag } from './parts.tsx'

const REJECT = { incorrect: '内容错误', duplicate: '重复', scope: '范围不符', one_time: '一次性需求' }
const ACTIONS: Record<string, string> = {
  add: '新增', create: '新增', edit: '更新', patch: '修改', remove: '移除', delete: '归档',
  write_file: '更新文件', remove_file: '移除文件', share: '提交共享', batch: '批量更新',
}
const DONE = { accept: '已采纳', edit: '已修改并采纳', reject: '已拒绝', defer: '已留待稍后处理' }

export function CandidateRow({ item, s, refresh }: {
  item: Candidate; s: LearningSettings; refresh: (message?: string) => void
}) {
  const [action, setAction] = useState<'edit' | 'reject' | null>(null)
  const [content, setContent] = useState(item.content)
  const [reason, setReason] = useState<RejectReason | ''>('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const [idFor] = useState(retryId)
  const stale = error instanceof CtxError && [403, 404, 409, 410].includes(error.status)
  const shared = item.scope === 'shared'
  const expired = item.expiresAt <= Date.now()
  const blocked = currentMode(s) === 'off' || !s.allowedTypes.includes(item.type)
  const submit = async (choice: Decision) => {
    if (busy || stale || expired || (shared && !s.canManageOrg)) return
    if (item.expiresAt <= Date.now()) { setError(new CtxError(410, 'expired', '这条建议已过期。')); return }
    setBusy(true); setError(null)
    try {
      await learnApi.decide(item, choice, idFor(choice))
      refresh(DONE[choice.decision])
    } catch (e) { setError(e); setBusy(false) }
  }
  return <article className="cx-learn-row" aria-label={item.summary}>
    <div className="cx-section" style={{ width: '100%' }}>
      <div className="cx-tags">
        <Tag tone={shared ? 'violet' : 'blue'}>{SCOPE[item.scope]}</Tag>
        <b>{ACTIONS[item.action] ?? item.action} · {TYPES[item.type]}</b>
        {item.status === 'deferred' && <Tag tone="orange">已稍后处理</Tag>}
        <span className="cx-sub">{fmtDateTime(item.createdAt)} 提出，{fmtDateTime(item.expiresAt)} 到期</span>
      </div>
      <div><div className="cx-learn-text">{item.summary}</div><div className="cx-sub">来源与依据　{item.source || '未提供'}　建议第 {item.version} 版，原内容版本 {item.baseVersion ?? '无'}</div></div>
      {error instanceof CandidateConflict ? <div className="cx-grid">
        <div className="cx-chunk cx-learn-text"><b>当前内容</b><br />{error.current ?? '未找到对应条目'}</div>
        <div className="cx-chunk cx-learn-text"><b>待采纳内容</b><br />{error.proposed}</div>
      </div> : <div className="cx-chunk cx-learn-text">{item.content}</div>}
      {shared && <div className="cx-note">采纳后将发布到企业共享，企业成员可见。</div>}
      {currentMode(s) === 'off' ? <div className="cx-sub">学习已暂停，恢复后可处理建议。</div> :
        expired ? <div className="cx-sub">建议已过期，请刷新。</div> : stale ? <div className="cx-section">
        <ErrorBox error={error} />
        {action === 'edit' && !(error instanceof CandidateConflict) && <div className="cx-learn-text">你的修改稿<br />{content}</div>}
        <div className="cx-learn-ops"><span>未覆盖已有内容。请保留所需修改，刷新后核对最新版本。</span>
          <button className="cx-btn small" onClick={() => refresh()}>刷新并核对</button></div>
      </div> : <>
        {blocked && <div className="cx-note">当前授权范围不允许采纳这类建议。</div>}
        {action === 'edit' && <label className="cx-field">修改建议内容
          <textarea className="cx-textarea" rows={5} disabled={busy} value={content} onChange={e => setContent(e.target.value)} />
        </label>}
        {action === 'reject' && <fieldset className="cx-fieldset" disabled={busy}>
          <legend>拒绝原因</legend><div className="cx-checks">{(Object.keys(REJECT) as RejectReason[]).map(key =>
            <label className="cx-check" key={key}><input type="radio" name={'reject-' + item.id} checked={reason === key} onChange={() => setReason(key)} />{REJECT[key]}</label>)}</div>
        </fieldset>}
        <div className="cx-learn-ops">
          {!action && !blocked && <>
            <button className="cx-btn primary" disabled={busy} onClick={() => submit({ decision: 'accept' })}>{shared ? '采纳并发布到企业' : '采纳'}</button>
            {item.editable && <button className="cx-btn" disabled={busy} onClick={() => setAction('edit')}>修改后采纳</button>}
          </>}
          {!action && <>
            <button className="cx-btn" disabled={busy} onClick={() => setAction('reject')}>拒绝</button>
            {item.status === 'pending' && <button className="cx-btn ghost" disabled={busy} onClick={() => submit({ decision: 'defer' })}>稍后处理</button>}
          </>}
          {action === 'edit' && <button className="cx-btn primary" disabled={busy || blocked || !content.trim() || content === item.content} onClick={() => submit({ decision: 'edit', content })}>{shared ? '确认修改并发布到企业' : '确认修改并采纳'}</button>}
          {action === 'reject' && <button className="cx-btn danger" disabled={busy || !reason} onClick={() => reason && submit({ decision: 'reject', reason })}>确认拒绝</button>}
          {action && <button className="cx-btn" disabled={busy} onClick={() => { setAction(null); setError(null) }}>取消</button>}
        </div>
        <ErrorBox error={error} />
      </>}
    </div>
  </article>
}
