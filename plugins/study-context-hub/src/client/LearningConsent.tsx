import { useState } from 'react'
import { Brain, RefreshCw } from 'lucide-react'
import { CtxError } from './api.ts'
import { fmtDateTime } from './format.ts'
import { learnApi, type ConsentScope, type LearningMode, type LearningSettings } from './learning-api.ts'
import { consentOptions, currentMode, MODE, REASONS, retryId, typeNames, TYPES } from './learning-policy.ts'
import { ErrorBox, Modal, Tag } from './parts.tsx'

const EXPLAIN = {
  off: '保留历史数据，助手不再加载或记录学习内容。',
  manual: '只在你主动要求时保存，不发送后台复盘摘要。',
  shadow: '后台复盘只提出建议，经你采纳后才生效。',
  auto: '后台复盘可直接保存授权类型的内容，之后可在变更记录中撤销。',
}
interface Props { s: LearningSettings; refresh: (message?: string) => void }

export function LearningConsent({ s, refresh }: Props) {
  const [dialog, open] = useState<{ scope: ConsentScope; mode?: LearningMode } | null>(null)
  const [error, setError] = useState<unknown>(null)
  const [saving, setSaving] = useState(false)
  const mode = currentMode(s)
  const legacy = !s.enrolled
  const toggle = async () => {
    setSaving(true)
    try { await learnApi.setEnabled(!s.enabled); refresh('学习设置已更新') }
    catch (e) { setError(e) } finally { setSaving(false) }
  }
  const reasons = (s.reasonCodes ?? []).map(code => REASONS[code] ?? code)
  return <div className="cx-card">
    <div className="cx-card-head">
      <Brain size={18} /><h2>学到的内容</h2><Tag tone={mode === 'off' ? 'gray' : 'blue'}>{MODE[mode]}</Tag>
      <span className="cx-spacer" />
      <button className="cx-btn small" onClick={() => refresh()}><RefreshCw size={13} />刷新</button>
    </div>
    <div className="cx-card-body cx-section">
      <div>{EXPLAIN[mode]}{!legacy && mode !== 'off' && ' 对话中请助手保存的内容也要先核实。'}</div>
      {!legacy && <div className="cx-note">
        生效类型为{mode === 'off' ? '无' : typeNames(s.allowedTypes)}。后台复盘{s.canSubmitReview ? '已开启' : '未开启'}，{s.canAutoApply ? '可自动生效' : '不会自动生效'}。
        {s.canSubmitReview && <> 今天已复盘 {s.usedToday} 次{s.dailyCap > 0 ? `，每日上限 ${s.dailyCap} 次` : '，每日不限次'}。</>}
        {s.expiresAt && <> 试点授权到 {fmtDateTime(s.expiresAt)}。</>}
      </div>}
      {!!reasons.length && <div className="cx-sub">{reasons.join('，')}。</div>}
      {!legacy && <details>
        <summary className="cx-sub">查看各级授权范围</summary>
        <dl className="cx-kv">
          <dt>平台上限</dt><dd>{MODE[s.maxMode]}　{typeNames(s.platformTypes)}</dd>
          <dt>企业选择</dt><dd>{MODE[s.orgMode]}　{typeNames(s.orgTypes)}</dd>
          <dt>个人选择</dt><dd>{MODE[s.memberMode]}　{typeNames(s.memberTypes)}</dd>
        </dl>
      </details>}
      <div className="cx-learn-ops">
        {legacy ? <button className="cx-btn" disabled={saving} onClick={toggle}>{s.enabled ? '暂停全部学习' : '恢复手动学习'}</button> : <>
          <button className="cx-btn primary" onClick={() => open({ scope: 'personal' })}>个人授权</button>
          {s.canManageOrg && <button className="cx-btn" onClick={() => open({ scope: 'org' })}>企业授权</button>}
          {['shadow', 'auto'].includes(s.memberMode) && consentOptions(s, 'personal').modes.includes('manual') &&
            <button className="cx-btn" onClick={() => open({ scope: 'personal', mode: 'manual' })}>停止后台复盘</button>}
          {s.memberMode !== 'off' && <button className="cx-btn" onClick={() => open({ scope: 'personal', mode: 'off' })}>暂停全部学习</button>}
        </>}
      </div>
      <ErrorBox error={error} />
    </div>
    {dialog && <ConsentDialog {...dialog} s={s} refresh={refresh} close={() => open(null)} />}
  </div>
}

