/**
 * 06 质检交付：服务端确定性检查（G1 结构与数据、G3 安全与交付前提）的结果。
 * G2 教学质量审查系统没有执行，这里如实写「未执行」，不显示成通过。
 */
import { CircleAlert, CircleCheck, CircleDashed, Download, ExternalLink, Sparkles, TriangleAlert } from 'lucide-react'
import { planningApi, type GateResult, type QualityIssue } from '../api.ts'
import { ARTIFACT_LABEL, timeAgo } from '../format.ts'
import { Chip, SectionHead } from '../parts.tsx'
import type { StudioCtx } from '../Studio.tsx'

export function DeliveryStage({ ctx }: { ctx: StudioCtx }) {
  const { snap } = ctx
  const { quality } = snap
  const blockers = quality.issues.filter(i => i.severity === 'blocker')
  const warnings = quality.issues.filter(i => i.severity === 'warning')
  const label = (key: string) => snap.stages.find(s => s.key === key)?.label ?? key
  const review = () => ctx.askAgent(`请审查策划工作台里项目 ${snap.projectId}（第 ${snap.revision} 版）的研学方案：先读取策划数据和方案正文，从一致性、预算、时间、安全、教育性、完整性、事实性七个方面逐项看，把审查意见记录到策划工作台。位置用返回的方案模块完整标题，细节用中文冒号隔开，跨模块问题标明涉及的位置。没发现问题的方面如实说没有，不要打分，也不要说成系统检查已通过。`)
  const current = snap.artifacts.filter(a => !a.stale)
  const g2 = quality.gates.G2
  const hasProposal = snap.proposal.some(m => m.section)
  const proposalDraft = snap.proposal.some(m => !m.section || m.section.stale)

  return <section>
    <SectionHead title="质检与交付" sub="下面是系统对当前数据做的确定性检查。阻断项全部处理完，才能确认正式交付；草案随时可以保留。" />

    <div className="sp-gates">
      <Gate name="G1 结构与数据" hint="必填、日期、时间冲突、金额与来源、成果版本" result={quality.gates.G1} />
      <div className={`sp-gate ${g2.status === 'reviewed' ? 'advisory' : 'skipped'}`}>
        <CircleDashed size={18} />
        <div><b>G2 教学质量</b><small>{g2.status === 'not_run' ? '未执行 · 目标与活动对应、适龄性、评价设计需要专业审查'
          : `${g2.status === 'stale' ? '审查意见已过期' : '已有审查意见'} · ${g2.errors} 条必须改、${g2.warnings} 条建议改、${g2.suggestions} 条可以更好 · 仅供参考，不是系统判定`}</small></div>
        <button type="button" className="sp-btn small" onClick={review}><Sparkles size={13} />{g2.status === 'not_run' ? '请 Agent 审查' : '请 Agent 重新审查'}</button>
      </div>
      <Gate name="G3 安全与交付前提" hint="带队教师、应急联络人、保险" result={quality.gates.G3} />
    </div>

    <div className="sp-card">
      <h4>{blockers.length ? `需要处理的问题（${blockers.length}）` : '没有阻断问题'}</h4>
      {blockers.length === 0 && <p className="sp-muted">确定性检查没有发现阻断项。这不代表教学质量已经审查过。</p>}
      <IssueList issues={blockers} label={label} goto={ctx.goto} />
      {warnings.length > 0 && <>
        <h4 className="sp-sub">提醒（{warnings.length}）<small>不阻断交付，但建议核对</small></h4>
        <IssueList issues={warnings} label={label} goto={ctx.goto} />
      </>}
    </div>

    {snap.review && <div className={`sp-card${snap.review.stale ? ' sp-review-stale' : ''}`}>
      <div className="sp-day-head">
        <h4>教学质量审查意见 <small>{snap.review.by === 'agent' ? '研学 Agent' : '你'}依据策划第 {snap.review.inputRevision} 版 · {timeAgo(snap.review.at)}</small></h4>
        <button type="button" className="sp-btn small danger" disabled={ctx.busy} onClick={() => { if (window.confirm('删除这份审查意见？')) void ctx.post('review/delete') }}>删除</button>
      </div>
      {snap.review.stale && <div className="sp-callout warn">审查之后策划数据或方案又改过，下面的意见可能已经不适用。</div>}
      <p className="sp-review-summary">{snap.review.summary}</p>
      {snap.review.issues.length === 0
        ? <p className="sp-muted">审查没有列出具体问题。</p>
        : <ul className="sp-review">{snap.review.issues.map((issue, i) => <li key={i} className={issue.level}>
            <div><Chip tone={issue.level === 'error' ? 'red' : issue.level === 'warning' ? 'orange' : 'blue'}>{issue.level === 'error' ? '必须改' : issue.level === 'warning' ? '建议改' : '可以更好'}</Chip>
              <Chip tone="gray">{issue.dimension}</Chip>{issue.location && <small>{issue.location}</small>}</div>
            <p>{issue.problem}</p>
            {issue.fix && <p className="sp-muted">建议：{issue.fix}</p>}
          </li>)}</ul>}
      <p className="sp-muted sp-foot-note">这是审查者的专业意见，不是系统判定：它不会阻断交付，也不代表检查通过。</p>
    </div>}

    <div className="sp-card">
      <div className="sp-day-head">
        <h4>可导出的文件</h4>
        {(hasProposal || snap.budgetItems.length > 0) && <a className="sp-btn small" href={planningApi.exportUrl(snap.projectId, 'all.zip')} download title="方案和预算表打成一个包，附一份说明"><Download size={13} />方案和预算（ZIP）</a>}
      </div>
      <ul className="sp-exports">
        <li>
          <span><b>研学方案（Word）</b><small>{!hasProposal ? '方案还没有开始写' : proposalDraft ? '还没写完或有模块需要核对：导出的是草案，封面会写明' : '12 个模块齐全，按当前内容生成'}</small></span>
          {hasProposal
            ? <a className="sp-btn small" href={planningApi.exportUrl(snap.projectId, 'proposal.docx')} download><Download size={13} />下载</a>
            : <Chip tone="gray">暂无内容</Chip>}
        </li>
        <li>
          <span><b>成本预算表（Excel）</b><small>由当前数据直接生成{snap.budget.unpricedCount ? `；含 ${snap.budget.unpricedCount} 项未核算` : ''}</small></span>
          {snap.budgetItems.length
            ? <span className="sp-row-actions"><a className="sp-btn small" href={planningApi.exportUrl(snap.projectId, 'budget.xlsx')} download><Download size={13} />Excel</a>
                <a className="sp-btn small" href={planningApi.budgetCsvUrl(snap.projectId)} download>CSV</a></span>
            : <Chip tone="gray">预算表为空</Chip>}
        </li>
        {current.filter(a => a.url).map(a => <li key={a.artifactId}>
          <span><b>{a.title}</b><small>{ARTIFACT_LABEL[a.type]} · 第 {a.version} 版 · {a.reviewStatus === 'approved' ? '已审核' : '未审核'}</small></span>
          <a className="sp-btn small" href={a.url!} target="_blank" rel="noopener noreferrer"><ExternalLink size={13} />打开</a>
        </li>)}
      </ul>
      <p className="sp-muted sp-foot-note">ZIP 只含工作台方案和预算表，不是完整交付包。手册、演示文稿和其他附件请单独下载。外部文件需打开核对，工作台不会自动检验外链是否有效。</p>
    </div>
  </section>
}

function Gate({ name, hint, result }: { name: string; hint: string; result: GateResult }) {
  const pass = result.status === 'pass'
  return <div className={`sp-gate ${pass ? 'pass' : 'fail'}`}>
    {pass ? <CircleCheck size={18} /> : <CircleAlert size={18} />}
    <div><b>{name}</b><small>{pass ? `通过${result.warnings ? ` · ${result.warnings} 条提醒` : ''}` : `未通过 · ${result.blockers} 个阻断项`} · {hint}</small></div>
  </div>
}

function IssueList({ issues, label, goto }: { issues: QualityIssue[]; label: (key: string) => string; goto: StudioCtx['goto'] }) {
  if (issues.length === 0) return null
  return <ul className="sp-issues">
    {issues.map(issue => <li key={issue.id} className={issue.severity}>
      {issue.severity === 'blocker' ? <CircleAlert size={15} /> : <TriangleAlert size={15} />}
      <span>{issue.message}</span>
      <button type="button" className="sp-link" onClick={() => goto(issue.stage)}>去{label(issue.stage)}</button>
    </li>)}
  </ul>
}
