/** 身份和策略由服务端解析。切换主体时卸载所有正文和弹层，不复用旧的异步结果。 */
import { useEffect, useState } from 'react'
import { Archive, ArchiveRestore, Eye, History, Lock, Pin, PinOff, Undo2, Unlock } from 'lucide-react'
import { CtxError, errText } from './api.ts'
import { fmtDateTime, LEARN_ACTOR, METHOD_STATE, REVIEW_STATUS, reviewUsageText } from './format.ts'
import { learnApi, methodBinding, type LearningSettings, type LedgerEntry, type MethodRecord, type MethodSummary, type RollbackReason, type Scope, type Share } from './learning-api.ts'
import { mayShare, methodAlias, requestId, SCOPE, settingsKey, visibleCandidates } from './learning-policy.ts'
import { LearningConsent } from './LearningConsent.tsx'
import { CandidateRow } from './LearningCandidates.tsx'
import { LearningPurge } from './LearningPurge.tsx'
import { LearningMetrics } from './LearningMetrics.tsx'
import { Confirm, Drawer, ErrorBox, Skeleton, Tag, useLoad, useToast } from './parts.tsx'

const PANELS = { pending: '待核实', personal: '我的内容', shared: '企业共享', metrics: '每日汇总', purge: '清除与回执' }
type Panel = keyof typeof PANELS
interface Props { s: LearningSettings; refresh: (message?: string) => void }

export function LearningTab() {
  const { data: s, error, reload } = useLoad(learnApi.settings, [])
  useEffect(() => {
    const sync = () => { if (!document.hidden) void reload() }
    window.addEventListener('focus', sync)
    document.addEventListener('visibilitychange', sync)
    const timer = setInterval(sync, 30_000)
    return () => {
      window.removeEventListener('focus', sync)
      document.removeEventListener('visibilitychange', sync)
      clearInterval(timer)
    }
  }, [reload])
  if (error) return <ErrorBox error={error} onRetry={reload} onRefresh={reload} />
  if (!s) return <Skeleton />
  if (s.reasonCodes?.includes('client_upgrade_required')) return <div className="cx-alert warn" role="alert">
    服务端未识别当前学习客户端。请刷新页面，若仍无法使用，请联系管理员检查客户端和代理版本。
    <button className="cx-btn small" onClick={reload}>刷新</button>
  </div>
  if (s.reasonCodes?.includes('membership_inactive')) return <div className="cx-alert warn">成员身份已失效，请联系企业管理员。</div>
  return <LearningSpace key={JSON.stringify([s.scopeKey, s.membershipRevision, s.canManageOrg, s.enrolled])} s={s} reload={reload} />
}

function LearningSpace({ s, reload }: { s: LearningSettings; reload: () => Promise<void> }) {
  const [panel, setPanel] = useState<Panel>(s.enrolled ? 'pending' : 'personal')
  const [revision, bump] = useState(0)
  const [toast, showToast] = useToast()
  const refresh = async (message?: string) => {
    if (message) showToast(message)
    await reload()
    bump(n => n + 1)
  }
  const panels: Panel[] = ['personal']
  if (s.enrolled) { panels.unshift('pending'); panels.push('shared') }
  if (s.canManageOrg) panels.push('metrics')
  if (s.scopeKey) panels.push('purge')
  const key = settingsKey(s) + ':' + revision
  return <div className="cx-learning">
    <LearningConsent key={'consent:' + key} s={s} refresh={refresh} />
    {panels.length > 1 && <nav className="cx-learn-ops" aria-label="学习内容">
      {panels.map(p => <button key={p} className="cx-chip" aria-pressed={panel === p} onClick={() => setPanel(p)}>{PANELS[p]}</button>)}
    </nav>}
    {panel === 'pending' && s.enrolled && <Candidates key={'pending:' + key} s={s} refresh={refresh} />}
    {(panel === 'personal' || panel === 'shared') && <Library key={panel + key + s.contentRevision} scope={panel} s={s} refresh={refresh} />}
    {panel === 'purge' && <LearningPurge s={s} refresh={refresh} />}
    {panel === 'metrics' && s.canManageOrg && <LearningMetrics key={'metrics:' + key} />}
    {toast}
  </div>
}

