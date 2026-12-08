/**
 * 企业经营档案：企业介绍、服务区域、资质、品牌、服务标准、利润目标、报价与文档规则，以及经营偏好 / 硬性规范列表。
 * 保存时带上读到的版本，别人先改过会提示刷新。利润目标是经营偏好，不能覆盖安全、合同、法规与平台规则。
 */
import { useEffect, useState } from 'react'
import { Plus, ShieldCheck, Trash2 } from 'lucide-react'
import { ctxApi, type EnterpriseProfile, type Policy } from './api.ts'
import { fmtDate } from './format.ts'
import { ErrorBox, Field, Skeleton, Tag, orNull, useLoad, useToast } from './parts.tsx'

export const MARGIN_NOTICE = '利润目标是经营偏好，不能覆盖安全、合同、法规与平台规则。'

type TextKey = 'companyName' | 'businessScope' | 'serviceRegions' | 'strengths' | 'qualifications' | 'serviceStandards' | 'quoteRules' | 'docFormatRules'
interface Form {
  text: Record<TextKey, string>
  brand: { colors: string; fonts: string; logoNote: string }
  margin: string
  policies: (Omit<Policy, 'source' | 'version' | 'verifiedAt'> & { source: string; version: string; verifiedAt: string })[]
}

const TEXT_FIELDS: { key: TextKey; label: string; long?: boolean; hint?: string }[] = [
  { key: 'companyName', label: '企业名称' },
  { key: 'serviceRegions', label: '服务区域', hint: '例如：天津及周边、京津冀' },
  { key: 'businessScope', label: '经营范围', long: true },
  { key: 'strengths', label: '优势主题与课程', long: true },
  { key: 'qualifications', label: '企业资质', long: true, hint: '证照名称、编号、有效期' },
  { key: 'serviceStandards', label: '服务标准与安全管理规范', long: true },
  { key: 'quoteRules', label: '报价规则', long: true, hint: '例如：是否含税、教师是否免费、儿童计价方式' },
  { key: 'docFormatRules', label: '方案与手册的格式要求', long: true },
]

const s = (v: string | null | undefined) => v ?? ''

function toForm(p: EnterpriseProfile): Form {
  const text = {} as Record<TextKey, string>
  for (const f of TEXT_FIELDS) text[f.key] = s(p[f.key])
  return {
    text,
    brand: { colors: s(p.brand.colors), fonts: s(p.brand.fonts), logoNote: s(p.brand.logoNote) },
    margin: p.marginTargetPercent === null ? '' : String(p.marginTargetPercent),
    policies: p.policies.map(x => ({ ...x, source: s(x.source), version: s(x.version), verifiedAt: s(x.verifiedAt) })),
  }
}

function toBody(f: Form, expectedRevision: number): Record<string, unknown> {
  const body: Record<string, unknown> = { expectedRevision }
  for (const k of Object.keys(f.text) as TextKey[]) body[k] = orNull(f.text[k])
  body.brand = { colors: orNull(f.brand.colors), fonts: orNull(f.brand.fonts), logoNote: orNull(f.brand.logoNote) }
  body.marginTargetPercent = f.margin.trim() === '' ? null : Number(f.margin)
  body.policies = f.policies.map(p => ({
    ...(p.policyId ? { policyId: p.policyId } : {}),
    title: p.title.trim(), content: p.content.trim(), kind: p.kind,
    source: orNull(p.source), version: orNull(p.version), verifiedAt: orNull(p.verifiedAt),
  }))
  return body
}

