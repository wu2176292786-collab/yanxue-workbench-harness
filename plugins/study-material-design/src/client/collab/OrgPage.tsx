/**
 * 企业空间 · 诚实预览页。
 *
 * Phase 0 语义：不假装企业能力已经可用。这里只列规划中的能力、标明当前
 * 可用范围，并提供一个「内测申请」入口（生成申请内容 + mailto，不伪造提交）。
 */
import { useEffect, useState } from 'react'
import {
  ArrowRight,
  Building2,
  Check,
  Copy,
  FolderOpen,
  Gauge,
  Info,
  LoaderCircle,
  Palette,
  ScrollText,
  Send,
  Sparkles,
  UsersRound,
} from 'lucide-react'
import { Modal, PageFrame, toast } from '../pages/kit.tsx'
import { isValidPhone } from './apiClient.ts'

type FeatureStatus = 'team' | 'planned'

interface Feature {
  key: string
  icon: typeof UsersRound
  title: string
  status: FeatureStatus
  statusLabel: string
  now: string
  plan: string
}

const FEATURES: Feature[] = [
  {
    key: 'members',
    icon: UsersRound,
    title: '成员与角色',
    status: 'team',
    statusLabel: '团队版已具备',
    now: '团队空间支持所有者 / 管理员 / 编辑者 / 查看者四种角色，邀请与改角色已有完整接口。',
    plan: '企业版将支持自定义角色、域名自动加入与管理员审批。',
  },
  {
    key: 'library',
    icon: FolderOpen,
    title: '共享库',
    status: 'team',
    statusLabel: '团队版已具备',
    now: '素材可以共享到团队空间，成员按角色查看或使用。',
    plan: '企业版将支持跨团队 / 跨部门共享、权限继承与共享审计。',
  },
  {
    key: 'quota',
    icon: Gauge,
    title: '配额',
    status: 'planned',
    statusLabel: '规划中',
    now: '当前不计量、不阻断；存储与出图额度尚未统计。',
    plan: '存储、AI 出图与席位的周期配额，先软限告警，再硬限拦截。',
  },
  {
    key: 'brand',
    icon: Palette,
    title: '品牌定制',
    status: 'planned',
    statusLabel: '规划中',
    now: '团队空间可以设置一个品牌色，用于空间标识。',
    plan: '空间 Logo / 主色注入应用外壳，对外分享页品牌化，模板提示词品牌包。',
  },
  {
    key: 'audit',
    icon: ScrollText,
    title: '审计',
    status: 'planned',
    statusLabel: '规划中',
    now: '成员变更与共享操作暂无留痕。',
    plan: '成员变更、共享、删除留痕与导出，供机构合规检查。',
  },
]

const MATRIX: { ability: string; current: string; enterprise: string }[] = [
  { ability: '成员角色', current: '团队四角色（owner / admin / editor / viewer）', enterprise: '自定义角色、域名加入、管理员审批' },
  { ability: '共享库', current: '团队素材共享', enterprise: '跨团队共享、权限继承、共享审计' },
  { ability: '配额', current: '不计量、不阻断', enterprise: '存储 / 出图 / 席位配额与告警' },
  { ability: '品牌定制', current: '空间品牌色', enterprise: 'Logo / 主题注入、分享页品牌化' },
  { ability: '审计', current: '暂无留痕', enterprise: '成员与共享操作留痕、导出' },
]

export function StudyOrgPage({ select }: { select: (id: string | null) => void }) {
  return <PageFrame id="org"><OrgPage select={select} /></PageFrame>
}

