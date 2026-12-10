/**
 * 产品内设置中心（第一阶段）。
 *
 * 替换原来的「跳转宿主原生设置」：那是 Agent 框架的开发者面板（Agent 预设等），
 * 不是研学产品设置。本页只放真实可用的控件——没有死按钮：
 * - 账号：当前空间展示、账号与安全（平台提供链接时）、退出登录；
 * - 积分与费用：真实余额快照 + 打开积分面板（明细/规则/兑换码，单一数据源在 CreditsPill）；
 * - 使用偏好：对话内容字号（宿主 theme 服务持久化，10-22px）；
 * - 关于：版本与「模型/插件/价格由机构统一配置」的说明。
 *
 * 外观主题暂不开放：研学外壳按浅色设计，深色质量未经验证，放了就是坏控件。
 */
import { useEffect, useState } from 'react'
import { formatCredits } from '../credits/api.ts'
import { api } from '../ui.tsx'
import { useCredits, useCreditsAutoRefresh } from '../credits/store.ts'
import { CreditsPricingCard } from '../credits/PricingCard.tsx'

/** 宿主 theme 服务的最小面：字号读写 + 快照。 */
export interface SettingsTheme {
  getTheme: () => { fontSizes?: { text?: number } }
  setFontSize: (role: 'text' | 'code' | 'terminal', px: number) => void
}

export interface SettingsPageProps {
  select?: (id: string | null) => void
  theme?: SettingsTheme
  /** 主题 revision 订阅（宿主快捷键改了字号时界面同步）。 */
  useThemeRevision?: () => number
  /** harness 版本等展示信息。 */
  release?: string
}

import { clampFontSize, SETTINGS_FONT_MIN as FONT_MIN, SETTINGS_FONT_MAX as FONT_MAX } from './settings-utils.ts'

const FONT_DEFAULT = 14

function logout(): void {
  void fetch('/__yx/logout', { method: 'POST', credentials: 'same-origin', redirect: 'manual' })
    .catch(() => {})
    .finally(() => window.location.reload())
}

/** 积分面板由 CreditsPill 持有：点击转译为胶囊点击，单一数据源（与头像菜单同一做法）。 */
function openCreditsPanel(): void {
  (document.querySelector('.stcr-wrap--top .stcr-pill') as HTMLButtonElement | null)?.click()
}

export function SettingsPage({ theme, useThemeRevision }: SettingsPageProps) {
  const [release, setRelease] = useState('')
  useEffect(() => { api<{ harness: string }>('plugins').then(r => setRelease(r.harness), () => {}) }, [])
  const credits = useCredits()
  useCreditsAutoRefresh()
  const summary = credits.bundle?.summary ?? null
  const accountUrl = credits.bundle?.links.accountUrl ?? null
  const revision = useThemeRevision?.() ?? 0
  void revision // 仅用于触发重渲染
  const fontSize = clampFontSize(theme?.getTheme().fontSizes?.text ?? FONT_DEFAULT)
  const [fontError, setFontError] = useState('')
  const applyFontSize = (next: number) => {
    if (!theme) return
    try {
      theme.setFontSize('text', clampFontSize(next))
      setFontError('')
    } catch {
      setFontError('字号设置失败，请稍后再试')
    }
  }
  const free = summary ? Math.max(0, summary.freeRemaining) : 0
  return <div className="stg-page">
    <header className="stg-head">
      <h1>设置</h1>
      <p>账号、积分与使用偏好。模型、插件与价格由机构统一配置，老师不需要设置。</p>
    </header>

    <section className="stg-card" aria-label="账号">
      <h2>账号</h2>
      <div className="stg-row">
        <span className="stg-avatar" aria-hidden><i>研</i></span>
        <div className="stg-row-main">
          <b>研学运营部</b>
          <small>默认空间</small>
        </div>
      </div>
      {accountUrl && <div className="stg-row stg-row--action">
        <div className="stg-row-main"><b>账号与安全</b><small>在平台账号中心管理手机号、密码等</small></div>
        <button type="button" className="mini-btn" onClick={() => window.open(accountUrl, '_blank', 'noopener,noreferrer')}>前往</button>
      </div>}
      <div className="stg-row stg-row--action">
        <div className="stg-row-main"><b>退出登录</b><small>退出后需要重新登录才能使用工作台</small></div>
        <button type="button" className="mini-btn stg-danger" onClick={logout}>退出登录</button>
      </div>
    </section>

    <section className="stg-card" aria-label="积分与费用">
      <h2>积分与费用</h2>
      <div className="stg-row stg-row--action">
        <div className="stg-row-main">
          <b>可用积分</b>
          {summary
            ? <small>{free > 0 ? `含今日免费额度 ${formatCredits(free)} 积分 · ` : ''}付费余额 {formatCredits(summary.balanceCredits)} 积分</small>
            : <small>{credits.status === 'unavailable' ? '积分服务未开通' : credits.status === 'error' ? '暂时无法读取，请稍后再试' : '读取中…'}</small>}
        </div>
        <span className="stg-balance">{summary ? formatCredits(summary.availableCredits) : '—'}</span>
      </div>
      <div className="stg-row stg-row--action">
        <div className="stg-row-main"><b>明细、规则与兑换码充值</b><small>查看每笔积分去向，或用兑换码充值</small></div>
        <button type="button" className="mini-btn pj-primary" onClick={openCreditsPanel}>打开积分面板</button>
      </div>
      <CreditsPricingCard />
    </section>

    <section className="stg-card" aria-label="使用偏好">
      <h2>使用偏好</h2>
      {theme ? <div className="stg-row stg-row--action">
        <div className="stg-row-main">
          <b>对话内容字号</b>
          <small>调整对话里文字的大小，立即生效并记住选择</small>
        </div>
        <span className="stg-stepper">
          <button type="button" aria-label="减小字号" disabled={fontSize <= FONT_MIN} onClick={() => applyFontSize(fontSize - 1)}>−</button>
          <em>{fontSize}px</em>
          <button type="button" aria-label="增大字号" disabled={fontSize >= FONT_MAX} onClick={() => applyFontSize(fontSize + 1)}>+</button>
        </span>
      </div> : null}
      {fontError && <p className="stg-error" role="alert">{fontError}</p>}
    </section>

    <section className="stg-card" aria-label="关于">
      <h2>关于</h2>
      <div className="stg-row">
        <div className="stg-row-main">
          <b>研学实践宝</b>
          <small>AI 研学设计与运营平台{release ? ` · Harness ${release}` : ''}</small>
        </div>
      </div>
    </section>
  </div>
}