function Candidates({ s, refresh }: Props) {
  const [cursors, setCursors] = useState<string[]>([])
  const { data, error, reload, loading } = useLoad(() => learnApi.candidates(cursors.at(-1)), [cursors])
  const rows = visibleCandidates(data?.candidates ?? [], s)
  return <div className="cx-card">
    <div className="cx-card-head"><h2>待核实{data && !loading && `（${rows.length}${data.nextCursor ? '+' : ''}）`}</h2>
      <span className="cx-sub">采纳前不会用于对话。{s.canManageOrg && '企业共享建议需由管理员核实。'}</span>
    </div>
    <div className="cx-card-body">
      {loading ? <Skeleton /> : error ? <ErrorBox error={error} onRetry={reload} onRefresh={reload} /> :
        rows.length ? rows.map(item => <CandidateRow key={item.scope + item.id + ':' + item.version} item={item} s={s} refresh={refresh} />) :
          <div className="cx-sub">暂时没有待核实的建议。</div>}
      {(cursors.length > 0 || data?.nextCursor) && <div className="cx-learn-ops">
        <button className="cx-btn small" disabled={loading || !cursors.length} onClick={() => setCursors(cursors.slice(0, -1))}>上一页</button>
        <button className="cx-btn small" disabled={loading || !!error || !data?.nextCursor} onClick={() => data?.nextCursor && setCursors([...cursors, data.nextCursor])}>下一页</button>
      </div>}
    </div>
  </div>
}

function Library({ s, scope, refresh }: Props & { scope: Scope }) {
  const personal = scope === 'personal'
  const memory = useLoad(learnApi.memory, [])
  const methods = useLoad(learnApi.methods, [])
  const [viewing, setViewing] = useState<string | null>(null)
  const [sharing, setSharing] = useState<{ item: Share; text: string; id: string; method?: MethodRecord } | null>(null)
  const [checking, setChecking] = useState<string | null>(null)
  const [error, setError] = useState<unknown>(null)
  const act = async (fn: () => Promise<unknown>, done: string) => {
    setError(null)
    try { await fn(); refresh(done) } catch (e) { setError(e) }
  }
  const views = (personal ? memory.data?.memory : memory.data?.sharedMemory)?.filter(v => !v.scope || v.scope === scope) ?? []
  const methodRows = (methods.data?.methods ?? []).filter(m => (m.scope ?? 'personal') === scope)
  const previewMethod = async (selected: MethodSummary) => {
    const { name, version, fingerprint } = selected
    const { reviewToken } = s
    setChecking(name); setError(null)
    try {
      const { method } = await learnApi.method(name)
      if (!fingerprint || method.fingerprint !== fingerprint || method.name !== name || method.version !== version ||
          method.scope !== 'personal' || method.state === 'archived') {
        throw new CtxError(409, 'revision_conflict', '方法或所属企业有变化，请刷新后重新选择。')
      }
      if (method.files.length || /(?:references|templates)[/]/.test(method.body)) {
        throw new Error('含附属材料或文件引用的方法无法共享。')
      }
      setSharing({ item: { target: 'method', name, version, fingerprint, reviewToken },
        text: `《${method.title}》第 ${version} 版`, id: requestId(), method })
    } catch (e) { setError(e) } finally { setChecking(null) }
  }
  return <>
    <div className="cx-card">
      <div className="cx-card-head"><h2>{SCOPE[scope]}偏好与经验</h2>
        <span className="cx-sub">{personal ? '仅本人可见。可在下方变更记录中撤销。' : '由企业管理员确认，成员可按授权使用。'}</span>
      </div>
      <div className="cx-card-body cx-section">
        {memory.loading ? <Skeleton rows={3} /> : <ErrorBox error={memory.error} onRetry={memory.reload} />}
        {views.map(v => <div key={v.target}>
          <div className="cx-section-head"><b>{v.target === 'user' ? '偏好' : '经验与备忘'}</b><span className="cx-sub">已用 {v.usage}</span></div>
          {!v.entries.length && <div className="cx-sub">还没有内容。</div>}
          {v.entries.map((entry, i) => <div className="cx-learn-row" key={i}>
            <div className="cx-learn-main cx-learn-text">{entry}</div>
            {personal && mayShare(s, v.target === 'user' ? 'preference' : 'insight') &&
              <button className="cx-btn small" disabled={!!checking} onClick={() => setSharing({
                item: { target: v.target, content: entry, reviewToken: s.reviewToken }, text: entry, id: requestId(),
              })}>提出共享</button>}
          </div>)}
        </div>)}
        {memory.data && !views.length && <div className="cx-sub">暂无可见内容。</div>}
      </div>
    </div>
    <div className="cx-card">
      <div className="cx-card-head"><h2>{SCOPE[scope]}方法</h2><span className="cx-sub">{personal ? '置顶可防止自动归档，锁定后助手不能修改。' : '共享方法只读。'}</span></div>
      <div className="cx-card-body">
        <ErrorBox error={error} onRefresh={() => refresh()} />
        {methods.loading ? <Skeleton rows={3} /> : <ErrorBox error={methods.error} onRetry={methods.reload} />}
        {methods.data && !methodRows.length && <div className="cx-sub">暂无可见方法。</div>}
        {methodRows.map(m => {
          const name = methodAlias(m.name, scope)
          const state = METHOD_STATE[m.state]
          const missingVersion = methodBinding(s, m) === null
          const disabled = missingVersion || !!checking
          return <div className="cx-learn-row" key={name}>
            <div className="cx-learn-main">
              <div className="cx-tags"><b>{m.title}</b><Tag tone={state?.tone}>{state?.text ?? m.state}</Tag>
                {m.pinned && <Tag tone="blue">置顶</Tag>}{m.locked && <Tag tone="violet">已锁定</Tag>}</div>
              <p>{m.description}</p>
              <div className="cx-sub">{name}　{m.source || LEARN_ACTOR[m.createdBy] || m.createdBy}　使用 {m.usage.useCount} 次{m.usage.lastUsedAt && '，最近 ' + fmtDateTime(m.usage.lastUsedAt)}</div>
            </div>
            <div className="cx-learn-ops">
              <button className="cx-btn small" disabled={!!checking} onClick={() => setViewing(name)}><Eye size={13} />查看</button>
              {personal && <>
                {missingVersion && <span className="cx-sub">缺少版本信息，请刷新。</span>}
                <button className="cx-btn small" disabled={disabled} onClick={() => act(() => learnApi.changeMethod('pin', m, s), m.pinned ? '已取消置顶' : '已置顶')}>{m.pinned ? <><PinOff size={13} />取消置顶</> : <><Pin size={13} />置顶</>}</button>
                <button className="cx-btn small" disabled={disabled} onClick={() => act(() => learnApi.changeMethod('lock', m, s), m.locked ? '已解锁' : '已锁定')}>{m.locked ? <><Unlock size={13} />解锁</> : <><Lock size={13} />锁定</>}</button>
                {m.state === 'archived' ? <button className="cx-btn small" disabled={disabled} onClick={() => act(() => learnApi.changeMethod('restore', m, s), '已恢复')}><ArchiveRestore size={13} />恢复</button> :
                  <button className="cx-btn small" disabled={disabled || m.pinned} onClick={() => act(() => learnApi.changeMethod('archive', m, s), '已归档')}><Archive size={13} />归档</button>}
                {mayShare(s, 'method') && m.state !== 'archived' && (m.files.length ? <span className="cx-sub">含附属材料，无法共享</span> :
                  <button className="cx-btn small" disabled={disabled} onClick={() => previewMethod(m)}>{checking === name ? '正在核对…' : '提出共享'}</button>)}
              </>}
            </div>
          </div>
        })}
      </div>
    </div>
    {(personal || s.canManageOrg) && <Ledger scope={scope} refresh={refresh} />}
    {personal && <Reviews />}
    {viewing && <MethodDrawer name={viewing} onClose={() => setViewing(null)} />}
    {sharing && <Confirm title="提交企业共享建议" okText="确认提交共享" onClose={() => setSharing(null)} onRefresh={() => refresh()}
      text={<div className="cx-section cx-learn-text"><b>{sharing.text}</b>
        {sharing.method && <>
          <div>{sharing.method.description}</div>
          <div className="cx-chunk cx-learn-text" style={{ color: 'var(--cx-text)' }}>{sharing.method.body}</div>
          <p>仅提交这个版本的方法说明和正文，不含附属材料。</p>
        </>}
        <p>请确认有权共享，且内容不含个人信息。提交后企业管理员可核实这项内容，采纳后才向企业成员发布。</p></div>}
      onOk={async () => { await learnApi.share(sharing.item, sharing.id); refresh('已提交共享建议，等待企业管理员核实') }} />}
  </>
}