export function OrgPage({ select }: { select: (id: string | null) => void }) {
  const [applyOpen, setApplyOpen] = useState(false)
  return <div className="cl-page org-page">
    <header className="cl-head">
      <div className="cl-head-copy">
        <span className="cl-eyebrow">企业空间</span>
        <h1>企业版功能预览<span className="org-status">内测中 · 未正式上线</span></h1>
        <p>面向机构客户的多租户、配额、品牌与审计能力。本页只做诚实预览，不提供假装可用的开关。</p>
      </div>
      <div className="cl-head-actions">
        <button type="button" className="mini-btn" onClick={() => select('study-team')}>
          <UsersRound size={15} aria-hidden />先看团队协作
        </button>
        <button type="button" className="mini-btn pj-primary" onClick={() => setApplyOpen(true)}>
          <Sparkles size={15} aria-hidden />申请内测
        </button>
      </div>
    </header>

    <section className="org-intro" aria-label="当前状态说明">
      <span className="org-intro-ic" aria-hidden><Info size={18} /></span>
      <div>
        <b>现在能用的是「团队空间」：</b>
        <span>成员、邀请、共享素材已经可用。企业版的多租户、配额、品牌定制与审计仍在规划中，尚未开放。</span>
      </div>
      <button type="button" className="cl-text-btn" onClick={() => select('study-team')}>
        去团队协作<ArrowRight size={13} aria-hidden />
      </button>
    </section>

    <section className="org-features" aria-label="企业能力清单">
      {FEATURES.map(f => {
        const Icon = f.icon
        return <article key={f.key} className={`org-feature is-${f.status}`}>
          <div className="org-feature-top">
            <span className="org-feature-ic" aria-hidden><Icon size={18} /></span>
            <span className={`org-pill is-${f.status}`}>{f.statusLabel}</span>
          </div>
          <h3>{f.title}</h3>
          <p><b>现在：</b>{f.now}</p>
          <p className="org-plan"><b>企业版：</b>{f.plan}</p>
        </article>
      })}
    </section>

    <section className="org-matrix-wrap" aria-label="能力对照">
      <header className="cl-section-head">
        <div>
          <h2>能力对照</h2>
          <p>个人 / 团队版是现在；企业版是规划，不是已上线功能。</p>
        </div>
      </header>
      <div className="org-matrix-scroll">
        <table className="org-matrix">
          <thead>
            <tr><th scope="col">能力</th><th scope="col">当前（个人 / 团队）</th><th scope="col">企业版规划</th></tr>
          </thead>
          <tbody>
            {MATRIX.map(row => <tr key={row.ability}>
              <th scope="row">{row.ability}</th>
              <td>{row.current}</td>
              <td className="org-plan-cell">{row.enterprise}</td>
            </tr>)}
          </tbody>
        </table>
      </div>
    </section>

    <section className="org-apply" aria-label="内测申请">
      <div>
        <span className="org-apply-ic" aria-hidden><Building2 size={20} /></span>
        <div>
          <b>企业空间内测</b>
          <p>如果你的机构需要多团队、配额或审计，可以先登记意向。当前没有线上申请后台，我们会生成一段申请内容，由你发给对接人。</p>
        </div>
      </div>
      <button type="button" className="mini-btn pj-primary" onClick={() => setApplyOpen(true)}>填写内测申请</button>
    </section>

    <p className="cl-footnote">本页没有调用任何企业能力接口；所有「规划中」能力均未上线。</p>

    <ApplyDialog open={applyOpen} onClose={() => setApplyOpen(false)} />
  </div>
}

/* ------------------------------------------------------------ apply form --- */

const SIZES = ['1–10 人', '11–50 人', '51–200 人', '200 人以上']

interface ApplyForm {
  org: string
  contact: string
  phone: string
  size: string
  note: string
}

function buildApplication(form: ApplyForm): string {
  return [
    '研学工作台 · 企业空间内测申请',
    `机构名称：${form.org.trim()}`,
    `联系人：${form.contact.trim()}`,
    `手机号：${form.phone.trim()}`,
    `团队规模：${form.size}`,
    form.note.trim() ? `需求说明：${form.note.trim()}` : '',
    '',
    '（本内容由前端生成，尚未上传到服务器。）',
  ].filter(Boolean).join('\n')
}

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

function ApplyDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [form, setForm] = useState<ApplyForm>({ org: '', contact: '', phone: '', size: SIZES[1]!, note: '' })
  const [text, setText] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    if (!open) return
    setForm({ org: '', contact: '', phone: '', size: SIZES[1]!, note: '' })
    setText(null)
    setCopied(false)
  }, [open])

  const valid = form.org.trim().length > 0 && form.contact.trim().length > 0 && isValidPhone(form.phone)
  const set = (key: keyof ApplyForm, value: string) => setForm(prev => ({ ...prev, [key]: value }))

  const generate = () => {
    if (!valid) return
    setText(buildApplication(form))
    setCopied(false)
  }

  const copy = async () => {
    if (!text) return
    const ok = await copyText(text)
    setCopied(ok)
    toast(ok ? '申请内容已复制' : '复制失败，请手动选择文本', { tone: ok ? 'success' : 'error' })
  }

  const mailto = text
    ? `mailto:?subject=${encodeURIComponent(`企业空间内测申请 · ${form.org.trim()}`)}&body=${encodeURIComponent(text)}`
    : '#'

  return <Modal open={open} onClose={onClose} width={560}
    title={text ? '申请内容已生成' : '企业空间内测申请'}
    subtitle={text ? '内容只在本地生成，没有上传到服务器。' : '登记机构信息，我们会生成一段可复制的申请内容。'}>
    {text ? (
      <div className="cl-form">
        <pre className="org-apply-text">{text}</pre>
        <p className="cl-hint">请把这段内容发到研学团队对接群，或用邮件发送给对接人。线上申请通道上线后会替换这里。</p>
        <div className="cl-form-actions">
          <button type="button" className="mini-btn" onClick={() => void copy()}>
            {copied ? <Check size={15} aria-hidden /> : <Copy size={15} aria-hidden />}
            {copied ? '已复制' : '复制内容'}
          </button>
          <a className="mini-btn pj-primary" href={mailto}>
            <Send size={15} aria-hidden />用邮件发送
          </a>
        </div>
        <button type="button" className="cl-text-btn org-apply-back" onClick={() => setText(null)}>返回修改</button>
      </div>
    ) : (
      <div className="cl-form">
        <div className="org-form-grid">
          <label className="cl-field">
            <span>机构名称</span>
            <input type="text" autoFocus maxLength={40} placeholder="例如：某某研学基地"
              value={form.org} onChange={e => set('org', e.target.value)} />
          </label>
          <label className="cl-field">
            <span>联系人</span>
            <input type="text" maxLength={20} placeholder="姓名"
              value={form.contact} onChange={e => set('contact', e.target.value)} />
          </label>
          <label className="cl-field">
            <span>手机号</span>
            <input type="tel" inputMode="numeric" maxLength={11} placeholder="11 位手机号"
              value={form.phone} onChange={e => set('phone', e.target.value.replace(/\s+/g, ''))} />
          </label>
          <label className="cl-field">
            <span>团队规模</span>
            <select value={form.size} onChange={e => set('size', e.target.value)}>
              {SIZES.map(s => <option key={s} value={s}>{s}</option>)}
            </select>
          </label>
        </div>
        <label className="cl-field">
          <span>需求说明（可选）</span>
          <textarea rows={3} maxLength={300} placeholder="最需要的能力，例如多团队、配额、审计…"
            value={form.note} onChange={e => set('note', e.target.value)} />
        </label>
        <p className="cl-hint">提交不会写入服务器：下一步只会生成一段文本，由你复制或通过邮件发送。</p>
        <div className="cl-form-actions">
          <button type="button" className="mini-btn" onClick={onClose}>取消</button>
          <button type="button" className="mini-btn pj-primary" onClick={generate} disabled={!valid}>
            {valid ? <Sparkles size={15} aria-hidden /> : <LoaderCircle size={15} aria-hidden />}
            生成申请内容
          </button>
        </div>
      </div>
    )}
  </Modal>
}
