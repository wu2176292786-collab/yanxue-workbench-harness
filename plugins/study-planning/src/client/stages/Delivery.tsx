import { useEffect, useId, useState, type ReactNode } from 'react'
import { BookOpen, ChevronDown, CircleAlert, CircleCheck, Download, ExternalLink, FileText, Presentation, Sheet, Sparkles, TriangleAlert } from 'lucide-react'
import { planningApi, errText, type Artifact, type DeliveryTemplateView, type QualityIssue, type Snapshot, type StageView } from '../api.ts'
import { ARTIFACT_LABEL, exportDraftReason, timeAgo } from '../format.ts'
import { Chip } from '../parts.tsx'
import { isStageDeck } from '../deck-entry.ts'
import { DeckStage } from '../DeckStage.tsx'
import type { StudioCtx } from '../Studio.tsx'

// Mirror the server's deterministic checks. G2 is advice, not a third pass/fail gate.
function systemExpired(snap: Snapshot) {
  return snap.quality.checkedRevision != null && snap.quality.checkedRevision !== snap.revision
}

export function deliveryReason(snap: Snapshot, stage: StageView) {
  if (stage.status === 'not_started' || stage.draftOnly) return stage.note || '请先登记交付成果'
  if (systemExpired(snap)) return '系统检查版本已过期，请刷新'
  const count = snap.quality.issues.filter(i => i.severity === 'blocker').length
  if (count || !snap.quality.hardPass) return count ? `请先处理 ${count} 个阻断项` : '系统检查尚未通过'
  return ''
}

export function DeliveryStage({ ctx, reason }: { ctx: StudioCtx; reason: string }) {
  const { snap } = ctx
  const { quality, review: report } = snap
  const { G1, G2, G3 } = quality.gates
  const delivered = snap.stages.some(s => s.key === 'delivery' && s.status === 'done')
  const passed = [G1, G3].filter(g => g.status === 'pass').length
  const stale = G2.status === 'stale' || report?.stale
  const label = (key: string) => snap.stages.find(s => s.key === key)?.label ?? key
  const review = () => ctx.askAgent(`请审查策划工作台里项目 ${snap.projectId}（第 ${snap.revision} 版）的研学方案：先读取策划数据和方案正文，从一致性、预算、时间、安全、教育性、完整性、事实性七个方面逐项看，把审查意见记录到策划工作台。位置用返回的方案模块完整标题，细节用中文冒号隔开，跨模块问题标明涉及的位置。没发现问题的方面如实说没有，不要打分，也不要说成系统检查已通过。`)
  const rows = (['G1', 'G2', 'G3'] as const).map(id => ({
    id, blockers: id === 'G2' ? 0 : quality.gates[id].blockers,
  })).sort((a, b) => Number(!!b.blockers) - Number(!!a.blockers))
  return <section className="sp-delivery">
    <div className="sp-verdict">
      <div className="sp-line">
        <h3>质检与交付</h3>
        <span className={reason ? 'sp-stop' : 'sp-clear'} role="status">
          {reason ? <CircleAlert size={16} /> : <CircleCheck size={16} />}
          {reason || (delivered ? '已确认交付' : '可正式交付')}
        </span>
      </div>
      <div className="sp-counts">
        <span>系统检查通过 <b>{passed} / 2</b></span>
        <span className={G1.warnings + G3.warnings ? 'sp-warn' : ''}>提醒 <b>{G1.warnings + G3.warnings}</b></span>
        <span className={G2.errors ? 'sp-warn' : ''}>{stale ? '旧审查' : '教学'}必须改 <b>{G2.status === 'not_run' ? '—' : G2.errors}</b></span>
        <span className={G1.blockers + G3.blockers ? 'sp-stop' : ''}>阻断项 <b>{G1.blockers + G3.blockers}</b></span>
      </div>
      <small>系统检查 · 第 {quality.checkedRevision ?? snap.revision} 版{report && `　教学审查 · 第 ${report.inputRevision} 版`}
        {systemExpired(snap) && <>　<button type="button" className="sp-link" disabled={ctx.busy} onClick={ctx.refreshSnapshot}>刷新检查结果</button></>}
        {stale && <strong className="sp-warn">　意见依据的数据已修改，建议重新审查</strong>}</small>
    </div>

    <div className="sp-checklist">
      {rows.map(({ id }) => {
        if (id === 'G2') return <CheckRow key={id + G2.status + !!G2.errors} id={id} title="教学质量" urgent={!stale && G2.errors > 0}
          icon={stale ? <TriangleAlert /> : <BookOpen />} tone={stale ? 'orange' : report ? 'blue' : 'gray'}
          status={stale ? '需重新审查' : report ? '已有审查意见' : '未执行'}
          hint={report ? `${G2.errors} 条必须改、${G2.warnings} 条建议改、${G2.suggestions} 条可以更好` : '目标与活动、适龄性及评价设计尚未审查'}
          action={<button type="button" className="sp-btn small" onClick={review}><Sparkles size={14} />{report ? '请 Agent 重新审查' : '请 Agent 审查'}</button>}>
          <p className="sp-muted">教学意见仅供人工核对，不计入系统检查结果，不单独阻断交付。</p>
          {report && <>
            <div className="sp-line">
              <b>{report.by === 'agent' ? '研学 Agent' : '你'} · 依据第 {report.inputRevision} 版 · {timeAgo(report.at)}</b>
              <button type="button" className="sp-btn small danger" disabled={ctx.busy} onClick={() => { if (window.confirm('删除这份审查意见？')) void ctx.post('review/delete') }}>删除</button>
            </div>
            <p>{report.summary}</p>
            {!report.issues.length && <p className="sp-muted">审查没有列出具体问题。</p>}
            <ul className="sp-review">{report.issues.map((issue, i) => <li key={i}>
              <div><Chip tone={issue.level === 'error' ? 'red' : issue.level === 'warning' ? 'orange' : 'blue'}>{issue.level === 'error' ? '必须改' : issue.level === 'warning' ? '建议改' : '可以更好'}</Chip>
                <b>{issue.dimension}</b><small>{issue.location}</small></div>
              <p>{issue.problem}</p>
              {issue.fix && <p className="sp-muted">建议：{issue.fix}</p>}
            </li>)}</ul>
            <button type="button" className="sp-link" onClick={() => ctx.goto('proposal')}>查看研学方案</button>
          </>}
        </CheckRow>
        const gate = quality.gates[id]
        const pass = gate.status === 'pass'
        const issues = quality.issues.filter(i => i.gate === id)
        return <CheckRow key={id + gate.status} id={id} title={id === 'G1' ? '结构与数据' : '安全与交付前提'}
          tone={pass ? 'green' : 'red'} icon={pass ? <CircleCheck /> : <CircleAlert />}
          status={pass ? '已通过' : `${gate.blockers} 个阻断项`} urgent={!pass}
          hint={id === 'G1' ? '必填信息、日期、时间冲突、金额来源与成果版本' : '带队教师、应急联络人、保险与特殊照护'}
          count={gate.warnings ? `${gate.warnings} 条提醒` : undefined}>
          {!issues.length && <p className="sp-muted">当前数据未发现阻断项或提醒。</p>}
          {(['blocker','warning'] as const).map(level => <IssueList key={level} issues={issues.filter(i => i.severity === level)} label={label} goto={ctx.goto} />)}
        </CheckRow>
      })}
    </div>
    <Files ctx={ctx} />
    <DeliveryFiles ctx={ctx} />
  </section>
}