function ConsentDialog({ s, scope, mode: shortcut, close, refresh }: Props & { scope: ConsentScope; mode?: LearningMode; close: () => void }) {
  const org = scope === 'org'
  const options = consentOptions(s, scope)
  const [mode, setMode] = useState(shortcut ?? options.mode)
  const [types, setTypes] = useState(options.selected)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const [idFor] = useState(retryId)
  const stale = error instanceof CtxError && error.status === 409
  const save = async () => {
    const body = { scope, mode, allowedTypes: types, policyRevision: s.policyRevision, reviewToken: s.reviewToken }
    setBusy(true)
    try {
      await learnApi.consent({ ...body, requestId: idFor(body) })
      close(); refresh(org ? '已更新企业授权' : '已更新个人授权')
    } catch (e) { setError(e) } finally { setBusy(false) }
  }
  const label = mode === 'off' ? '暂停全部学习' : mode === 'manual' ? '停止后台复盘' : '同意并开启' + MODE[mode] + '模式'
  return <Modal title={org ? '企业授权' : '个人授权'} onClose={() => { if (!busy) close() }} foot={<>
    <button className="cx-btn" disabled={busy} onClick={close}>取消</button>
    {stale ? <button className="cx-btn" onClick={() => { close(); refresh() }}>刷新授权</button> :
      <button className="cx-btn primary" disabled={busy || !s.reviewToken || (mode !== 'off' && !types.length)} onClick={save}>
        {busy ? '正在保存…' : (org ? '全企业' : '') + (shortcut || mode !== 'manual' ? label : '确认手动模式')}
      </button>}
  </>}>
    <b>{org ? '这项设置影响全企业。成员仍须本人同意，才能复盘各自的对话。' : '这项设置只影响你在本企业的学习。'}</b>
    {!shortcut && <>
      <fieldset className="cx-fieldset" disabled={busy}>
        <legend>学习方式</legend>
        {options.modes.map(m => <label key={m} className="cx-check"><input type="radio" name="learn-mode" checked={mode === m} onChange={() => setMode(m)} />
          <span><b>{m === 'off' ? '暂停全部学习' : m === 'manual' ? '手动（停止后台复盘）' : MODE[m]}</b>　{EXPLAIN[m]}</span>
        </label>)}
      </fieldset>
      <fieldset className="cx-fieldset" disabled={busy || mode === 'off'}>
        <legend>允许学习的类型</legend>
        <div className="cx-checks">{options.types.map(t => <label key={t} className="cx-check">
          <input type="checkbox" checked={types.includes(t)} onChange={e => setTypes(e.target.checked ? [...types, t] : types.filter(v => v !== t))} />{TYPES[t]}
        </label>)}</div>
        <div className="cx-sub">{org ? '平台允许' : '平台和企业共同允许'}{typeNames(options.types)}。{mode !== 'off' && !types.length && '请至少选择一项。'}</div>
      </fieldset>
    </>}
    {shortcut && <p>{EXPLAIN[mode]}{mode === 'manual' && '保留手动学习类型，包括' + typeNames(types) + '。'}</p>}
    <div className="cx-note">
      <p>观察或自动模式会将新对话摘要发送给模型，用于提取可复用的偏好、经验和方法。已发送的摘要无法收回。手动模式停止后台复盘，暂停会同时停用已学内容。</p>
      <p>复盘任务完成后立即移除原摘要。待核实建议保留 7 天，任务历史保留 30 天。</p>
      <p>学习内容默认仅本人可见。主动提交共享后，企业管理员可以核实所选内容，采纳后企业成员可见。可随时调整授权或清除数据。</p>
      {s.expiresAt && <p>试点授权到 {fmtDateTime(s.expiresAt)}。</p>}
    </div>
    {!s.reviewToken && <p role="alert">授权版本缺失，请刷新。</p>}
    <ErrorBox error={error} />
  </Modal>
}
