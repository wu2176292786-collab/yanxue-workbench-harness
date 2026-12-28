/** 团队协作页的玻璃弹层：邀请、改角色、移除成员、新建团队空间。 */
import { useEffect, useState } from 'react'
import { Check, Copy, LoaderCircle, ShieldAlert, UserPlus, UsersRound } from 'lucide-react'
import { Modal, toast } from '../pages/kit.tsx'
import { isValidPhone, collabErrorMessage } from './apiClient.ts'
import { ASSIGNABLE_ROLES, ROLE_META, type Member, type Role, type Workspace } from './types.ts'
import { Avatar, RoleBadge } from './ui.tsx'

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    try {
      const area = document.createElement('textarea')
      area.value = text
      area.style.position = 'fixed'
      area.style.opacity = '0'
      document.body.appendChild(area)
      area.select()
      const ok = document.execCommand('copy')
      area.remove()
      return ok
    } catch {
      return false
    }
  }
}

/* ------------------------------------------------------------------ invite --- */

export interface InviteResult {
  token: string
  phone: string
  role: Role
}

export function InviteDialog({ open, workspace, onClose, onInvite }: {
  open: boolean
  workspace: Workspace | null
  onClose: () => void
  onInvite: (phone: string, role: Exclude<Role, 'owner'>) => Promise<InviteResult>
}) {
  const [phone, setPhone] = useState('')
  const [role, setRole] = useState<Exclude<Role, 'owner'>>('editor')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState<InviteResult | null>(null)
  const isOwner = workspace?.role === 'owner'

  useEffect(() => {
    if (!open) return
    setPhone('')
    setRole('editor')
    setBusy(false)
    setError('')
    setResult(null)
  }, [open])

  const valid = isValidPhone(phone)
  const adminBlocked = role === 'admin' && !isOwner

  const submit = async () => {
    if (!valid || adminBlocked || busy) return
    setBusy(true)
    setError('')
    try {
      const created = await onInvite(phone.trim(), role)
      setResult(created)
    } catch (err) {
      setError(collabErrorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const copyInvite = async () => {
    if (!result || !workspace) return
    const text = `研学工作台团队邀请\n空间：${workspace.name}\n角色：${ROLE_META[result.role].label}\n邀请码：${result.token}\n7 天内有效；请用手机号 ${result.phone} 登录后接受。`
    const ok = await copyText(text)
    toast(ok ? '邀请信息已复制' : '复制失败，请手动选择邀请码', { tone: ok ? 'success' : 'error' })
  }

  return <Modal open={open} onClose={onClose} width={520}
    title={result ? '邀请已创建' : '邀请成员'}
    subtitle={result ? `把邀请码发给对方，${workspace?.name ?? '团队'} 7 天内有效。` : `邀请对方加入「${workspace?.name ?? '团队'}」，对方用手机号登录后接受。`}>
    {result ? (
      <div className="cl-form">
        <div className="cl-invite-done">
          <span className="cl-invite-ic" aria-hidden><Check size={18} /></span>
          <div>
            <b>{result.phone}</b>
            <span>{ROLE_META[result.role].label} · 待接受</span>
          </div>
        </div>
        <label className="cl-field">
          <span>一次性邀请码</span>
          <div className="cl-copy-row">
            <code>{result.token}</code>
            <button type="button" className="mini-btn" onClick={() => void copyInvite()}>
              <Copy size={14} aria-hidden />复制邀请信息
            </button>
          </div>
        </label>
        <p className="cl-hint">邀请码只在创建时显示一次；服务端只保存它的哈希。对方登录后可在「待接受邀请」里接受。</p>
        <div className="cl-form-actions">
          <button type="button" className="mini-btn pj-primary" onClick={onClose}>完成</button>
        </div>
      </div>
    ) : (
      <div className="cl-form">
        <label className="cl-field">
          <span>手机号</span>
          <input
            type="tel"
            inputMode="numeric"
            autoFocus
            maxLength={11}
            placeholder="11 位手机号"
            value={phone}
            onChange={e => setPhone(e.target.value.replace(/\s+/g, ''))}
            onKeyDown={e => { if (e.key === 'Enter') void submit() }}
            aria-invalid={phone.length > 0 && !valid}
          />
          <small>{phone.length > 0 && !valid ? '请输入 11 位中国大陆手机号' : '邀请将绑定该手机号，只有本人登录后可以接受。'}</small>
        </label>
        <div className="cl-field">
          <span>角色</span>
          <div className="cl-role-pick" role="radiogroup" aria-label="邀请角色">
            {ASSIGNABLE_ROLES.map(r => {
              const disabled = r === 'admin' && !isOwner
              return <button key={r} type="button" role="radio" aria-checked={role === r}
                className={`cl-role-opt is-${ROLE_META[r].tone}${role === r ? ' on' : ''}`}
                disabled={disabled}
                title={disabled ? '只有所有者可以邀请管理员' : ROLE_META[r].summary}
                onClick={() => setRole(r)}>
                <b>{ROLE_META[r].label}</b>
                <span>{ROLE_META[r].summary}</span>
              </button>
            })}
          </div>
          {!isOwner && <small>你是管理员，只能邀请编辑者或查看者。</small>}
        </div>
        {error && <p className="cl-error" role="alert">{error}</p>}
        <div className="cl-form-actions">
          <button type="button" className="mini-btn" onClick={onClose} disabled={busy}>取消</button>
          <button type="button" className="mini-btn pj-primary" onClick={() => void submit()} disabled={!valid || adminBlocked || busy}>
            {busy ? <LoaderCircle size={15} className="cl-spin" aria-hidden /> : <UserPlus size={15} aria-hidden />}
            {busy ? '正在创建邀请…' : '创建邀请'}
          </button>
        </div>
      </div>
    )}
  </Modal>
}

/* -------------------------------------------------------------- role change --- */

export function RoleChangeDialog({ open, member, nextRole, onClose, onConfirm }: {
  open: boolean
  member: Member | null
  nextRole: Exclude<Role, 'owner'> | null
  onClose: () => void
  onConfirm: () => Promise<void>
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => { if (open) { setBusy(false); setError('') } }, [open])
  if (!member || !nextRole) return null
  const submit = async () => {
    setBusy(true)
    setError('')
    try {
      await onConfirm()
      onClose()
    } catch (err) {
      setError(collabErrorMessage(err))
      setBusy(false)
    }
  }
  return <Modal open={open} onClose={onClose} width={480} title="修改成员角色？"
    subtitle="角色变更立即生效，对方下次刷新页面后看到新的权限。">
    <div className="cl-form">
      <div className="cl-member-change">
        <Avatar name={member.name} role={member.role} me={member.isMe} size={40} />
        <div>
          <b>{member.name}{member.isMe ? '（你）' : ''}</b>
          <span className="cl-change-roles"><RoleBadge role={member.role} /><span aria-hidden>→</span><RoleBadge role={nextRole} /></span>
        </div>
      </div>
      <p className="cl-hint">{ROLE_META[nextRole].summary}</p>
      {error && <p className="cl-error" role="alert">{error}</p>}
      <div className="cl-form-actions">
        <button type="button" className="mini-btn" onClick={onClose} disabled={busy}>取消</button>
        <button type="button" className="mini-btn pj-primary" onClick={() => void submit()} disabled={busy}>
          {busy && <LoaderCircle size={15} className="cl-spin" aria-hidden />}
          {busy ? '正在保存…' : `改为${ROLE_META[nextRole].label}`}
        </button>
      </div>
    </div>
  </Modal>
}

/* ------------------------------------------------------------------ remove --- */

export function RemoveMemberDialog({ open, member, onClose, onConfirm }: {
  open: boolean
  member: Member | null
  onClose: () => void
  onConfirm: () => Promise<void>
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => { if (open) { setBusy(false); setError('') } }, [open])
  if (!member) return null
  const submit = async () => {
    setBusy(true)
    setError('')
    try {
      await onConfirm()
      onClose()
    } catch (err) {
      setError(collabErrorMessage(err))
      setBusy(false)
    }
  }
  return <Modal open={open} onClose={onClose} width={480} title="移除成员？"
    subtitle="移除后对方立即失去该空间的访问权限。">
    <div className="cl-form">
      <div className="cl-warn">
        <ShieldAlert size={17} aria-hidden />
        <span><b>{member.name}</b> 将不能再查看或使用「团队空间」里的素材与项目；已共享的素材仍保留在空间内。</span>
      </div>
      {error && <p className="cl-error" role="alert">{error}</p>}
      <div className="cl-form-actions">
        <button type="button" className="mini-btn" onClick={onClose} disabled={busy}>取消</button>
        <button type="button" className="mini-btn cl-danger-btn" onClick={() => void submit()} disabled={busy}>
          {busy && <LoaderCircle size={15} className="cl-spin" aria-hidden />}
          {busy ? '正在移除…' : '移除成员'}
        </button>
      </div>
    </div>
  </Modal>
}

/* ------------------------------------------------------------ create space --- */

const BRAND_SWATCHES = ['#A8C5EE', '#9FD3B4', '#E8B98F', '#B9A8EA', '#D8A7C2', '#8FB4E8']

export function CreateWorkspaceDialog({ open, onClose, onCreate, initial }: {
  initial?: Workspace
  open: boolean
  onClose: () => void
  onCreate: (name: string, brandColor: string | null) => Promise<Workspace>
}) {
  const [name, setName] = useState(initial?.name ?? '')
  const [color, setColor] = useState<string | null>(BRAND_SWATCHES[0]!)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => { if (open) { setName(initial?.name ?? ''); setColor(initial ? initial.brandColor : BRAND_SWATCHES[0]!); setBusy(false); setError('') } }, [open])
  const valid = name.trim().length >= 1 && name.trim().length <= 40
  const submit = async () => {
    if (!valid || busy) return
    setBusy(true)
    setError('')
    try {
      await onCreate(name.trim(), color)
      onClose()
    } catch (err) {
      setError(collabErrorMessage(err))
      setBusy(false)
    }
  }
  return <Modal open={open} onClose={onClose} width={520} title={initial?"空间设置":"新建团队空间"}
    subtitle={initial?"调整空间名称和品牌色":"创建后你是所有者，可以邀请成员并共享素材。"}>
    <div className="cl-form">
      <label className="cl-field">
        <span>空间名称</span>
        <input type="text" autoFocus maxLength={40} placeholder="例如：研学设计组" value={name}
          onChange={e => setName(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') void submit() }} />
        <small>{name.trim().length}/40</small>
      </label>
      <div className="cl-field">
        <span>品牌色（可选）</span>
        <div className="cl-swatches" role="radiogroup" aria-label="品牌色">
          {BRAND_SWATCHES.map(hex => <button key={hex} type="button" role="radio" aria-checked={color === hex}
            className={`cl-swatch${color === hex ? ' on' : ''}`} style={{ background: hex }}
            title={hex} aria-label={hex} onClick={() => setColor(hex)} />)}
        </div>
        <small>品牌色会用于空间标识；企业版的自定义主题仍在规划中。</small>
      </div>
      {error && <p className="cl-error" role="alert">{error}</p>}
      <div className="cl-form-actions">
        <button type="button" className="mini-btn" onClick={onClose} disabled={busy}>取消</button>
        <button type="button" className="mini-btn pj-primary" onClick={() => void submit()} disabled={!valid || busy}>
          {busy ? <LoaderCircle size={15} className="cl-spin" aria-hidden /> : <UsersRound size={15} aria-hidden />}
          {initial ? (busy?'保存中…':'保存修改') : busy ? '正在创建…' : '创建团队空间'}
        </button>
      </div>
    </div>
  </Modal>
}
