import { useState } from 'react'
import { CircleCheck, CircleHelp, Download, TriangleAlert } from 'lucide-react'
import { learnApi, type DailyMetrics, type ReportSource } from './learning-api.ts'
import { ErrorBox, Skeleton, Tag, useLoad } from './parts.tsx'

const ANOMALIES: Record<string, string> = {
  review_failed: '复盘失败', consecutive_failures: '连续失败', call_failed: '模型调用失败', truncated: '返回被截断',
  missing_usage: '用量缺失', unpriced: '未定价', cleanup_failed: '清除失败', unauthorized: '未授权', daily_cap: '已达每日上限',
  expired: '已过期', disabled: '学习暂停或设置变化', system: '系统故障', other: '其他',
}
const SOURCES = { all: '企业合计', business: '业务会话', test: '测试数据', unknown: '来源待确认' }
const EXPLANATIONS: Record<string, string> = {
  review_failed: '按最终失败的任务计数。重试多次仍只算一次失败，未生成建议也可能是正常完成。',
  consecutive_failures: '截至所选日结束，最近连续失败的复盘次数，可能包含前一天的任务。',
  call_failed: '每次调用单独计数。同一任务可能多次尝试，也可能在重试后成功。',
  truncated: '模型未能完整返回内容。系统会尝试精简后再复盘，以最终任务结果为准。',
  missing_usage: '这些调用没有返回完整用量。汇总只累加已知用量，缺失部分不能按零计算。',
  unpriced: '调用时缺少匹配的价格或模型信息，无法估算全部费用。',
  cleanup_failed: '学习记录清理未完成。请核对清除回执，必要时联系管理员。',
  unauthorized: '有操作未通过身份或权限检查。请核对成员身份、个人和企业授权。',
  daily_cap: '已达到当日复盘次数上限。请检查每日额度。',
  expired: '建议或授权已过期，或内容已更新。请刷新后核实。',
  disabled: '学习已暂停或提交时设置已变化。请查看当前授权，这条记录只反映当时状态。',
  system: '服务配置或运行异常，请联系管理员核查。',
}
const REASONS: Record<string, string> = {
  budget: '模型调用额度已用完', timeout: '模型响应超时', rate_limit: '模型请求过于频繁',
  unavailable: '模型服务暂时不可用', access: '模型服务拒绝访问', unconfigured: '复盘模型未配置',
  truncated: '模型回复不完整', invalid_response: '模型回复格式异常', rejected: '模型服务未接受请求',
}
const reasonText = (code?: string) => code && Object.hasOwn(REASONS, code) ? REASONS[code] : '原因待确认'
const clock = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', hourCycle: 'h23', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
})
const time = (at: number) => Number.isFinite(new Date(at).getTime()) ? clock.format(at) : '时间待确认'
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
  const [source, select] = useState<ReportSource | 'all'>('all')
  if (loading) return <Skeleton />
  if (error || !data) return <ErrorBox error={error} onRetry={reload} />
  const selected = data.bySource ? source : 'all'
  const report = selected === 'all' ? data : data.bySource![selected]
  const { reviews, usage, candidates, changes, cost } = report
  return <>
    {data.bySource ? <>
      <div className="cx-learn-ops" role="group" aria-label="统计来源">
        {(Object.keys(SOURCES) as (keyof typeof SOURCES)[]).map(key =>
          <button key={key} className="cx-chip" aria-pressed={selected === key} onClick={() => select(key)}>{SOURCES[key]}</button>)}
      </div>
      <p className="cx-note">业务会话按工作台会话标识归类，可能包含未标记的测试。已标记的测试单列，无法关联会话的操作归入「来源待确认」。</p>
    </> : <p className="cx-note">当前日报仅提供企业合计，暂时无法区分业务和测试。</p>}
    {report.bySource && reviews?.failed
      ? Object.values(report.bySource).filter(group => group.reviews?.failed).map((group, index) =>
        <Recovery key={index} report={group} />)
      : <Recovery report={report} />}
    <dl className="cx-kv">
      <dt>复盘完成率</dt><dd>{rate(reviews?.completionRate)}　完成 {value(reviews?.completed)} 次，失败 {value(reviews?.failed)} 次</dd>
      <dt>评价覆盖率</dt><dd>{rate(candidates?.coverageRate)}　已评价 {value(candidates?.evaluated)} / 展示 {value(candidates?.shown)} 条</dd>
      <dt>评价结果</dt><dd>采纳 {value(candidates?.accepted)}，修改采纳 {value(candidates?.edited)}，拒绝 {value(candidates?.rejected)}，稍后 {value(candidates?.deferred)}</dd>
      <dt>撤销率</dt><dd>{rate(changes?.rollbackRate)}　已撤销 {value(changes?.rolledBack)} / 生效 {value(changes?.applied)} 条</dd>
      {changes?.rollbackReasons && <><dt>撤销原因</dt><dd>纠错 {value(changes.rollbackReasons.correction)}，主动整理 {value(changes.rollbackReasons.cleanup)}，未填写 {value(changes.rollbackReasons.unknown)}</dd></>}
      <dt>模型用量</dt><dd>涉及 {value(usage?.jobs)} 个任务，调用 {value(usage?.calls)} 次，输入 {value(usage?.promptTokens)} / 输出 {value(usage?.completionTokens)} tokens</dd>
      <dt>估算费用</dt><dd>{cost?.estimated == null ? cost?.status ?? '未定价' : value(cost.estimated) + ' ' + (cost.currency ?? '')}</dd>
    </dl>
    <Anomalies key={selected} report={report} />
    <div className="cx-learn-ops">
      <button className="cx-btn" onClick={() => download(selected === 'all' ? day : day + '-' + selected,
        selected === 'all' ? report : { ...report, source: selected })}><Download size={14} />导出 JSON</button>
      <span className="cx-note">导出当日{SOURCES[selected]}和异常详情。缺失数值用「—」表示。</span>
    </div>
  </>
}

