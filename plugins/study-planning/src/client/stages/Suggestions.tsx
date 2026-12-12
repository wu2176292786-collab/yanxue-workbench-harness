import type { StudioCtx } from '../Studio.tsx'
import { decisionRequest, type Suggestion } from '../suggestions.ts'

export function Suggestions({ctx, kind}: {ctx: StudioCtx; kind: Suggestion['kind']}) {
  const rows = ctx.snap.suggestions?.filter(row => row.kind === kind) ?? []
  const quote = kind === 'quote'
  const decide = (row: Suggestion, intent: 'accept' | 'dismiss') => {
    const {path, body} = decisionRequest(row, intent, ctx.snap.revision)
    void ctx.post(path, body)
  }
  if (!rows.length && !quote) return null
  return <div className="sp-card">
    <div className="sp-day-head">
      <h4>{quote ? '报价建议' : '需求建议'} · {rows.length} 项待核对</h4>
      {quote && <button type="button" className="sp-btn small" onClick={() => ctx.askAgent(
        '请读取项目 ' + ctx.snap.projectId + ' 的成本表，把我提供的供应商报价逐条列为建议，附出处和原文，不直接改表。只匹配已有且未核实的手工成本项。单价、单位或对应项目不明确时，合并问我，不要猜。'
      )}>从资料提取报价</button>}
    </div>
    {!!rows.length && <p className="sp-muted">{quote ? '采用后按参考价更新成本，原有效期清空，仍需核实。' : '采用后将确认该需求。待核对建议不参与批量确认。'}</p>}
    {rows.map(row => <article key={row.suggestionId} style={{ overflowWrap: 'anywhere', marginTop: 12 }}>
      <b>{row.label}</b>
      <p>原值：{row.before || '未填写'}<br/>建议：{row.after}</p>
      <p className="sp-muted">出处：{row.sourceRef}<br/>原文：{row.excerpt}</p>
      {row.stale && <p className="sp-callout warn">原资料已变，请重新提取。</p>}
      <button type="button" disabled={ctx.busy || row.stale} className="sp-btn small" onClick={() => decide(row, 'accept')}>采用</button>{' '}
      <button type="button" disabled={ctx.busy} className="sp-btn small ghost" onClick={() => decide(row, 'dismiss')}>忽略</button>
    </article>)}
  </div>
}
