import {inkEnabled} from '../ink.ts'
/**
 * 顶层积分入口：右上角胶囊 + 「我的积分」面板。
 *
 * 视觉对齐 docs/design-refs/credits-ui-mockup.png：紫色积分色系、胶囊形状、
 * 余额大字 + 充值、今日/本月、明细/规则两个二级页。
 * 数据只来自 store 的只读快照；拿不到就明确显示不可用，不编造余额。
 */
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  redeemCreditCode,
  formatCreditDelta,
  formatCredits,
  formatLedgerTime,
  ledgerEntryDelta,
  ledgerEntryTitle,
  ledgerKindLabel,
  type CreditLedgerEntry,
} from './api.ts'
import {
  loadCreditPricing,
  refreshCredits,
  useCreditPricing,
  useCreditTransactions,
  useCredits,
  useCreditsAutoRefresh,
} from './store.ts'

type View = 'overview' | 'detail' | 'rules' | 'redeem'

const p = {
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.7,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
}

function Diamond({ size = 16 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden className="stcr-gem">
    <defs>
      <linearGradient id="stcr-gem-grad" x1="4" y1="2" x2="20" y2="22" gradientUnits="userSpaceOnUse">
        <stop stopColor="#b9a6ff" />
        <stop offset="0.52" stopColor="#8c6dff" />
        <stop offset="1" stopColor="#6a48e6" />
      </linearGradient>
    </defs>
    <path d="M12 2.6 21 9l-9 12.4L3 9z" fill="url(#stcr-gem-grad)" />
    <path d="M3 9h18M8.2 9 12 2.6 15.8 9 12 21.4z" fill="none" stroke="rgba(255,255,255,.62)" strokeWidth="0.9" strokeLinejoin="round" />
  </svg>
}

const IconInfo = <svg width="15" height="15" viewBox="0 0 24 24" {...p} aria-hidden><circle cx="12" cy="12" r="8.5" /><path d="M12 11v5.2M12 7.9v.2" /></svg>
const IconChevron = <svg width="13" height="13" viewBox="0 0 24 24" {...p} aria-hidden><path d="m9 6 6 6-6 6" /></svg>
const IconBack = <svg width="15" height="15" viewBox="0 0 24 24" {...p} aria-hidden><path d="M15 5 8 12l7 7" /></svg>
const IconCalendar = <svg width="17" height="17" viewBox="0 0 24 24" {...p} aria-hidden><rect x="4" y="5.5" width="16" height="14" rx="2.4" /><path d="M8 3.5v4M16 3.5v4M4 10h16" /></svg>
const IconLedger = <svg width="17" height="17" viewBox="0 0 24 24" {...p} aria-hidden><path d="M6 3.8h9.5a2.5 2.5 0 0 1 2.5 2.5v13.9H8.5A2.5 2.5 0 0 1 6 17.7z" /><path d="M6 17.7a2.5 2.5 0 0 1 2.5-2.5H18M9.5 8h5M9.5 11.2h5" /></svg>
const IconRules = <svg width="17" height="17" viewBox="0 0 24 24" {...p} aria-hidden><circle cx="12" cy="12" r="8.5" /><path d="M12 11v5.2M12 7.9v.2" /></svg>
const IconRefresh = <svg width="14" height="14" viewBox="0 0 24 24" {...p} aria-hidden><path d="M20 12a8 8 0 1 1-2.3-5.7M20 4.5V10h-5.5" /></svg>

function usableBalanceText(summary: { availableCredits: number; freeRemaining: number; balanceCredits: number }): string {
  const free = Math.max(0, summary.freeRemaining)
  if (free <= 0) return `付费余额 ${formatCredits(summary.balanceCredits)} 积分`
  return `含今日免费额度 ${formatCredits(free)} 积分 · 付费余额 ${formatCredits(summary.balanceCredits)}`
}

export interface CreditsPillProps {
  /** top：顶栏胶囊；dock：输入框下方状态栏（只显示今日已用）。 */
  variant?: 'top' | 'dock' | 'settings'
}

export function CreditsPill({ variant = 'top' }: CreditsPillProps) {
  const credits = useCredits()
  useCreditsAutoRefresh()
  const [open, setOpen] = useState(false)
  const [view, setView] = useState<View>('overview')
  const [anchor, setAnchor] = useState<{ top?: number; bottom?: number; right: number } | null>(null)
  const wrapRef = useRef<HTMLDivElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)

  const summary = credits.bundle?.summary ?? null
  const accountUrl = credits.bundle?.links.accountUrl ?? null
  const unavailable = credits.status === 'unavailable'

  const place = () => {
    const rect = wrapRef.current?.getBoundingClientRect()
    if (!rect) return
    // The mobile toolbar puts credits on the left. Keep the entire popover on screen.
    const width = Math.min(340, window.innerWidth - 24)
    const right = Math.max(12, Math.min(window.innerWidth - width - 12, window.innerWidth - rect.right))
    if (variant === 'settings') {
      setAnchor({ top: 12, right: Math.max(12, (window.innerWidth - 340) / 2) })
    } else if (variant === 'dock') setAnchor({ bottom: window.innerHeight - rect.top + 10, right })
    else setAnchor({ top: Math.max(12, Math.min(rect.bottom + 10, window.innerHeight - 250)), right })
  }

  const openPanel = (next: View) => {
    place()
    setView(next)
    setOpen(true)
    void refreshCredits()
  }

  const toggle = () => {
    if (open) { setOpen(false); return }
    openPanel('overview')
  }

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node
      if (!wrapRef.current?.contains(target) && !panelRef.current?.contains(target)) setOpen(false)
    }
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false) }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKey)
    window.addEventListener('resize', place)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKey)
      window.removeEventListener('resize', place)
    }
  }, [open])

  useEffect(() => {
    if (!open) return
    if (view === 'rules') loadCreditPricing()
  }, [open, view])

  const topUp = () => {
    openPanel('redeem')
  }

  const pillLabel = variant === 'dock'
    ? (summary ? `今日已用 ${formatCredits(summary.todayConsumedCredits)} 积分` : '今日已用 — 积分')
    : (summary ? (inkEnabled && Number.isFinite(summary.availableCredits) ? summary.availableCredits.toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2}) : formatCredits(summary.availableCredits)) : '—')

  return <div ref={wrapRef} className={`stcr-wrap stcr-wrap--${variant}`} data-st-credits="">
    {variant === 'settings' ? <button type="button" className="mini-btn pj-primary"
      aria-haspopup="dialog" aria-expanded={open} onClick={toggle}>打开积分面板</button> : <button
      type="button"
      className={`stcr-pill${summary ? '' : ' is-muted'}`}
      aria-haspopup="dialog"
      aria-expanded={open}
      aria-label={variant === 'dock' ? `今日已用 ${summary ? formatCredits(summary.todayConsumedCredits) : '未知'} 积分，查看我的积分` : `当前可用积分 ${summary ? formatCredits(summary.availableCredits) : '未知'}，查看我的积分`}
      title={unavailable ? '积分服务暂不可用（工作台未接入控制面）' : '查看我的积分'}
      onClick={toggle}
    >
      {inkEnabled?<i aria-hidden className="inkCoin"/>:<Diamond size={variant === 'dock' ? 14 : 17} />}
      <span className="stcr-pill-num">{pillLabel}</span>
      {variant === 'top' && <span className="stcr-pill-suffix">积分</span>}
      {variant === 'top' && <span
        className="stcr-info"
        role="button"
        tabIndex={0}
        aria-label="计费规则"
        title="计费规则"
        onClick={event => { event.stopPropagation(); openPanel('rules') }}
        onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); event.stopPropagation(); openPanel('rules') } }}
      >{IconInfo}</span>}
    </button>}
    {variant === 'top' && <button type="button" className="stcr-topup" onClick={topUp} title="用兑换码充值">充值</button>}

    {open && anchor && createPortal(<div data-st-credits="" data-st-credits-portal="">
      <div
        ref={panelRef}
        className="stcr-panel"
        role="dialog"
        aria-modal="false"
        aria-label="我的积分"
        style={{ top: anchor.top, bottom: anchor.bottom, right: anchor.right,
          maxHeight: `calc(100dvh - ${(anchor.top ?? anchor.bottom ?? 0) + 12}px)`, overflowY: 'auto', boxSizing: 'border-box' }}
      >
        {view === 'overview' && <Overview
          status={credits.status}
          error={credits.error}
          summary={summary}
          accountUrl={accountUrl}
          onDetail={() => setView('detail')}
          onRules={() => { setView('rules'); loadCreditPricing() }}
          onTopUp={topUp}
          onRetry={() => void refreshCredits()}
        />}
        {view === 'detail' && <Detail onBack={() => setView('overview')} />}
        {view === 'rules' && <Rules onBack={() => setView('overview')} />}
        {view === 'redeem' && <Redeem onBack={() => setView('overview')} onDone={() => { void refreshCredits(); setView('overview') }} />}
      </div>
    </div>, document.body)}
  </div>
}