export function ProfileTab({ onChanged }: { onChanged: () => void }) {
  const loaded = useLoad(() => ctxApi.profile(), [])
  const [form, setForm] = useState<Form | null>(null)
  const [dirty, setDirty] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const [localErr, setLocalErr] = useState('')
  const [toast, showToast] = useToast()
  const profile = loaded.data?.profile ?? null

  useEffect(() => { if (profile) { setForm(toForm(profile)); setDirty(false) } }, [profile])

  if (loaded.loading && !form) return <div className="cx-card"><div className="cx-card-body"><Skeleton rows={6} /></div></div>
  if (!form || !profile) return <div className="cx-card"><div className="cx-card-body"><ErrorBox error={loaded.error ?? new Error('企业档案暂时读不到')} onRetry={() => void loaded.reload()} /></div></div>

  const edit = (fn: (f: Form) => Form) => { setForm(prev => (prev ? fn(prev) : prev)); setDirty(true) }
  const setText = (k: TextKey) => (e: { target: { value: string } }) => { const v = e.target.value; edit(f => ({ ...f, text: { ...f.text, [k]: v } })) }
  const setBrand = (k: keyof Form['brand']) => (e: { target: { value: string } }) => { const v = e.target.value; edit(f => ({ ...f, brand: { ...f.brand, [k]: v } })) }
  const setPolicy = (i: number, patch: Partial<Form['policies'][number]>) => edit(f => ({ ...f, policies: f.policies.map((p, j) => (j === i ? { ...p, ...patch } : p)) }))
  const addPolicy = (kind: Policy['kind']) => edit(f => ({ ...f, policies: [...f.policies, { policyId: '', title: '', content: '', kind, source: '', version: '', verifiedAt: '' }] }))
  const removePolicy = (i: number) => edit(f => ({ ...f, policies: f.policies.filter((_, j) => j !== i) }))

  const save = async () => {
    setLocalErr(''); setError(null)
    const m = form.margin.trim()
    if (m !== '' && (!Number.isFinite(Number(m)) || Number(m) < 0 || Number(m) > 90)) { setLocalErr('利润目标需要填 0–90 之间的数字'); return }
    const bad = form.policies.findIndex(p => !p.title.trim() || !p.content.trim())
    if (bad >= 0) { setLocalErr(`第 ${bad + 1} 条规范还没有填写标题或内容`); return }
    const badDate = form.policies.findIndex(p => p.verifiedAt.trim() && !/^\d{4}-\d{2}-\d{2}$/.test(p.verifiedAt.trim()))
    if (badDate >= 0) { setLocalErr(`第 ${badDate + 1} 条规范的核实日期请写成 2026-12-08 这样的格式`); return }
    setBusy(true)
    try {
      const res = await ctxApi.putProfile(toBody(form, profile.revision))
      loaded.setData({ profile: res.profile })
      showToast('企业档案已保存')
      onChanged()
    } catch (e) { setError(e) } finally { setBusy(false) }
  }

  const prefs = form.policies.map((p, i) => ({ p, i })).filter(x => x.p.kind === 'preference')
  const hards = form.policies.map((p, i) => ({ p, i })).filter(x => x.p.kind === 'hard_rule')
  const policyRows = (rows: typeof prefs) => rows.map(({ p, i }) => <div key={i} className="cx-fieldset">
    <div className="cx-grid">
      <Field label="标题" required><input className="cx-input" value={p.title} maxLength={80} onChange={e => setPolicy(i, { title: e.target.value })} /></Field>
      <Field label="来源" hint="例如：公司安全管理制度、教育局文件"><input className="cx-input" value={p.source} maxLength={200} onChange={e => setPolicy(i, { source: e.target.value })} /></Field>
      <Field label="内容" required full><textarea className="cx-textarea" value={p.content} onChange={e => setPolicy(i, { content: e.target.value })} /></Field>
      <Field label="版本"><input className="cx-input" value={p.version} maxLength={40} onChange={e => setPolicy(i, { version: e.target.value })} /></Field>
      <Field label="核实日期"><input className="cx-input" type="date" value={p.verifiedAt} onChange={e => setPolicy(i, { verifiedAt: e.target.value })} /></Field>
    </div>
    <div><button type="button" className="cx-btn small danger" onClick={() => removePolicy(i)}><Trash2 size={13} />删除这条</button></div>
  </div>)

  return <div className="cx-card">
    <div className="cx-card-head">
      <h2>企业经营档案</h2>
      <span className="cx-sub">{profile.revision ? `最近保存：${fmtDate(profile.updatedAt)}` : '还没有填写，填好后研学 Agent 做方案时会参考'}</span>
      <span className="cx-spacer" style={{ flex: 1 }} />
      {dirty && <Tag tone="orange">有未保存的修改</Tag>}
      <button type="button" className="cx-btn primary" disabled={busy || !dirty} onClick={save}>{busy ? '保存中…' : '保存档案'}</button>
    </div>
    <div className="cx-card-body">
      <div className="cx-form">
        <ErrorBox error={error} onRefresh={() => { setError(null); void loaded.reload() }} />
        {localErr && <div className="cx-alert" role="alert">{localErr}</div>}
        <div className="cx-grid">
          {TEXT_FIELDS.map(f => <Field key={f.key} label={f.label} hint={f.hint} full={f.long}>
            {f.long ? <textarea className="cx-textarea" value={form.text[f.key]} onChange={setText(f.key)} /> : <input className="cx-input" value={form.text[f.key]} onChange={setText(f.key)} />}
          </Field>)}
        </div>
        <fieldset className="cx-fieldset"><legend>品牌</legend>
          <div className="cx-grid three">
            <Field label="品牌色" hint="例如：#1E6FD9 主色"><input className="cx-input" value={form.brand.colors} onChange={setBrand('colors')} /></Field>
            <Field label="字体"><input className="cx-input" value={form.brand.fonts} onChange={setBrand('fonts')} /></Field>
            <Field label="Logo 使用说明"><input className="cx-input" value={form.brand.logoNote} onChange={setBrand('logoNote')} /></Field>
          </div>
        </fieldset>
        <fieldset className="cx-fieldset"><legend>经营目标</legend>
          <Field label="目标毛利率（%）" hint={MARGIN_NOTICE}>
            <input className="cx-input" style={{ maxWidth: 160 }} inputMode="decimal" value={form.margin} onChange={e => { const v = e.target.value; edit(f => ({ ...f, margin: v })) }} placeholder="例如：25" />
          </Field>
        </fieldset>
        <div className="cx-section">
          <div className="cx-section-head"><h3>经营偏好</h3><span className="cx-sub">Agent 会尽量遵循，可以在具体项目里调整</span><span style={{ flex: 1 }} /><button type="button" className="cx-btn small" onClick={() => addPolicy('preference')}><Plus size={13} />添加偏好</button></div>
          {prefs.length ? policyRows(prefs) : <div className="cx-sub">还没有添加经营偏好，例如「优先使用自有合作基地」。</div>}
        </div>
        <div className="cx-section">
          <div className="cx-section-head"><ShieldCheck size={16} /><h3>硬性规范</h3><Tag tone="red">不可被关闭</Tag><span style={{ flex: 1 }} /><button type="button" className="cx-btn small" onClick={() => addPolicy('hard_rule')}><Plus size={13} />添加规范</button></div>
          <div className="cx-sub">安全、合同、法规类要求。任何项目、利润目标或对话里的要求都不能放宽这些规范。</div>
          {hards.length ? policyRows(hards) : <div className="cx-sub">还没有添加硬性规范，例如「每 20 名学生至少配 1 名带队老师」。</div>}
        </div>
      </div>
    </div>
    {toast}
  </div>
}