function Recovery({ report }: { report: DailyMetrics }) {
  const { recovery, reviews } = report
  if (!reviews) return null
  if (!reviews.failed) return <p className="cx-note">{reviews.completed ? '所选日没有失败的复盘。' : '所选日没有已完成或失败的复盘。'}</p>
  const recovered = !!recovery?.successes && recovery.source !== 'unknown'
  const Icon = recovered ? CircleCheck : recovery ? TriangleAlert : CircleHelp
  return <div className={'cx-recovery' + (recovered ? ' recovered' : '')} role="status">
    <Icon size={19} aria-hidden />
    <div>
      {recovery && <b>{SOURCES[recovery.source]} · </b>}<strong>{recovered ? '当日已恢复' : '恢复待确认'}</strong>
      {recovery ? <>
        <p>最近一次失败于 {time(recovery.failedAt)} · {reasonText(recovery.reason)}{recovery.confirmed && '（运维核实）'}</p>
        <p>{recovery.source === 'unknown' ? '无法确认任务来源，暂不判断是否恢复。'
          : recovered && recovery.firstSuccessAt
            ? '自 ' + time(recovery.firstSuccessAt) + ' 恢复后，连续完成 ' + recovery.successes + ' 次复盘。'
            : '所选日内尚未看到同一来源的后续成功记录。'}</p>
        <p className="cx-note">按当日同一来源的复盘结果判断。原失败记录仍计入当天统计。</p>
      </> : <p>原因待确认。当前日报未提供任务先后顺序，无法判断是否恢复。</p>}
    </div>
  </div>
}

function Anomalies({ report }: { report: DailyMetrics }) {
  const { anomalies, details } = report
  return <section className="cx-incidents" aria-label="异常详情">
    <div className="cx-learn-ops"><b>异常详情</b><span className="cx-note">{anomalies?.length
      ? '展开查看记录。本表中相同序号对应同一任务，异常次数不能相加。' : '暂无异常记录'}</span></div>
    {anomalies?.map(({ code, count }) => {
      const rows = details?.[code]
      const job = code === 'review_failed' || code === 'consecutive_failures'
      return <details key={code}>
        <summary>{Object.hasOwn(ANOMALIES, code) ? ANOMALIES[code] : '其他异常'}　<Tag tone="orange">{count} 次</Tag></summary>
        <p className="cx-note">{Object.hasOwn(EXPLANATIONS, code) ? EXPLANATIONS[code] : '原因待确认，请联系管理员核实。'}</p>
        {rows?.length ? <>
          {count > rows.length && <p className="cx-note">仅展示最近 {rows.length} 条</p>}
          <ul>{rows.map((row, index) => <li key={index}>
            <time>{time(row.at)}</time><span>{SOURCES[row.source]}</span>
            {row.task && <span>任务 {row.task}</span>}
            {!!row.attempts && <span>{job ? '共尝试 ' + row.attempts + ' 次' : '第 ' + row.attempts + ' 次尝试'}</span>}
            {(row.reason || job) && <span>{reasonText(row.reason)}{row.confirmed && '（运维核实）'}</span>}
          </li>)}</ul>
        </> : <p className="cx-note">仅有汇总计数，暂无逐条记录。</p>}
      </details>
    })}
  </section>
}
