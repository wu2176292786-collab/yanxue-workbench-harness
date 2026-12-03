/** 网关错误的统一展示：识别 [YX:code] / 结构化 code，给出可读文案。 */
import { memo } from 'react'
import { parseGatewayError, type GatewayNotice } from '../shared/gateway.ts'
import type { GatewayIssue } from './gateway-state.ts'

/** 未知网关错误的原始 code：小字附带，帮助用户向支持人员描述问题。 */
export function GatewayUnknownCode({ notice }: { notice: GatewayNotice }) {
  if (notice.code !== 'unknown' || !notice.rawCode) return null
  return <span className="xc-gw-detail">错误代码：<code className="xc-gw-code">{notice.rawCode}</code></span>
}

/**
 * 一条工具/任务错误。
 * - 网关错误：标题 + 真实数据（次日恢复、第 N 位、秒数），未知 code 以小字附上；
 * - 其他错误：保留原文，行为不变。
 */
export const GatewayErrorText = memo(function GatewayErrorText({ error, block = false }: {
  error: string | null | undefined
  /** 块级布局用于详情抽屉；行内用于时间线与摘要。 */
  block?: boolean
}) {
  if (!error) return null
  const notice = parseGatewayError(error)
  if (!notice) return <span className="xc-err">{error}</span>
  return <span className="xc-gw" data-tone={notice.tone} data-block={block || undefined}>
    <b className="xc-gw-title">{notice.title}</b>
    {notice.detail && <span className="xc-gw-detail">{notice.detail}</span>}
    <GatewayUnknownCode notice={notice} />
  </span>
})

/** 画布顶部的当前网关状态横幅；只有真实、未过期的错误才会出现。 */
export const GatewayNoticeBanner = memo(function GatewayNoticeBanner({ issue }: { issue: GatewayIssue | null }) {
  if (!issue) return null
  return <div className="xc-gw-banner" data-tone={issue.notice.tone} role="status" aria-live="polite">
    <b>{issue.notice.title}</b>
    {issue.notice.detail && <span> · {issue.notice.detail}</span>}
    <GatewayUnknownCode notice={issue.notice} />
  </div>
})

/** 供非 React 场景（测试、日志）复用的单行文本。 */
export function gatewayErrorLine(error: string | null | undefined): string {
  if (!error) return ''
  const notice: GatewayNotice | null = parseGatewayError(error)
  return notice ? notice.text : error
}
