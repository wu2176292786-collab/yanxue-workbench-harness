/**
 * 04 研学方案：现行 12 模块课程方案的分模块编辑。
 *
 * 正文存在策划数据里：研学 Agent 在对话里逐模块写入，用户可以在这里直接改。
 * 「重写 / 扩写 / 精简」只是把请求填进对话输入框，由用户决定发不发——这个页面自己不调用模型。
 * 用户改过的模块 Agent 不能不经同意就覆盖；上游数据变了，只有相关模块被标成过期。
 * 分模块编辑和精修的交互参考了同事的 YanxueAgent（已获授权）。
 */
import { Suggestions } from './Suggestions.tsx'
import { moduleIssues } from '../suggestions.ts'
import { useEffect, useRef, useState } from 'react'
import { ChevronDown, ChevronRight, Download, Pencil, Sparkles } from 'lucide-react'
import { planningApi, type ProposalModule } from '../api.ts'
import { ARTIFACT_LABEL, exportDraftReason, timeAgo } from '../format.ts'
import { Markdown } from '../markdown.tsx'
import { Chip, SectionHead } from '../parts.tsx'
import type { StudioCtx } from '../Studio.tsx'
import { resolveDeckFeedback, type DeckFeedbackRequest, type DeckFeedbackResult } from '../deck-feedback.ts'
import { LIVE_SHOWCASE_PAGE_LIMIT, SCHOOL_PAGE_GUIDE, proposalDeckRequest } from '../proposal-deck.ts'
import { currentProposalDeck } from '../deck-entry.ts'
import { ArtifactRow } from './Artifacts.tsx'

type Refine = 'rewrite' | 'expand' | 'condense'
const REFINE: Record<Refine, { label: string; ask: string }> = {
  rewrite: { label: '重写', ask: '重新组织语言和结构，写得更专业、更可落地' },
  expand: { label: '扩写', ask: '补充执行细节和操作标准，篇幅增加四成左右' },
  condense: { label: '精简', ask: '保留关键表格和要点，去掉冗余表述，篇幅压缩三分之一左右' },
}