function Overview({ status, error, summary, accountUrl, onDetail, onRules, onTopUp, onRetry }: {
  status: string
  error: string
  summary: { availableCredits: number; freeRemaining: number; balanceCredits: number; todayConsumedCredits: number; monthConsumedCredits: number; dailyFreeCredits: number; arrearsCredits: number; resetAt: string } | null
  accountUrl: string | null
  onDetail: () => void
  onRules: () => void
  onTopUp: () => void
  onRetry: () => void
}) {
  return <>
    <div className="stcr-panel-head"><b>我的积分</b>{status === 'loading' && <span className="stcr-loading">读取中…</span>}</div>
    <div className="stcr-balance">
      <Diamond size={24} />
      {summary
        ? <span className="stcr-balance-num">{formatCredits(summary.availableCredits)}<small>积分</small></span>
        : <span className="stcr-balance-num stcr-balance-num--empty">—</span>}
      <span style={{ flex: 1 }} />
      <button type="button" className="stcr-chip-btn" onClick={onTopUp} title="用兑换码充值">充值</button>
    </div>
    {summary && <p className="stcr-balance-sub">{usableBalanceText(summary)}{summary.arrearsCredits > 0 ? ` · 欠费 ${formatCredits(summary.arrearsCredits)} 积分` : ''}</p>}

    <div className="stcr-rows">
      <div className="stcr-row">
        <span className="stcr-row-ic">{IconCalendar}</span>
        <span className="stcr-row-label">今日已用</span>
        <span className="stcr-row-value">{summary ? `${formatCredits(summary.todayConsumedCredits)} 积分` : '—'}</span>
      </div>
      <div className="stcr-row">
        <span className="stcr-row-ic">{IconCalendar}</span>
        <span className="stcr-row-label">本月已用</span>
        <span className="stcr-row-value">{summary ? `${formatCredits(summary.monthConsumedCredits)} 积分` : '—'}</span>
      </div>
      <button type="button" className="stcr-row stcr-row--link" onClick={onDetail}>
        <span className="stcr-row-ic">{IconLedger}</span>
        <span className="stcr-row-label">积分明细</span>
        <span className="stcr-row-chev">{IconChevron}</span>
      </button>
      <button type="button" className="stcr-row stcr-row--link" onClick={onRules}>
        <span className="stcr-row-ic">{IconRules}</span>
        <span className="stcr-row-label">计费规则</span>
        <span className="stcr-row-chev">{IconChevron}</span>
      </button>
    </div>

    {summary && <p className="stcr-foot-note">
      每日免费额度 {formatCredits(summary.dailyFreeCredits)} 积分，北京时间 00:00 重置；
      免费额度先扣，用完再扣付费余额。
    </p>}
    {status === 'loading' && !summary && <div className="stcr-skel" aria-hidden>
      <span /><span /><span />
    </div>}
    {!summary && status !== 'loading' && <div className="stcr-empty">
      <b>{status === 'unavailable' ? '积分服务暂不可用' : '暂时读不到积分'}</b>
      <span>{status === 'unavailable' ? '当前工作台没有接入控制面；在主站账户页可以查看余额与兑换码。' : (error || '请检查网络后重试。')}</span>
      <div className="stcr-empty-actions">
        <button type="button" className="stcr-linkbtn" onClick={onRetry}>{IconRefresh}重试</button>
        {accountUrl && <a className="stcr-linkbtn" href={accountUrl} target="_blank" rel="noopener noreferrer">打开主站账户页</a>}
      </div>
    </div>}

    <div className="stcr-foot-links">
      <button type="button" className="stcr-textbtn" onClick={onRules}>计费规则</button>
      <span aria-hidden>·</span>
      <span>兑换码请向管理员索取；也可以点上方「充值」直接兑换</span>
    </div>
  </>
}

