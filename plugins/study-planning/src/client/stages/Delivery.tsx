/**
 * 06 质检交付：服务端确定性检查（G1 结构与数据、G3 安全与交付前提）的结果。
 * G2 教学质量审查系统没有执行，这里如实写「未执行」，不显示成通过。
 */
import { CircleAlert, CircleCheck, CircleDashed, Download, ExternalLink, Sparkles, TriangleAlert } from 'lucide-react'
import { planningApi, type GateResult, type QualityIssue } from '../api.ts'
import { ARTIFACT_LABEL } from '../format.ts'
import { Chip, SectionHead } from '../parts.tsx'
import type { StudioCtx } from '../Studio.tsx'

export function DeliveryStage({ ctx }: { ctx: StudioCtx }) {
  const { snap } = ctx
  const { quality } = snap
  const blockers = quality.issues.filter(i => i.severity === 'blocker')
  const warnings = quality.issues.filter(i => i.severity === 'warning')
  const label = (key: string) => snap.stages.find(s => s.key === key)?.label ?? key
  const review = () => ctx.askAgent(`请审查策划工作台里项目 ${snap.projectId}（第 ${snap.revision} 版）的教学质量：学习目标和活动是否对应、是否适合这个学段、评价设计是否可操作、方案和手册内容是否一致。先读取策划数据，逐条列出问题和修改建议。这是你的专业意见，请不要说成系统检查已通过。`)
  const current = snap.artifacts.filter(a => !a.stale)

  return <section>
    <SectionHead title="质检与交付" sub="下面是系统对当前数据做的确定性检查。阻断项全部处理完，才能确认正式交付；草案随时可以保留。" />

    <div className="sp-gates">
      <Gate name="G1 结构与数据" hint="必填、日期、时间冲突、金额与来源、成果版本" result={quality.gates.G1} />
      <div className="sp-gate skipped">
        <CircleDashed size={18} />
        <div><b>G2 教学质量</b><small>未执行 · 目标与活动对应、适龄性、评价设计需要专业审查</small></div>
        <button type="button" className="sp-btn small" onClick={review}><Sparkles size={13} />请 Agent 审查</button>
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

    <div className="sp-card">
      <h4>可导出的文件</h4>
      <ul className="sp-exports">
        <li>
          <span><b>成本预算表（CSV）</b><small>由当前数据直接生成，可用 Excel 打开{snap.budget.unpricedCount ? `；含 ${snap.budget.unpricedCount} 项未核算` : ''}</small></span>
          {snap.budgetItems.length
            ? <a className="sp-btn small" href={planningApi.budgetCsvUrl(snap.projectId)} download><Download size={13} />下载</a>
            : <Chip tone="gray">预算表为空</Chip>}
        </li>
        {current.filter(a => a.url).map(a => <li key={a.artifactId}>
          <span><b>{a.title}</b><small>{ARTIFACT_LABEL[a.type]} · 第 {a.version} 版 · {a.reviewStatus === 'approved' ? '已审核' : '未审核'}</small></span>
          <a className="sp-btn small" href={a.url!} target="_blank" rel="noopener noreferrer"><ExternalLink size={13} />打开</a>
        </li>)}
      </ul>
      <p className="sp-muted sp-foot-note">方案和手册的 Word / PDF 由研学 Agent 在对话里生成后登记到这里。PPT 和打包下载（ZIP）目前没有接入。</p>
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
