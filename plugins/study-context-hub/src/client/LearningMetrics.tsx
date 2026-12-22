import { useState } from 'react'
import { Download } from 'lucide-react'
import { learnApi } from './learning-api.ts'
import { ErrorBox, Skeleton, Tag, useLoad } from './parts.tsx'

const ANOMALIES: Record<string, string> = {
  review_failed: '复盘失败', consecutive_failures: '连续失败', call_failed: '模型调用失败', truncated: '返回被截断',
  missing_usage: '用量缺失', unpriced: '未定价', cleanup_failed: '清除失败', unauthorized: '未授权', daily_cap: '已达每日上限',
  expired: '已过期', disabled: '已停用', system: '系统故障', other: '其他',
}
const beijingDay = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date())
const value = (n: unknown) => typeof n === 'number' ? n.toLocaleString('zh-CN', { maximumFractionDigits: 12 }) : '—'
const rate = (n: unknown) => typeof n === 'number' ? n.toLocaleString('zh-CN', { style: 'percent', maximumFractionDigits: 1 }) : '—'

function download(day: string, data: object) {
  const link = document.createElement('a')
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }))
  link.href = url
  link.download = 'learning-' + day + '.json'
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function LearningMetrics() {
  const [day, setDay] = useState(beijingDay)
  return <div className="cx-card">
    <div className="cx-card-head"><h2>每日汇总</h2><span className="cx-sub">按北京时间统计，仅企业管理员可见。</span></div>
    <div className="cx-card-body cx-section">
      <div className="cx-learn-ops"><label>统计日期　<input className="cx-input" type="date" max={beijingDay()} value={day} onChange={e => setDay(e.target.value)} /></label></div>
      {day && <DailyReport key={day} day={day} />}
    </div>
  </div>
}

function DailyReport({ day }: { day: string }) {
  const { data, error, reload, loading } = useLoad(() => learnApi.metrics(day), [day])
  if (loading) return <Skeleton />
  if (error || !data) return <ErrorBox error={error} onRetry={reload} />
  const { reviews, usage, candidates, changes, cost, anomalies } = data
  return <>
    <dl className="cx-kv">
      <dt>复盘完成率</dt><dd>{rate(reviews?.completionRate)}　完成 {value(reviews?.completed)} 次，失败 {value(reviews?.failed)} 次</dd>
      <dt>评价覆盖率</dt><dd>{rate(candidates?.coverageRate)}　已评价 {value(candidates?.evaluated)} / 展示 {value(candidates?.shown)} 条</dd>
      <dt>评价结果</dt><dd>采纳 {value(candidates?.accepted)}，修改采纳 {value(candidates?.edited)}，拒绝 {value(candidates?.rejected)}，稍后 {value(candidates?.deferred)}</dd>
      <dt>撤销率</dt><dd>{rate(changes?.rollbackRate)}　已撤销 {value(changes?.rolledBack)} / 生效 {value(changes?.applied)} 条</dd>
      {changes?.rollbackReasons && <><dt>撤销原因</dt><dd>纠错 {value(changes.rollbackReasons.correction)}，主动整理 {value(changes.rollbackReasons.cleanup)}，未填写 {value(changes.rollbackReasons.unknown)}</dd></>}
      <dt>模型用量</dt><dd>涉及 {value(usage?.jobs)} 个任务，调用 {value(usage?.calls)} 次，输入 {value(usage?.promptTokens)} / 输出 {value(usage?.completionTokens)} tokens</dd>
      <dt>估算费用</dt><dd>{cost?.estimated == null ? cost?.status ?? '未定价' : value(cost.estimated) + ' ' + (cost.currency ?? '')}</dd>
      <dt>异常清单</dt><dd className="cx-tags">{anomalies?.length ? anomalies.map(({ code, count }) => <Tag key={code} tone="orange">{ANOMALIES[code] ?? code} {count}</Tag>) : '暂无异常记录'}</dd>
    </dl>
    <div className="cx-learn-ops">
      <button className="cx-btn" onClick={() => download(day, data)}><Download size={14} />导出 JSON</button>
      <span className="cx-note">导出当日完整汇总和异常计数。缺失数值用「—」表示。</span>
    </div>
  </>
}