function Redeem({ onBack, onDone }: { onBack: () => void; onDone: () => void }) {
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState<number | null>(null)

  const submit = async () => {
    const trimmed = code.trim()
    if (!trimmed || busy) return
    setBusy(true)
    setError('')
    try {
      const result = await redeemCreditCode(trimmed)
      setSuccess(result.credits)
    } catch (err) {
      setError(err instanceof Error ? err.message : '兑换失败，请检查兑换码后重试')
    } finally {
      setBusy(false)
    }
  }

  return <>
    <div className="stcr-panel-head stcr-panel-head--sub">
      <button type="button" className="stcr-back" onClick={onBack} aria-label="返回我的积分">{IconBack}</button>
      <b>兑换积分</b>
    </div>
    {success !== null ? <div className="stcr-empty">
      <b>兑换成功</b>
      <span>已到账 {formatCredits(success)} 积分，余额已自动更新。</span>
      <div className="stcr-empty-actions">
        <button type="button" className="stcr-linkbtn" onClick={onDone}>完成</button>
      </div>
    </div> : <div style={{ padding: '4px 2px' }}>
      <p className="stcr-foot-note" style={{ margin: '0 0 10px' }}>输入管理员发给你的兑换码，立即到账。</p>
      <input
        className="stcr-redeem-input"
        value={code}
        onChange={event => setCode(event.target.value)}
        onKeyDown={event => { if (event.key === 'Enter') void submit() }}
        placeholder="YXP-XXXX-XXXX-XXXX-XXXX"
        autoCapitalize="characters"
        autoCorrect="off"
        spellCheck={false}
        maxLength={64}
        aria-label="兑换码"
      />
      {error && <p className="stcr-foot-note" style={{ color: '#c0362c', margin: '8px 0 0' }} role="alert">{error}</p>}
      <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
        <button type="button" className="stcr-chip-btn" disabled={busy || !code.trim()} onClick={() => void submit()}>
          {busy ? '兑换中…' : '确认兑换'}
        </button>
      </div>
    </div>}
  </>
}