function CheckRow({ id, title, tone, status, icon, hint, count, urgent, action, children }: {
  id: string; title: string; tone: 'green'|'red'|'blue'|'orange'|'gray'; status: string; icon: ReactNode
  hint: string; count?: string; urgent?: boolean; action?: ReactNode; children: ReactNode
}) {
  const [open, toggle] = useState(!!urgent)
  const key = useId()
  return <div className="sp-check" data-gate={id}>
    <div className="sp-check-heading">
      <button type="button" className="sp-disclosure" aria-expanded={open} aria-controls={key} onClick={() => toggle(!open)}>
        <span className={`sp-symbol ${tone}`}>{icon}</span>
        <span className="sp-check-copy">
          <span className="sp-line"><small>{id}</small><b>{title}</b><Chip tone={tone}>{status}</Chip></span>
          <span>{hint}</span>
        </span>
        {count && <span className="sp-warn">{count}</span>}
        <ChevronDown size={16} />
      </button>
      {action}
    </div>
    <div id={key} className="sp-reveal" inert={!open}><div><div className="sp-detail">{children}</div></div></div>
  </div>
}

function Files({ ctx }: { ctx: StudioCtx }) {
  const { snap } = ctx
  const hasProposal = snap.proposal.some(m => m.section)
  const draftReason = exportDraftReason(snap)
  const suffix = draftReason ? ' 草案' : ''
  const incomplete = snap.proposal.some(m => !m.section || m.section.stale)
  const budget = snap.budgetItems.length > 0
  const file = (name: 'proposal.docx'|'budget.xlsx'|'all.zip') => planningApi.exportUrl(snap.projectId, name)
  const current = snap.artifacts.filter(a => !a.stale)
  return <div className="sp-files">
    <div className="sp-line"><h4>交付成果</h4>
      {(hasProposal || budget) && <a className="sp-link" href={file('all.zip')} download><Download size={14} />方案和预算（ZIP）{suffix}</a>}
    </div>
    {draftReason && (hasProposal || budget) && <p className="sp-warn">{draftReason}，导出的方案和预算仅供核对。下载后仍需完成交付确认。</p>}
    <ul className="sp-exports">
      {current.map(a => <ArtifactFile key={a.artifactId} artifact={a} ctx={ctx} />)}
      <li><FileText /><span><b>研学方案</b><small>Word · 第 {snap.revision} 版 · {!hasProposal ? '暂无正文' : incomplete ? '部分模块缺失或待核对' : '按当前正文导出'}</small></span>
        {hasProposal && <><button className="sp-link" type="button" onClick={() => ctx.goto('proposal')}>查看正文</button><a className="sp-link" href={file('proposal.docx')} download>Word{suffix}</a></>}</li>
      <li><Sheet /><span><b>成本预算表</b><small>Excel · 第 {snap.revision} 版 · {!budget ? '预算表为空' : snap.budget.unpricedCount ? `${snap.budget.unpricedCount} 项未核算` : '按当前数据导出'}</small></span>
        {budget && <><button className="sp-link" type="button" onClick={() => ctx.goto('resources')}>查看预算</button><a className="sp-link" href={file('budget.xlsx')} download>Excel{suffix}</a><a className="sp-link" href={planningApi.budgetCsvUrl(snap.projectId)} download>CSV{suffix}</a></>}</li>
      {([['student_handbook','学生手册'],['teacher_handbook','教师带队手册']] as const).map(([type,label]) =>
        !current.some(a => a.type === type) && <li key={type}><BookOpen /><span><b>{label}</b><small>暂无已登记的当前版本</small></span>
          <button className="sp-link" type="button" onClick={() => ctx.goto('handbook')}>查看手册</button></li>)}
    </ul>
    <small>ZIP 只含可导出的方案、预算表及说明，不是完整交付包。手册和演示文稿请单独下载；外部文件请打开核对。</small>
  </div>
}