export function ProposalStage({ ctx }: { ctx: StudioCtx }) {
  const { snap } = ctx
  const [open, setOpen] = useState<Set<string>>(new Set())
  const [editing, setEditing] = useState<string | null>(null)
  const written = snap.proposal.filter(m => m.section)
  const absent = snap.proposal.filter(m => !m.section)
  const stale = written.filter(m => m.section!.stale)
  const files = snap.artifacts.filter(a => a.type === 'proposal').sort((a, b) => b.version - a.version)
  const [waitingForDeck, setWaitingForDeck] = useState<{ project: string; before: Set<string>; at: number } | null>(null)
  const current = currentProposalDeck(files)
  const history = files.filter(a => a !== current)
  const entry = useRef<HTMLDivElement>(null)
  const [feedback, setFeedback] = useState<DeckFeedbackRequest | null>(null)
  const [feedbackResult, setFeedbackResult] = useState<(DeckFeedbackResult & { project: string }) | null>(null)
  useEffect(() => {
    const match = resolveDeckFeedback(snap.projectId, snap.artifacts, feedback)
    if (match) { setFeedbackResult({ ...match, project: snap.projectId }); setFeedback(null) }
  }, [feedback, snap.projectId, snap.artifacts])
  const returned = feedbackResult?.project === snap.projectId ? feedbackResult : null
  useEffect(() => {
    if (!waitingForDeck || waitingForDeck.project !== snap.projectId || Date.now() - waitingForDeck.at > 10 * 60_000) return
    if (current?.createdBy === 'agent' && !waitingForDeck.before.has(current.artifactId) &&
        current.url?.startsWith('/study-deck/files/proposal-source-')) {
      entry.current?.scrollIntoView?.({ block: 'start' })
      setWaitingForDeck(null)
    }
  }, [snap.projectId, current, waitingForDeck])
  const askDeck = (edition: 'full' | 'brief') => {
    setWaitingForDeck({ project: snap.projectId, before: new Set(files.map(a => a.artifactId)), at: Date.now() })
    ctx.askAgent(proposalDeckRequest(snap.projectId, snap.revision, edition))
  }
  const draftReason = exportDraftReason(snap)
  const suffix = draftReason ? ' 草案' : ''
  const upstream = snap.stages.filter(s => ['requirements', 'curriculum', 'resources'].includes(s.key) && s.status !== 'done')
  const toggle = (key: string) => setOpen(prev => { const next = new Set(prev); if (next.has(key)) next.delete(key); else next.add(key); return next })

  const base = `策划工作台里项目 ${snap.projectId}（第 ${snap.revision} 版）`
  const rules = '人数、日期、金额、地点必须和策划数据一致；没有点名的场馆写「研学场馆（待确认）」，不要编造名称；数据里没有的信息写待确认。'
  const askWrite = (modules: ProposalModule[]) => ctx.askAgent(`请为${base}撰写研学方案的这些模块：${modules.map(m => m.title).join('、')}。先读取策划数据，按 12 模块课程方案规范写，分几次写入策划工作台。${rules}`)
  const askRefine = (module: ProposalModule, mode: Refine) => ctx.askAgent(`请修改${base}研学方案的「${module.title}」：${REFINE[mode].ask}。先读出这个模块的原文，在原文基础上改，只改这一个模块。${rules}`)
  const askCustom = (module: ProposalModule) => ctx.askAgent(`请按我的要求修改${base}研学方案的「${module.title}」，只改这一个模块，其他事实保持不变。我的要求是：`)

  const row = (a: typeof files[number]) => <ArtifactRow key={JSON.stringify([snap.projectId, a.artifactId, a.url])}
    artifact={a} ctx={ctx} entry={a === current} returnPage={a.artifactId === returned?.artifactId ? returned?.page : undefined}
    closePrevious={a.artifactId === returned?.source} onFeedback={setFeedback} />

  return <section>
    <Suggestions ctx={ctx} kind="proposal" />
    <SectionHead title="研学方案" sub={`现行 12 模块课程方案。已写 ${written.length} / 12${stale.length ? `，其中 ${stale.length} 个需要核对` : ''}。`}
      right={<div className="sp-row-actions">
        {written.length > 0 && <a className="sp-btn small" href={planningApi.exportUrl(snap.projectId, 'proposal.docx')} download title={draftReason || '导出 Word'}><Download size={13} />Word{suffix}</a>}
        {written.length > 0 && <a className="sp-btn small" href={planningApi.exportUrl(snap.projectId, 'proposal.md')} download title={draftReason || '导出 Markdown'}><Download size={13} />Markdown{suffix}</a>}
      </div>} />

    {current && <div className="sp-card" ref={entry} role="region" aria-label="当前方案 PPT">{row(current)}</div>}

    {!snap.persisted && <div className="sp-callout warn">还没有保存任何策划数据。先完成需求和课程行程，再来写方案。</div>}
    {snap.persisted && upstream.length > 0 && <div className="sp-callout">上游还有没确认的阶段：{upstream.map(s => s.label).join('、')}。现在写的是草案，上游改动后相关模块会被标成需要核对。</div>}
    {snap.persisted && absent.length > 0 && <div className="sp-callout">
      <span>{written.length === 0 ? '方案还没有开始写。' : `还有 ${absent.length} 个模块没写。`}撰写会消耗积分，所以不会自动开始。</span>
      <button type="button" className="sp-btn small" title="把请求填进对话输入框，由你确认后发送" onClick={() => askWrite(absent)}><Sparkles size={13} />{written.length === 0 ? '请 Agent 撰写方案' : '请 Agent 写完剩下的'}</button>
    </div>}
    {stale.length > 0 && <div className="sp-callout warn">
      <span>{stale.map(m => m.title).join('、')}依据的数据已经改了，内容需要核对。</span>
      <button type="button" className="sp-btn small" onClick={() => askWrite(stale)}><Sparkles size={13} />请 Agent 按新数据重写</button>
    </div>}

    <div className="sp-modules">
      {snap.proposal.map(module => editing === module.key
        ? <SectionEditor key={module.key} module={module} ctx={ctx} onClose={() => setEditing(null)} />
        : <ModuleCard key={module.key} module={module} ctx={ctx} expanded={open.has(module.key)} onToggle={() => toggle(module.key)}
            onEdit={() => setEditing(module.key)} onWrite={() => askWrite([module])} onRefine={mode => askRefine(module, mode)} onCustom={() => askCustom(module)} />)}
    </div>

    <div className="sp-card">
      <h4>制作方案演示文稿</h4>
      <p className="sp-muted">校方汇报稿{SCHOOL_PAGE_GUIDE}。另存为横版，不覆盖原稿。放映版最多 {LIVE_SHOWCASE_PAGE_LIMIT} 页。全稿含内部成本和联络信息，请勿直接转发。</p>
      <div className="sp-row-actions">
        <button type="button" className="sp-btn primary" disabled={!snap.persisted || ctx.busy}
          onClick={() => askDeck('brief')}>校方汇报精简版</button>
        <button type="button" className="sp-btn" disabled={!snap.persisted || ctx.busy}
          onClick={() => askDeck('full')}>内部方案全稿</button>
      </div>
    </div>
    {history.length > 0 && <div className="sp-card">
      <h4>{current ? '其他方案文件' : ARTIFACT_LABEL.proposal + '文件'} <small>在对话里整份生成后登记的文件</small></h4>
      {history.map(row)}
    </div>}
  </section>
}