function Detail({ onBack }: { onBack: () => void }) {
  const ledger = useCreditTransactions()
  const rows = ledger.entries
  const last = rows[0]
  return <>
    <div className="stcr-panel-head stcr-panel-head--sub">
      <button type="button" className="stcr-back" onClick={onBack} aria-label="返回我的积分">{IconBack}</button>
      <b>积分明细</b>
    </div>
    {ledger.status === 'error' && <div className="stcr-empty">
      <b>明细暂时读不到</b><span>{ledger.error}</span>
      <div className="stcr-empty-actions"><button type="button" className="stcr-linkbtn" onClick={() => void refreshCredits()}>{IconRefresh}重试</button></div>
    </div>}
    {ledger.status === 'loading' && rows.length === 0 && <div className="stcr-skel" aria-hidden><span /><span /><span /></div>}
    {ledger.status !== 'error' && rows.length === 0 && ledger.status === 'ready' && <div className="stcr-empty">
      <b>还没有积分记录</b><span>生成物料或进行文本对话后，消耗会出现在这里。</span>
    </div>}
    {rows.length > 0 && <div className="stcr-ledger">
      {rows.map(entry => <LedgerRow key={entry.id} entry={entry} />)}
    </div>}
    <div className="stcr-foot-note">
      只显示最近 20 条。{last ? `最近一条：${formatLedgerTime(last.createdAt)}（北京时间）` : ''}
    </div>
  </>
}

