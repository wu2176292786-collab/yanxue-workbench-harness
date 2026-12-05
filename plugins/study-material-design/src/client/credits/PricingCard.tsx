/**
 * 「工具调用」面板里的定价标注（设计稿右下角三块）。
 *
 * 只展示控制面定价表里的**用户售价**；没有固定单价的文本类工具如实写
 * 「按 token 计费」，不用编造的整数去凑设计稿。
 */
import { useEffect } from 'react'
import { formatCredits } from './api.ts'
import { loadCreditPricing, useCreditPricing } from './store.ts'

const p = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const }

function TileIcon({ kind }: { kind: 'image' | 'doc' | 'text' }) {
  if (kind === 'image') return <svg width="22" height="22" viewBox="0 0 24 24" {...p} aria-hidden><rect x="3.5" y="4.5" width="17" height="15" rx="3" /><circle cx="8.6" cy="9.4" r="1.5" /><path d="m5 17 4.6-4.6 3.6 3 2.6-2.2L19 17" /></svg>
  if (kind === 'doc') return <svg width="22" height="22" viewBox="0 0 24 24" {...p} aria-hidden><path d="M6 3.6h8.2L19 8.4v12H6z" /><path d="M14 3.8V8.6h4.6M9 12h6M9 15.4h6" /></svg>
  return <svg width="22" height="22" viewBox="0 0 24 24" {...p} aria-hidden><path d="m14.5 4.5 5 5M4 20l1.2-5.2L16.4 3.6a1.7 1.7 0 0 1 2.4 0l1.6 1.6a1.7 1.7 0 0 1 0 2.4L9.2 18.8z" /></svg>
}

export function CreditsPricingCard() {
  const pricing = useCreditPricing()
  useEffect(() => { loadCreditPricing() }, [])
  const image = pricing.pricing?.imageModels?.[0] ?? null
  const text = pricing.pricing?.textModels ?? []
  const cheapestText = text.slice(0, 1)[0] ?? null
  const status = pricing.status

  return <div className="stcr-pricing-card" data-st-credits="">
    <div className="stcr-pricing-head">
      <h4>工具调用与积分</h4>
      <span>{status === 'ready' ? '按平台当前定价' : status === 'error' ? '定价暂时读不到' : '读取定价…'}</span>
    </div>
    <div className="stcr-tiles">
      <div className="stcr-tile">
        <span className="stcr-tile-ic">{TileIcon({ kind: 'image' })}</span>
        <b>AI 物料生成</b>
        <strong>{image ? `${formatCredits(image.creditsPerImage)} 积分/张` : '— 积分/张'}</strong>
        <small>{image ? image.model : '定价未配置'}</small>
      </div>
      <div className="stcr-tile">
        <span className="stcr-tile-ic">{TileIcon({ kind: 'doc' })}</span>
        <b>文档生成</b>
        <strong>{text.length ? '按 token 计费' : '—'}</strong>
        <small>{cheapestText ? `最低 ${formatCredits(cheapestText.inputCreditsPerMtok)} 积分/百万 token（输入）` : '定价未配置'}</small>
      </div>
      <div className="stcr-tile">
        <span className="stcr-tile-ic">{TileIcon({ kind: 'text' })}</span>
        <b>内容优化</b>
        <strong>{text.length ? '按 token 计费' : '—'}</strong>
        <small>文本对话按模型输入/输出用量扣费</small>
      </div>
    </div>
    <p className="stcr-pricing-note">
      以上是平台售价，不是上游成本。实际扣费以「我的积分 → 积分明细」为准；
      文本类无法在生成前精确报价。
    </p>
  </div>
}