function ModuleCard({ module, ctx, expanded, onToggle, onEdit, onWrite, onRefine, onCustom }: {
  module: ProposalModule; ctx: StudioCtx; expanded: boolean
  onToggle: () => void; onEdit: () => void; onWrite: () => void; onRefine: (mode: Refine) => void; onCustom: () => void
}) {
  const section = module.section
  const issues = moduleIssues(ctx.snap.review, module.title)
  const notes = issues.length > 0 && <details className="sp-callout">
    <summary>本节审查意见 · {issues.length} 条{ctx.snap.review?.stale ? '（依据的数据已修改，请重新审查）' : ''}</summary>
    {issues.map((issue,i) => <p key={i}><b>{issue.dimension} · {issue.location}</b><br/>{issue.problem}{issue.fix && <><br/>建议：{issue.fix}</>}</p>)}
  </details>
  if (!section) {
    return <div className="sp-module empty">{notes}
      <div className="sp-module-head">
        <b>{module.title}</b><Chip tone="gray">未撰写</Chip><span className="sp-grow" />
        <button type="button" className="sp-btn small" disabled={!ctx.snap.persisted} onClick={onEdit}><Pencil size={12} />自己写</button>
        <button type="button" className="sp-btn small" disabled={!ctx.snap.persisted} onClick={onWrite}><Sparkles size={12} />请 Agent 写</button>
      </div>
    </div>
  }
  return <div className={`sp-module${section.stale ? ' stale' : ''}`}>
    <div className="sp-module-head">
      <button type="button" className="sp-module-toggle" aria-expanded={expanded} onClick={onToggle}>
        {expanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />}<b>{module.title}</b>
      </button>
      {section.stale ? <Chip tone="orange">需要核对</Chip> : <Chip tone="green">与当前数据一致</Chip>}
      <Chip tone={section.source === 'user' ? 'blue' : 'gray'} title={section.source === 'user' ? '你亲手改过，Agent 覆盖前会征求你同意' : undefined}>{section.source === 'user' ? '已人工修改' : 'Agent 撰写'}</Chip>
      <small>{section.content.length} 字 · {timeAgo(section.updatedAt)}</small>
    </div>
    {notes}
    {section.stale && <div className="sp-module-stale">
      <span>{section.staleReason}。请核对这一模块的内容。</span>
      <button type="button" className="sp-btn small" disabled={ctx.busy} title="我核对过了，这一模块不用改" onClick={() => void ctx.patch({ proposal: { keep: [module.key] } })}>内容仍然适用</button>
    </div>}
    {expanded
      ? <>{module.facts && <div className="sp-facts" aria-label="由策划数据自动生成">
          <small>以下由策划数据自动生成，改数据就会跟着变</small>
          <Markdown source={module.facts} />
        </div>}<Markdown source={section.content} /></>
      : <p className="sp-module-excerpt" onClick={onToggle}>{section.content.replace(/[#*|>`-]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 110)}…</p>}
    <div className="sp-module-actions">
      <button type="button" className="sp-btn small" onClick={onEdit}><Pencil size={12} />编辑</button>
      <span className="sp-muted">请 Agent：</span>
      {(Object.keys(REFINE) as Refine[]).map(mode => <button key={mode} type="button" className="sp-btn small" onClick={() => onRefine(mode)}>{REFINE[mode].label}</button>)}
      <button type="button" className="sp-btn small" onClick={onCustom}>按我的要求改</button>
    </div>
  </div>
}

function SectionEditor({ module, ctx, onClose }: { module: ProposalModule; ctx: StudioCtx; onClose: () => void }) {
  const original = module.section?.content ?? ''
  const [text, setText] = useState(original)
  const [preview, setPreview] = useState(false)
  const dirty = text.trim() !== original.trim()
  const save = async () => {
    if (!dirty) { onClose(); return }
    if (text.trim() === '' && !window.confirm(`清空「${module.title}」？这个模块会变回未撰写。`)) return
    // 保存失败（比如 Agent 刚改过）时编辑器不关，内容还在。
    if (await ctx.patch({ proposal: { sections: { [module.key]: text } } })) onClose()
  }
  const cancel = () => { if (!dirty || window.confirm('放弃没保存的修改？')) onClose() }
  return <div className="sp-module editing">
    <div className="sp-module-head">
      <b>{module.title}</b><Chip tone="blue">编辑中</Chip><span className="sp-grow" />
      <button type="button" className="sp-btn small" aria-pressed={preview} onClick={() => setPreview(v => !v)}>{preview ? '继续编辑' : '预览'}</button>
    </div>
    {module.facts && <details className="sp-facts">
      <summary>这个模块的人数、表格等由策划数据自动生成，正文里不用再写（点开查看）</summary>
      <Markdown source={module.facts} />
    </details>}
    {preview
      ? <Markdown source={text || '（空）'} />
      : <textarea className="sp-input sp-editor" value={text} maxLength={20000} autoFocus aria-label={`${module.title}正文`} onChange={e => setText(e.target.value)}
          placeholder={module.facts ? '写这个模块的说明文字，不用重复模块标题。\n人数、日期、行程表、预算表会由策划数据自动放在正文前面，不用再写。' : '用 Markdown 写正文，不用重复模块标题。\n表格示例：\n| 时间 | 地点 | 活动 |\n|---|---|---|\n| 09:00 | 研学场馆（待确认） | 探究课 |'} />}
    <div className="sp-form-actions">
      <small>{text.length} / 20000 字 · 支持 Markdown（标题、列表、表格、加粗）</small><span className="sp-grow" />
      <button type="button" className="sp-btn" onClick={cancel}>取消</button>
      <button type="button" className="sp-btn primary" disabled={ctx.busy || !dirty} onClick={() => void save()}>{ctx.busy ? '保存中…' : '保存'}</button>
    </div>
  </div>
}