function Ledger({ scope, refresh }: Pick<Props, 'refresh'> & { scope: Scope }) {
  const ledger = useLoad(() => learnApi.ledger(scope), [scope])
  const [undoing, setUndoing] = useState<LedgerEntry | null>(null)
  const [reason, setReason] = useState<RollbackReason | undefined>()
  const close = () => { setUndoing(null); setReason(undefined) }
  const shared = scope === 'shared'
  const rows = ledger.data?.entries.filter(e => (e.scope ?? scope) === scope) ?? []
  return <div className="cx-card">
    <div className="cx-card-head"><History size={18} /><h2>{SCOPE[scope]}变更记录</h2></div>
    <div className="cx-card-body">
      {ledger.loading ? <Skeleton rows={3} /> : <ErrorBox error={ledger.error} onRetry={ledger.reload} />}
      {ledger.data && !rows.length && <div className="cx-sub">还没有变更。</div>}
      {rows.map(e => <div key={e.id} className="cx-learn-row">
        <span className="cx-sub">{fmtDateTime(e.at)}</span>
        <Tag tone={e.actor === 'user' ? 'blue' : 'violet'}>{shared && e.actor === 'user' ? '管理员' : LEARN_ACTOR[e.actor] ?? e.actor}</Tag>
        <span className="cx-learn-main">{e.summary}</span>
        <button className="cx-btn small" onClick={() => setUndoing(e)}><Undo2 size={13} />撤销</button>
      </div>)}
    </div>
    {undoing && <Confirm title={shared ? '撤销企业共享变更' : '撤销个人变更'} okText="确认撤销" danger={shared}
      text={<div className="cx-section">
        <p>{shared && <b>这会影响全企业的共享内容，保留成员个人数据。</b>}将撤销「{undoing.summary}」。如果内容已经修改，系统会提示冲突。{undoing.action === 'create' && '这个方法会被删除。'}</p>
        <fieldset className="cx-fieldset">
          <legend>撤销原因（可选）</legend>
          <div className="cx-checks">
            <label className="cx-check"><input type="radio" name="rollback-reason" checked={!reason} onChange={() => setReason(undefined)} />不填写</label>
            <label className="cx-check"><input type="radio" name="rollback-reason" checked={reason === 'correction'} onChange={() => setReason('correction')} />纠错</label>
            <label className="cx-check"><input type="radio" name="rollback-reason" checked={reason === 'cleanup'} onChange={() => setReason('cleanup')} />主动整理</label>
          </div>
        </fieldset>
      </div>}
      onClose={close} onRefresh={() => refresh()}
      onOk={async () => { await learnApi.rollback(undoing.id, scope, reason); refresh('已撤销' + SCOPE[scope] + '变更') }} />}
  </div>
}