function LedgerRow({ entry }: { entry: CreditLedgerEntry }) {
  const delta = ledgerEntryDelta(entry)
  const positive = delta >= 0
  const meta = [ledgerKindLabel(entry.kind), ledgerEntryTitle(entry)].filter(Boolean).join(' · ')
  return <div className="stcr-ledger-row">
    <div className="stcr-ledger-main">
      <b>{meta}</b>
      <small>{formatLedgerTime(entry.createdAt)}{entry.kind === 'consume' ? ` · 免费 ${formatCredits(entry.freeCredits)} / 付费 ${formatCredits(entry.paidCredits)}` : ''}</small>
    </div>
    <span className={`stcr-delta${positive ? ' is-pos' : ''}`}>{formatCreditDelta(delta)}</span>
  </div>
}

function Rules({ onBack }: { onBack: () => void }) {
  const pricing = useCreditPricing()
  const image = pricing.pricing?.imageModels?.[0] ?? null
  const text = pricing.pricing?.textModels ?? []
  const cny = pricing.pricing?.cnyPerCredit ?? null
  const free = pricing.pricing?.dailyFreeCredits ?? null
  return <>
    <div className="stcr-panel-head stcr-panel-head--sub">
      <button type="button" className="stcr-back" onClick={onBack} aria-label="返回我的积分">{IconBack}</button>
      <b>计费规则</b>
    </div>
    {pricing.status === 'error' && <div className="stcr-empty">
      <b>规则暂时读不到</b><span>{pricing.error}</span>
      <div className="stcr-empty-actions"><button type="button" className="stcr-linkbtn" onClick={() => loadCreditPricing(true)}>{IconRefresh}重试</button></div>
    </div>}
    <div className="stcr-rules">
      <div className="stcr-rule-lead">
        <Diamond size={16} />
        <span>{cny ? `1 积分 = ¥${formatCredits(cny)}` : '积分单价读取中…'}</span>
      </div>
      <div className="stcr-rule">
        <b>图片生成</b>
        <span>{image ? `${formatCredits(image.creditsPerImage)} 积分 / 张` : '定价读取中…'}</span>
        <small>按实际生成张数扣费；模板展开与提示词整理不扣费。</small>
      </div>
      <div className="stcr-rule">
        <b>文本对话与文档生成</b>
        <span>{text.length ? '按 token 计费' : '定价读取中…'}</span>
        <small>按实际使用量扣费，对话越短扣得越少；具体扣费以积分明细为准。</small>
      </div>
      <div className="stcr-rule">
        <b>每日免费额度</b>
        <span>{free !== null ? `${formatCredits(free)} 积分` : '读取中…'}</span>
        <small>北京时间每天 00:00 补满，当天有效；先用免费额度，再扣付费余额。</small>
      </div>
      <p className="stcr-rule-note">
        生成前无法精确预知 token 用量，所以对话里的费用提示是估算；实际扣费以积分流水为准。
      </p>
    </div>
  </>
}