/** M1 交付文件包：模板清单 + 单份 Word + 整包 ZIP。开关关闭时不渲染入口（服务端 503）。 */
function DeliveryFiles({ ctx }: { ctx: StudioCtx }) {
  const { snap } = ctx
  const [templates, setTemplates] = useState<DeliveryTemplateView[] | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  useEffect(() => {
    if (snap.deliveryPack === false) return
    let cancelled = false
    planningApi.deliveryTemplates(snap.projectId)
      .then(res => { if (!cancelled) setTemplates(res.templates) })
      .catch(err => { if (!cancelled) setLoadError(errText(err)) })
    return () => { cancelled = true }
  }, [snap.projectId])
  if (snap.deliveryPack === false) return null

  const groups: { label: string; items: DeliveryTemplateView[] }[] = [
    { label: '家长版', items: (templates ?? []).filter(t => t.role === 'parent') },
    { label: '带队教师版', items: (templates ?? []).filter(t => t.role !== 'parent') },
  ]
  return <div className="sp-files sp-delivery-pack">
    <div className="sp-line"><h4>交付文件包</h4>
      <a className="sp-link" href={planningApi.deliveryPackUrl(snap.projectId)} download><Download size={14} />整包下载（ZIP）</a>
    </div>
    {loadError && <p className="sp-warn">{loadError}</p>}
    {!templates && !loadError && <p className="sp-muted">正在加载模板清单…</p>}
    {groups.map(group => <div key={group.label}>
      <small className="sp-muted">{group.label}</small>
      <ul className="sp-exports">
        {group.items.map(t => <li key={t.code}>
          <FileText />
          <span><b>{t.name}</b><small>{t.scenario}{t.missingFields.length > 0 ? ` · 待补充 ${t.missingFields.length} 项` : ''}</small></span>
          <a className="sp-link" href={planningApi.deliveryTemplateUrl(snap.projectId, t.code)} download>Word</a>
        </li>)}
      </ul>
    </div>)}
    <small>家长版材料不含内部成本、供应商名称与教师内部备注；点名表等为空白可打印模板，学生名单导入后续迭代开放。</small>
  </div>
}

function ArtifactFile({ artifact: a, ctx }: { artifact: Artifact; ctx: StudioCtx }) {
  const [open, toggle] = useState(false)
  const url = a.url && /^(\/[^/\\]|https?:\/\/)/i.test(a.url) ? a.url : null
  const deck = isStageDeck(url)
  const format = url?.split(/[?#]/)[0]?.match(/\.(pdf|pptx?|docx?|xlsx?|csv|zip)$/i)?.[1].toUpperCase()
  return <li>{deck ? <Presentation /> : <FileText />}
    <span><b>{a.title}</b><small>{ARTIFACT_LABEL[a.type]}{format && ' ' + format} · 第 {a.version} 版 · {!url ? '已登记，无文件链接' : a.reviewStatus === 'approved' ? '已生成 · 已审核' : '已生成草稿 · 待确认'}</small></span>
    {url && <>
      {deck && <button type="button" className="sp-link" aria-expanded={open} onClick={() => toggle(!open)}>{open ? '收起' : '预览'}</button>}
      <a className="sp-link" href={url} target="_blank" rel="noopener noreferrer"><ExternalLink size={13} />{format === 'PDF' ? '预览' : '打开'}</a>
      <a className="sp-link" href={url} download target="_blank" rel="noopener noreferrer">下载</a>
    </>}
    {open && deck && <div className="sp-file-preview"><DeckStage ctx={ctx} artifact={a} close={() => toggle(false)} /></div>}
  </li>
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
