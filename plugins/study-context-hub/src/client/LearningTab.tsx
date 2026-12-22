/**
 * 学到的内容：研学 Agent 在对话里和后台复盘中学到的偏好、企业备忘和方法。
 * 学到即生效、可撤销：每一次变更都在下方记录里，点「撤销」恢复改前的样子（撤销本身也能再撤销）。
 * 置顶的方法不会因为久不使用被自动归档；锁定的方法 Agent 不能再改。事实和规则（价格、容量、师生比）不在这里，在其它标签由你确认。
 */
import { useState } from 'react'
import { Archive, ArchiveRestore, BookMarked, Brain, Eye, History, Lock, Pin, PinOff, Undo2, Unlock } from 'lucide-react'
import { errText } from './api.ts'
import { fmtDateTime, LEARN_ACTOR, METHOD_STATE, REVIEW_STATUS, reviewUsageText } from './format.ts'
import { learnApi, type LedgerEntry, type MethodRecord, type MethodSummary } from './learning-api.ts'
import { Confirm, Drawer, Empty, ErrorBox, Skeleton, Tag, useLoad, useToast } from './parts.tsx'

const TARGET_TITLE = { user: '用户偏好', memory: '企业备忘' } as const
const TARGET_HINT = { user: '你对成品样式、语气、流程的长期要求', memory: '机构内部叫法、命名规则、对接习惯' } as const

export function LearningTab() {
  const settings = useLoad(() => learnApi.settings(), [])
  const memory = useLoad(() => learnApi.memory(), [])
  const methods = useLoad(() => learnApi.methods(), [])
  const ledger = useLoad(() => learnApi.ledger(), [])
  const reviews = useLoad(() => learnApi.reviews(), [])
  const [toast, showToast] = useToast()
  const [viewing, setViewing] = useState<string | null>(null)
  const [undoing, setUndoing] = useState<LedgerEntry | null>(null)
  const [error, setError] = useState<unknown>(null)
  const reloadAll = () => { void settings.reload(); void memory.reload(); void methods.reload(); void ledger.reload(); void reviews.reload() }

  const act = async (fn: () => Promise<unknown>, done: string) => {
    setError(null)
    try { await fn(); showToast(done); reloadAll() } catch (e) { setError(e) }
  }
  const s = settings.data
  const methodRows = methods.data?.methods ?? []

  return <>
    <div className="cx-card">
      <div className="cx-card-head">
        <h2><Brain size={18} style={{ verticalAlign: -3 }} /> 学到的内容</h2>
        <span className="cx-sub">研学 Agent 从对话里学到的偏好和做法，学到即生效，下次对话起使用。不对的地方随时撤销。</span>
        <span className="cx-spacer" style={{ flex: 1 }} />
        {s && <label className="cx-check">
          <input type="checkbox" checked={s.enabled} onChange={e => void act(() => learnApi.setEnabled(e.target.checked), e.target.checked ? '已打开学习功能' : '已关闭学习功能，后续回合不再加载已学内容')} />
          学习功能
        </label>}
      </div>
      <div className="cx-card-body">
        <ErrorBox error={error ?? settings.error} onRetry={reloadAll} />
        {s && <div className="cx-note">
          {s.enabled ? '已打开' : '已关闭。后续回合不再记录或加载学习内容，已有对话记录仍然保留'}。
          后台复盘：{s.autoReview ? `已打开，今天已复盘 ${s.usedToday}/${s.dailyCap} 次（费用由平台承担）` : '还没打开（评测通过后打开），目前只有你在对话里让 Agent 记下的内容'}。
          价格、容量、师生比、档期等事实和规则不会记在这里，请在其它标签登记。
        </div>}
      </div>
    </div>

    <div className="cx-card">
      <div className="cx-card-head"><h2>偏好与备忘</h2><span className="cx-sub">每次对话开始时放进 Agent 的提示词，所以有字数上限</span></div>
      <div className="cx-card-body">
        {memory.loading && !memory.data ? <Skeleton rows={3} /> : <ErrorBox error={memory.error} onRetry={() => void memory.reload()} />}
        {memory.data?.memory.map(view => <div key={view.target} className="cx-section">
          <div className="cx-section-head"><b>{TARGET_TITLE[view.target]}</b><span className="cx-sub">{TARGET_HINT[view.target]} · 已用 {view.usage}</span></div>
          {view.entries.length
            ? <ul className="cx-notes">{view.entries.map((e, i) => <li key={i}>{e}</li>)}</ul>
            : <div className="cx-muted">还没有内容。对话里说「以后都……」「记住……」，Agent 会记下来。</div>}
        </div>)}
        <div className="cx-muted">要删掉某一条，在下方「变更记录」里撤销记下它的那次操作。</div>
      </div>
    </div>

    <div className="cx-card">
      <div className="cx-card-head"><h2>方法</h2><span className="cx-sub">做某一类工作的做法，Agent 遇到相关任务时加载</span></div>
      <div className="cx-card-body">
        {methods.loading && !methods.data ? <Skeleton rows={4} /> : <ErrorBox error={methods.error} onRetry={() => void methods.reload()} />}
        {methods.data && !methodRows.length && <Empty icon={<BookMarked size={22} />} title="还没有方法" text="对话里说「把刚才的做法存下来」，或上传工作手册让 Agent 学一下。" />}
        {methodRows.length > 0 && <div className="cx-table-wrap"><table className="cx-table">
          <thead><tr><th>方法</th><th>状态</th><th>使用</th><th>来源</th><th>操作</th></tr></thead>
          <tbody>{methodRows.map(m => <MethodRow key={m.name} m={m}
            onView={() => setViewing(m.name)}
            onPin={() => void act(() => learnApi.pin(m.name, !m.pinned), m.pinned ? '已取消置顶' : '已置顶：不会因为久不使用被自动归档')}
            onLock={() => void act(() => learnApi.lock(m.name, !m.locked), m.locked ? '已解除锁定' : '已锁定：Agent 不能再修改它')}
            onArchive={() => void act(() => (m.state === 'archived' ? learnApi.restore(m.name) : learnApi.archive(m.name)), m.state === 'archived' ? '已恢复' : '已归档')} />)}
          </tbody>
        </table></div>}
      </div>
    </div>

    <div className="cx-card">
      <div className="cx-card-head"><h2><History size={18} style={{ verticalAlign: -3 }} /> 变更记录</h2><span className="cx-sub">每一次学到、修改、归档都在这里，可以撤销</span></div>
      <div className="cx-card-body">
        {ledger.loading && !ledger.data ? <Skeleton rows={4} /> : <ErrorBox error={ledger.error} onRetry={() => void ledger.reload()} />}
        {ledger.data && !ledger.data.entries.length && <div className="cx-muted">还没有变更。</div>}
        {ledger.data?.entries.map(e => <div key={e.id} className="cx-listrow">
          <span className="cx-muted" style={{ minWidth: 128 }}>{fmtDateTime(e.at)}</span>
          <Tag tone={e.actor === 'user' ? 'blue' : e.actor === 'review' ? 'violet' : e.actor === 'lifecycle' ? 'gray' : 'green'}>{LEARN_ACTOR[e.actor] ?? e.actor}</Tag>
          <span style={{ flex: 1 }}>{e.summary}</span>
          <button type="button" className="cx-btn small" onClick={() => setUndoing(e)}><Undo2 size={13} />撤销</button>
        </div>)}
      </div>
    </div>

    <div className="cx-card">
      <div className="cx-card-head"><h2>后台复盘</h2><span className="cx-sub">对话进行到一定轮数后，平台在后台回顾一遍对话，决定要不要记下什么</span></div>
      <div className="cx-card-body">
        {reviews.data && !reviews.data.reviews.length && <div className="cx-muted">还没有复盘记录。</div>}
        {reviews.data?.reviews.slice(0, 20).map(r => <div key={r.id} className="cx-listrow" style={{ alignItems: 'flex-start' }}>
          <span className="cx-muted" style={{ minWidth: 128 }}>{fmtDateTime(r.createdAt)}</span>
          <Tag tone={r.status === 'done' ? 'green' : r.status === 'failed' ? 'red' : 'gray'}>{REVIEW_STATUS[r.status] ?? r.status}</Tag>
          <div style={{ flex: 1 }}>
            {r.lines?.length ? r.lines.map((l, i) => <div key={i}>记下：{l}</div>) : r.status === 'done' ? <div className="cx-muted">这次没有值得记的内容</div> : null}
            {r.error && <div className="cx-muted">{r.status === 'failed' ? '原因' : '上次失败'}：{r.error}</div>}
            {r.rejected?.length ? <details><summary className="cx-muted">没有写入的 {r.rejected.length} 条</summary>{r.rejected.map((x, i) => <div key={i} className="cx-muted">{x}</div>)}</details> : null}
            {reviewUsageText(r.usage) && <div className="cx-muted">{reviewUsageText(r.usage)}</div>}
          </div>
        </div>)}
      </div>
    </div>

    {viewing && <MethodDrawer name={viewing} onClose={() => setViewing(null)} />}
    {undoing && <Confirm title="撤销这次变更" okText="撤销" text={<>
      将撤销「{undoing.summary}」涉及的变更，保留其他偏好和备忘。如果内容已被修改，系统会提示冲突。{undoing.action === 'create' ? '这个方法会被删除。' : ''}撤销本身也会记一条，之后还能再撤销。
    </>} onClose={() => setUndoing(null)} onOk={async () => { await learnApi.rollback(undoing.id); showToast('已撤销'); reloadAll() }} />}
    {toast}
  </>
}

