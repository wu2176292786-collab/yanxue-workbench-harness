import { useEffect, useState } from 'react'
import { CtxError } from './api.ts'
import { fmtDateTime } from './format.ts'
import { learnApi, type LearningSettings, type PurgePreview, type PurgeReceipt, type Scope } from './learning-api.ts'
import { requestId, settingsKey } from './learning-policy.ts'
import { ErrorBox, Modal, Skeleton, Tag, useLoad } from './parts.tsx'

const NAMES = { personal: '我的学习数据', shared: '企业共享学习数据' }
const STATUS = { completed: '清除完成', pending: '清除处理中', failed: '清除失败，待重试' }
const LABELS: Record<string, string> = {
  memory: '记忆', memories: '记忆', entries: '记忆条目', preferences: '偏好', insights: '经验', methods: '方法',
  files: '参考文件', reviews: '复盘', jobs: '任务', candidates: '候选', ledger: '变更记录', notices: '通知',
  queue: '排队任务', digests: '摘要', events: '学习事件', consent: '授权', receipts: '历史回执',
}
function Counts({ counts }: { counts: Record<string, number> }) {
  return <div className="cx-tags">{Object.entries(counts).map(([key, count]) =>
    <Tag key={key}>{LABELS[key] ?? key}　{count}</Tag>)}</div>
}

/** 仅在当前标签页按主体和清除范围记住回执编号，重新打开时由服务端复核访问权。 */
function receiptKey(s: LearningSettings, scope: Scope) { return 'yx:learning-purge:' + s.scopeKey + ':' + scope }
function readId(key: string) {
  try { return sessionStorage.getItem(key) } catch { return null }
}

export function LearningPurge({ s, refresh }: { s: LearningSettings; refresh: (message?: string) => void }) {
  const [scope, setScope] = useState<Scope | null>(null)
  const [latest, setLatest] = useState<Partial<Record<Scope, PurgeReceipt>>>({})
  const scopes: Scope[] = s.canManageOrg ? ['personal', 'shared'] : ['personal']
  return <div className="cx-card">
    <div className="cx-card-head"><h2>清除与回执</h2></div>
    <div className="cx-card-body">
      <p className="cx-note">清除后无法撤销。原业务资料、既有聊天记录不受影响，存储压缩和备份轮换按企业策略执行。只想停用时，可在授权设置中暂停学习。</p>
      {scopes.map(value => {
        const id = latest[value]?.id ?? readId(receiptKey(s, value))
        return <div className="cx-learn-row" key={value}>
          <div className="cx-learn-main"><b>{NAMES[value]}</b>
            <p className="cx-sub">{value === 'personal' ? '保留已发布的企业共享内容和其他成员的数据。' : '影响全企业，保留每位成员的个人数据。'}</p></div>
          <button className="cx-btn danger" onClick={() => setScope(value)}>清除{NAMES[value]}</button>
          {id && <Receipt key={id} id={id} initial={latest[value]} onComplete={() => refresh()} />}
        </div>
      })}
    </div>
    {scope && <PurgeDialog key={settingsKey(s)} scope={scope} close={() => setScope(null)} onReceipt={receipt => {
      try { sessionStorage.setItem(receiptKey(s, scope), receipt.id) } catch { /* 禁用存储时仍显示本次回执 */ }
      setLatest(prev => ({ ...prev, [scope]: receipt }))
      setScope(null); refresh()
    }} />}
  </div>
}

function Receipt({ id, initial, onComplete }: { id: string; initial?: PurgeReceipt; onComplete: () => void }) {
  const [receipt, setReceipt] = useState(initial)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const check = async () => {
    setBusy(true); setError(null)
    try {
      const result = await learnApi.receipt(id)
      setReceipt(result)
      if (result.status === 'completed' && receipt && receipt.status !== 'completed') onComplete()
    } catch (e) { setError(e) } finally { setBusy(false) }
  }
  useEffect(() => { if (!initial) void check() }, [id])
  return <div className="cx-section" style={{ width: '100%' }}>
    <div className="cx-learn-ops" role="status">
      {receipt && <Tag tone={receipt.status === 'completed' ? 'green' : receipt.status === 'failed' ? 'red' : 'orange'}>{STATUS[receipt.status]}</Tag>}
      <span className="cx-sub">回执编号　{id}</span>
      <button className="cx-btn small" disabled={busy} onClick={check}>查询回执</button>
    </div>
    {receipt && <Counts counts={receipt.counts} />}
    {receipt?.status === 'completed' && <div className="cx-note">如需重新启用，请重新授权。</div>}
    <ErrorBox error={error} />
  </div>
}

function PurgeDialog({ scope, close, onReceipt }: { scope: Scope; close: () => void; onReceipt: (receipt: PurgeReceipt) => void }) {
  const { data, loading, error, reload } = useLoad(() => learnApi.preview(scope), [scope])
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<unknown>(null)
  const [id, setId] = useState(requestId)
  const [expired, setExpired] = useState(false)
  useEffect(() => {
    if (!data) return
    const timer = setTimeout(() => setExpired(true), Math.max(0, data.expiresAt - Date.now()))
    return () => clearTimeout(timer)
  }, [data])
  const retry = () => { setExpired(false); setFailure(null); setId(requestId()); void reload() }
  const confirm = async (preview: PurgePreview) => {
    if (Date.now() >= preview.expiresAt) { setExpired(true); return }
    setBusy(true); setFailure(null)
    try { onReceipt(await learnApi.purge(scope, preview.previewId, id)) }
    catch (e) { setFailure(e) } finally { setBusy(false) }
  }
  const stale = expired || (failure instanceof CtxError && [404, 409, 410].includes(failure.status))
  return <Modal title={'清除' + NAMES[scope]} onClose={() => { if (!busy) close() }} foot={<>
    <button className="cx-btn" disabled={busy} onClick={close}>取消</button>
    {stale || error ? <button className="cx-btn" disabled={busy || loading} onClick={retry}>重新预览</button> :
      <button className="cx-btn danger" disabled={busy || !data || loading} onClick={() => data && confirm(data)}>{busy ? '正在提交…' : '确认清除' + NAMES[scope]}</button>}
  </>}>
    <b>{scope === 'personal' ? '仅清除本人在本企业的学习数据，保留企业共享和其他成员的内容。' : '全企业将无法使用这些共享内容，保留成员个人数据。'}</b>
    {loading ? <Skeleton rows={2} /> : data && !error && <>
      <Counts counts={data.counts} />
      <p className="cx-note">{expired ? '预览已过期，请重新核对数量。' : '预览有效期至 ' + fmtDateTime(data.expiresAt)}</p>
    </>}
    <div className="cx-alert warn">清除涉及学习内容、关联材料、候选和变更记录，无法撤销或通过历史版本恢复。原业务资料和聊天记录会保留。重新启用需重新授权。</div>
    <ErrorBox error={error ?? failure} />
  </Modal>
}