function Reviews() {
  const reviews = useLoad(learnApi.reviews, [])
  const rows = reviews.data?.reviews.filter(r => (r.scope ?? 'personal') === 'personal') ?? []
  return <div className="cx-card">
    <div className="cx-card-head"><h2>个人后台复盘</h2><span className="cx-sub">最近 20 条，实际生效内容以变更记录为准。</span></div>
    <div className="cx-card-body">
      {reviews.loading ? <Skeleton rows={2} /> : <ErrorBox error={reviews.error} onRetry={reviews.reload} />}
      {reviews.data && !rows.length && <div className="cx-sub">还没有复盘记录。</div>}
      {rows.slice(0, 20).map(r => <div key={r.id} className="cx-learn-row">
        <span className="cx-sub">{fmtDateTime(r.createdAt)}</span>
        <Tag tone={r.status === 'done' ? 'green' : r.status === 'failed' ? 'red' : 'gray'}>{REVIEW_STATUS[r.status] ?? r.status}</Tag>
        <div className="cx-learn-main">
          {r.lines?.map((line, i) => <div key={i}>{line}</div>)}
          {r.error && <div className="cx-sub">{r.error}</div>}
          {r.note && <p className="cx-sub">复盘说明　{r.note}</p>}
          {!!r.rejected?.length && <details><summary className="cx-sub">未执行的操作</summary>{r.rejected.map((x, i) => <div key={i} className="cx-sub">{x}</div>)}</details>}
          {r.usage && <div className="cx-sub">{reviewUsageText(r.usage)}</div>}
        </div>
      </div>)}
    </div>
  </div>
}

function MethodDrawer({ name, onClose }: { name: string; onClose: () => void }) {
  const loaded = useLoad<{ method: MethodRecord }>(() => learnApi.method(name), [name])
  const m = loaded.data?.method
  return <Drawer title={m?.title ?? name} sub={m ? `${m.name} · 第 ${m.version} 版 · 更新于 ${fmtDateTime(m.updatedAt)}` : undefined} onClose={onClose}>
    {loaded.loading && !m ? <Skeleton rows={6} /> : null}
    {loaded.error ? <div className="cx-alert" role="alert">{errText(loaded.error)}</div> : null}
    {m && <>
      <div className="cx-note">{m.description}</div>
      {m.source && <div className="cx-muted">来源：{m.source}</div>}
      <pre style={{ whiteSpace: 'pre-wrap', fontFamily: 'inherit', fontSize: 13.5, lineHeight: 1.7 }}>{m.body}</pre>
      {m.files.map(f => <details key={f.path} className="cx-section">
        <summary><b>{f.original ? '资料原文 · ' : '参考笔记 · '}{f.path}</b>{f.source && <span className="cx-sub">（来源：{f.source}）</span>}</summary>
        <pre style={{ whiteSpace: 'pre-wrap', fontFamily: 'inherit', fontSize: 13 }}>{f.content}</pre>
      </details>)}
    </>}
  </Drawer>
}