function MethodRow({ m, onView, onPin, onLock, onArchive }: { m: MethodSummary; onView: () => void; onPin: () => void; onLock: () => void; onArchive: () => void }) {
  const state = METHOD_STATE[m.state] ?? { text: m.state, tone: 'gray' as const }
  return <tr>
    <td><b>{m.title}</b><div className="cx-sub">{m.description}</div></td>
    <td><div className="cx-tags">
      <Tag tone={state.tone}>{state.text}</Tag>
      {m.pinned && <Tag tone="blue">置顶</Tag>}
      {m.locked && <Tag tone="violet">已锁定</Tag>}
    </div></td>
    <td>{m.usage.useCount} 次<div className="cx-sub">{m.usage.lastUsedAt ? `最近 ${fmtDateTime(m.usage.lastUsedAt)}` : '还没用过'}</div></td>
    <td>{LEARN_ACTOR[m.createdBy === 'background_review' ? 'review' : m.createdBy === 'foreground' ? 'agent' : m.createdBy] ?? m.createdBy}{m.source && <div className="cx-sub">{m.source}</div>}</td>
    <td><div className="cx-quote-ops">
      <button type="button" className="cx-btn small" onClick={onView}><Eye size={13} />查看</button>
      <button type="button" className="cx-btn small" onClick={onPin}>{m.pinned ? <><PinOff size={13} />取消置顶</> : <><Pin size={13} />置顶</>}</button>
      <button type="button" className="cx-btn small" onClick={onLock}>{m.locked ? <><Unlock size={13} />解锁</> : <><Lock size={13} />锁定</>}</button>
      <button type="button" className="cx-btn small" disabled={m.pinned && m.state !== 'archived'} onClick={onArchive}>{m.state === 'archived' ? <><ArchiveRestore size={13} />恢复</> : <><Archive size={13} />归档</>}</button>
    </div></td>
  </tr>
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
