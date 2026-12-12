/** Current-task inspector: shows the business detail of the call or design output in focus. */
import { memo, useEffect, useState } from 'react'
import { IMAGE_TOOLS, ratioOf, specLabel, toolMeta, type MaterialInfo, type StageId } from '../shared/catalog.ts'
import type { CallRecord, ExecutionState } from '../shared/types.ts'
import { GatewayErrorText } from './GatewayError.tsx'
import { StatusGlyph, Tile } from './icons.tsx'
import { STAGE_LABEL } from './graph.ts'
import type { ProjectInfo } from './data.ts'
import { currentFinishedVersions, approvalText, formatClock, formatDuration, STAGE_STATUS_TEXT, TASK_STATE_TEXT, type Artifact, type QualityResult, type Stage } from './model.ts'

export type Focus = { kind: 'call'; callId: string } | { kind: 'artifact'; id: string } | { kind: 'qa' } | { kind: 'stage'; id: StageId } | null

export interface InspectorProps {
  focus: Focus
  exec: ExecutionState | null | undefined
  artifacts: Artifact[]
  urls: Record<string, string>
  quality: Record<string, QualityResult>
  catalog: Record<string, MaterialInfo>
  project: ProjectInfo | null
  expectedRatio: (a: Artifact) => number | null
  onFocusArtifact: (id: string) => void
  /** Stage detail rows open individual calls. */
  onFocusCall?: (callId: string) => void
  /** Derived stages, for the stage detail view. */
  stages?: Stage[]
}

const nameOf = (catalog: Record<string, MaterialInfo>, id: string | null) => id ? catalog[id]?.name ?? id : '未归类设计稿'

export const CurrentTaskInspector = memo((p: InspectorProps) => {
  const f = p.focus
  const call = f?.kind === 'call' ? p.exec?.calls.find(c => c.callId === f.callId) : undefined
  const artifact = f?.kind === 'artifact' ? p.artifacts.find(a => a.id === f.id) : undefined
  let title = '当前执行任务'
  let body: React.ReactNode = <div className="xc-empty"><span>Agent 开始调用工具后，这里会显示正在处理的业务细节。</span></div>
  if (f?.kind === 'qa') { title = '质量检查'; body = <QualityInspection {...p} /> }
  else if (f?.kind === 'stage') { title = `${STAGE_LABEL[f.id]} · 阶段详情`; body = <StageDetail id={f.id} {...p} /> }
  else if (artifact) { title = `设计成果 · ${nameOf(p.catalog, artifact.materialId)}`; body = <ArtifactDetail artifact={artifact} {...p} /> }
  else if (call) {
    title = `${toolMeta(call.name).label}${call.status === 'running' ? ' · 执行中' : ''}`
    body = IMAGE_TOOLS.has(call.name) || call.name === 'study_generate_designs' ? <GenerationCall call={call} {...p} />
      : call.name === 'study_confirm_plan' || call.name === 'study_create_project' || call.name === 'study_get_project' ? <PlanDetail call={call} {...p} />
      : call.name === 'study_fill_template' ? <TemplateDetail call={call} />
      : <CallSummary call={call} />
  }
  const meta = call ? toolMeta(call.name) : artifact ? toolMeta('generate_image') : { icon: 'scan', hue: ['#ffcf5a', '#f5a524'] as [string, string] }
  return <section className="xc-card xc-inspector" aria-label="当前执行任务">
    <div className="xc-row"><Tile icon={meta.icon} hue={meta.hue} /><h3 className="xc-h xc-grow">{title}</h3>
      {call && <span className="xc-pill" data-s={call.status}><StatusGlyph status={call.status} />{call.status === 'awaiting_approval' ? '等待审批' : call.status === 'running' ? '执行中' : formatDuration(call.endedAt ? call.endedAt - call.startedAt : null)}</span>}
    </div>
    {body}
  </section>
})

function CallSummary({ call }: { call: CallRecord }) {
  return <dl className="xc-kv">
    <dt>工具</dt><dd className="xc-mono">{call.name}</dd>
    <dt>时间</dt><dd>{formatClock(call.startedAt)} → {formatClock(call.endedAt)}</dd>
    <dt>输入</dt><dd>{call.input || '—'}</dd>
    <dt>输出</dt><dd>{call.output ?? '—'}</dd>
    {call.approval && <><dt>审批</dt><dd>{call.approval.reason} · {approvalText(call.approval.outcome)}</dd></>}
    {call.error && <><dt>错误</dt><dd><GatewayErrorText error={call.error} block /></dd></>}
  </dl>
}

/** One stage opened from the canvas: status, human decisions, and its call list. */
function StageDetail({ id, stages, exec, catalog, artifacts, onFocusCall, onFocusArtifact }: InspectorProps & { id: StageId }) {
  const st = stages?.find(s => s.id === id)
  if (!st) return <div className="xc-empty"><span>这个阶段还没有执行记录。</span></div>
  const decisions = exec?.decisions
  const calls = st.calls
  const names = [...new Set(calls.map(c => c.name))]
  return <>
    <dl className="xc-kv">
      <dt>状态</dt><dd><span className="xc-pill" data-s={st.status === 'done' ? 'done' : st.status === 'failed' ? 'failed' : st.status}>{STAGE_STATUS_TEXT[st.status]}</span></dd>
      {st.note && <><dt>结果</dt><dd>{st.note}</dd></>}
      {id === 'parse' && decisions?.planConfirmedAt && <><dt>物料清单</dt><dd>你已于 {formatClock(decisions.planConfirmedAt)} 确认</dd></>}
      {id === 'generate' && decisions?.keyVisual && <><dt>主视觉</dt><dd>你已于 {formatClock(decisions.keyVisual.at)} 选定 <span className="xc-mono">{decisions.keyVisual.taskId}</span></dd></>}
      {id === 'review' && decisions?.review && <><dt>审核决定</dt><dd>{decisions.review.decision === 'approve' ? `已通过 · ${formatClock(decisions.review.at)}` : `已退回${decisions.review.comment ? `：${decisions.review.comment}` : ''}`}</dd></>}
    </dl>
    {names.length > 0 && <>
      <h5 style={{ margin: '10px 0 6px', fontSize: 11.5, color: 'var(--xc-ink-2)' }}>这个阶段的调用（{calls.length} 次）</h5>
      <div className="xc-subtabs">{names.map(name => {
        const mine = calls.filter(c => c.name === name)
        const last = mine.at(-1)!
        const meta = toolMeta(name)
        const retries = mine.filter(c => c.retryOf).length
        return <button key={name} type="button" className="xc-chip" title={`内部工具名：${name}`}
          onClick={() => onFocusCall?.(last.callId)}>
          {meta.label}{mine.length > 1 ? ` ×${mine.length}` : ''}{retries ? `（重试 ${retries}）` : ''} · {last.status === 'succeeded' ? '完成' : last.status === 'failed' ? '失败' : last.status === 'running' ? '执行中' : last.status === 'awaiting_approval' ? '待审批' : last.status === 'denied' ? '已拒绝' : '已中断'}
        </button>
      })}</div>
    </>}
    {id === 'generate' && artifacts.length > 0 && (() => {
      const own = new Set(calls.map(c => c.callId))
      const mine = artifacts.filter(a => own.has(a.callId))
      return mine.length > 0 && <>
        <h5 style={{ margin: '10px 0 6px', fontSize: 11.5, color: 'var(--xc-ink-2)' }}>这个阶段的产出（{mine.length} 张）</h5>
        <div className="xc-subtabs">{mine.map(a => <button key={a.id} type="button" className="xc-chip" onClick={() => onFocusArtifact(a.id)}>{nameOf(catalog, a.materialId)} · {TASK_STATE_TEXT[a.state] ?? a.state}</button>)}</div>
      </>
    })()}
    {!calls.length && <div className="xc-empty"><span>这个阶段还没有任何工具调用。</span></div>}
  </>
}

function PlanDetail({ call, project, catalog }: { call: CallRecord } & InspectorProps) {
  const f = project?.facts ?? {}
  const facts: [string, unknown][] = [['项目', f.name], ['学校', f.school], ['日期', f.activityDate], ['地点', f.location], ['对象', f.audience], ['人数', f.headcount]]
  return <>
    {project && <dl className="xc-kv">{facts.map(([k, v]) => <Pair key={k} k={k} v={v == null || v === '' ? '未提供' : String(v)} />)}</dl>}
    {project && <div className="xc-subtabs">{project.materials.map((m, i) => <span key={i} className="xc-pill">{nameOf(catalog, m.materialId)} × {m.quantity}</span>)}
      {!project.materials.length && <span className="xc-pill" data-s="waiting">物料清单为空</span>}</div>}
    <CallSummary call={call} />
  </>
}

function TemplateDetail({ call }: { call: CallRecord }) {
  return <>
    <dl className="xc-kv"><dt>模板</dt><dd className="xc-mono">{call.refs.templateId ?? '—'}</dd><dt>时间</dt><dd>{formatClock(call.startedAt)} · {formatDuration(call.endedAt ? call.endedAt - call.startedAt : null)}</dd></dl>
    <div className="xc-prompt" style={{ gridTemplateColumns: 'minmax(0,1fr)' }}><div><h5>模板展开的提示词包</h5><p>{call.output ?? '—'}</p></div></div>
    {call.error && <GatewayErrorText error={call.error} block />}
  </>
}

function Pair({ k, v }: { k: string; v: string }) { return <><dt>{k}</dt><dd>{v}</dd></> }

function GenerationCall({ call, artifacts, catalog, onFocusArtifact }: { call: CallRecord } & InspectorProps) {
  const mine = artifacts.filter(a => a.callId === call.callId)
  return <>
    <dl className="xc-kv">
      <dt>工具</dt><dd className="xc-mono">{call.name}</dd>
      {call.roles.includes('key_visual') && <><dt>用途</dt><dd>主视觉候选</dd></>}
      <dt>生图服务</dt><dd>{call.provider ?? '使用默认渠道'}{mine[0]?.model ? ` / ${mine[0].model}` : ''}</dd>
      {Object.keys(call.refs).length > 0 && <><dt>参数</dt><dd className="xc-mono">{Object.entries(call.refs).map(([k, v]) => `${k}=${v}`).join(' · ')}</dd></>}
      {call.approval && <><dt>费用审批</dt><dd>{call.approval.reason} · {approvalText(call.approval.outcome)}</dd></>}
      <dt>时间</dt><dd>{formatClock(call.startedAt)} → {formatClock(call.endedAt)}</dd>
      {call.error && <><dt>失败原因</dt><dd><GatewayErrorText error={call.error} block /></dd></>}
      {call.retryOf && <><dt>重试自</dt><dd className="xc-mono">{call.retryOf}</dd></>}
    </dl>
    {call.status === 'running' && !mine.length && <div className="xc-notice">生图模型正在出图，结果返回后会出现在这里。</div>}
    {call.status === 'awaiting_approval' && <div className="xc-notice">等待你在对话里批准，批准后才会调用生图服务。</div>}
    {call.prompts.length > 0 && !mine.length && <div className="xc-prompt" style={{ gridTemplateColumns: 'minmax(0,1fr)' }}>{call.prompts.map(p => <div key={p.taskId}><h5>提示词 {p.taskId.startsWith('#') ? p.taskId : ''}</h5><p>{p.prompt}</p></div>)}</div>}
    {mine.length > 0 && <div className="xc-subtabs">{mine.map(a => <button key={a.id} type="button" className="xc-chip" onClick={() => onFocusArtifact(a.id)}>{nameOf(catalog, a.materialId)} · {TASK_STATE_TEXT[a.state] ?? a.state}</button>)}</div>}
  </>
}

function ArtifactDetail({ artifact: a, urls, catalog, exec, expectedRatio }: { artifact: Artifact } & InspectorProps) {
  const img = urls[a.id]
  const ratio = a.width && a.height ? a.width / a.height : expectedRatio(a) ?? ratioOf(a.materialId ? catalog[a.materialId] : undefined) ?? 0.75
  const call = exec?.calls.find(c => c.callId === a.callId)
  const template = a.source === 'attachment' ? [...(exec?.calls ?? [])].filter(c => c.name === 'study_fill_template' && c.status === 'succeeded' && c.startedAt <= a.createdAt).at(-1) : undefined
  const t = a.task
  return <>
    <div className="xc-insp-grid">
      <div className="xc-preview" style={{ '--r': String(ratio) } as React.CSSProperties}>
        {img ? <img src={img} alt={`${nameOf(catalog, a.materialId)}设计稿`} /> : <span className="xc-muted" style={{ fontSize: 12 }}>{TASK_STATE_TEXT[a.state] ?? a.state}</span>}
      </div>
      <dl className="xc-kv" style={{ alignContent: 'start' }}>
        <dt>物料</dt><dd>{nameOf(catalog, a.materialId)}{a.materialId ? ` · ${specLabel(catalog[a.materialId])}` : ''}{a.materialBy === 'prompt' ? '（按提示词归类）' : a.materialBy === 'aspect' ? '（按请求画幅归类）' : a.materialBy === 'template' ? '（来自模板）' : ''}{exec?.decisions.keyVisual?.taskId === a.id ? ' · 已选定为主视觉' : ''}</dd>
        <dt>状态</dt><dd><span className="xc-pill" data-s={a.state === 'succeeded' ? 'done' : a.state === 'failed' ? 'failed' : 'running'}>{TASK_STATE_TEXT[a.state] ?? a.state}</span></dd>
        <dt>生图模型</dt><dd>{a.provider ?? '—'}{a.model ? ` / ${a.model}` : ''}{t?.providerNote ? <div className="xc-muted xc-mono" style={{ marginTop: 2 }}>{t.providerNote}</div> : null}</dd>
        <dt>尺寸</dt><dd>{a.width ? `${a.width} × ${a.height} px` : '—'}{a.attachment ? ` · ${(a.attachment.bytes / 1024).toFixed(0)} KB` : ''}</dd>
        <dt>参考图</dt><dd>{t ? (t.referenceCount ? `${t.referenceCount} 张` : '未使用参考图') : call?.name === 'edit_image' ? '按参考图修改' : '未使用参考图'}</dd>
        {t?.theme && <><dt>任务书</dt><dd>{t.theme}</dd></>}
        {a.attachment?.savedTo && <><dt>工作区文件</dt><dd className="xc-mono">{a.attachment.savedTo}</dd></>}
        <dt>生成时间</dt><dd>{formatClock(a.createdAt)}{call?.endedAt ? ` · 用时 ${formatDuration(call.endedAt - call.startedAt)}` : ''}</dd>
        {t?.error && <><dt>失败原因</dt><dd><GatewayErrorText error={t.error} block /></dd></>}
        {t?.retry && <><dt>重试记录</dt><dd className="xc-mono">{t.retry}</dd></>}
        <dt>来源调用</dt><dd className="xc-mono">{call ? `${call.name} · ${call.callId}` : a.callId}</dd>
      </dl>
    </div>
    <PromptComparison artifact={a} templateOutput={template?.output ?? null} />
  </>
}

/**
 * The prompt the Agent wrote next to what was actually sent: the study Material Prompt Engine's
 * output for backend tasks, or the template package the Agent expanded before calling an image tool.
 */
export function PromptComparison({ artifact: a, templateOutput }: { artifact: Artifact; templateOutput: string | null }) {
  const t = a.task
  const left = t ? { title: 'Agent 撰写的提示词', text: t.userPrompt ?? a.prompt } : { title: '模板展开的提示词包（study_fill_template）', text: templateOutput }
  const right = t ? { title: '提示词引擎优化后（实际发送）', text: t.assembledPrompt } : { title: '实际发给生图模型的提示词', text: a.prompt }
  return <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
    <div className="xc-prompt">
      <div><h5>{left.title}</h5><p>{left.text ?? (t ? '—' : '这张图生成前没有展开模板，提示词由 Agent 直接撰写')}</p></div>
      <div><h5>{right.title}</h5><p>{right.text ?? '—'}</p></div>
    </div>
    {t && <div>
      <h5 style={{ margin: '0 0 6px', fontSize: 11.5, color: 'var(--xc-ink-2)' }}>修改依据：命中的专业设计规则{t.routingSummary ? ` · ${t.routingSummary}` : ''}</h5>
      <div className="xc-rules">{t.routingHits.length ? t.routingHits.map(h => <span key={h.id} className="xc-rule">{h.id}<small>{h.reasons.join('；') || h.kind}</small></span>) : <span className="xc-muted">没有命中规则</span>}</div>
    </div>}
    <ul className="xc-checks">
      {t ? <>
        <CheckRow ok={t.textMode === 'textless' ? true : null} label="构图与留白" detail={t.textMode === 'textless' ? 'AI 只生成无文字画面，业务文字由确定性排版层叠加' : `文字模式：${t.textMode ?? '未知'}`} by="研学后端" />
        <CheckRow ok={t.size ? true : null} label="模型适配" detail={t.size ? `按物料尺寸生成 ${t.size.width}×${t.size.height} px · ${t.effectMode ?? ''}` : '未返回尺寸'} by="研学后端" />
        <CheckRow ok={t.moderation === 'pass' ? true : t.moderation ? false : null} label="内容审核" detail={t.moderation ? `结果：${t.moderation}` : '未检查'} by="研学后端" />
      </> : <>
        <CheckRow ok={templateOutput ? true : null} label="物料设计规则" detail={templateOutput ? '已按模板展开（含画幅、安全区、负面词）' : '未检查：没有使用模板'} by="模板中心" />
        <CheckRow ok={null} label="确定性校验" detail="未检查：图片生成插件不做文字与版式校验" by="" />
      </>}
    </ul>
  </div>
}

function CheckRow({ ok, label, detail, by }: { ok: boolean | null; label: string; detail: string; by: string }) {
  const s = ok === null ? '' : ok ? 'done' : 'failed'
  return <li><span className="xc-dot" data-s={s}><StatusGlyph status={s} /></span><span>{label}<small>{detail}</small></span><em className="xc-muted">{ok === null ? '未检查' : by}</em></li>
}

/** Per-design checks: what the browser actually verified, and what nobody checked. */
export function QualityInspection({ artifacts, urls, quality, catalog, onFocusArtifact, expectedRatio }: InspectorProps) {
  const done = currentFinishedVersions(artifacts.filter(a => a.state === 'succeeded'))
  const [pick, setPick] = useState<string | null>(null)
  useEffect(() => { if (!pick && done[0]) setPick(done[0].id) }, [pick, done])
  if (!done.length) return <div className="xc-empty"><span>还没有完成的设计稿可以检查。</span></div>
  const a = done.find(x => x.id === pick) ?? done[0]!
  const q = quality[a.id]
  const expected = expectedRatio(a)
  const defects = q ? [
    q.fileOk === false && '图片无法解码',
    q.pdfOk === false && '印刷 PDF 无法下载',
    q.ratioOk === false && `画面比例与要求不符（实际 ${q.width}×${q.height}，要求 ${expected?.toFixed(3)}:1）`,
  ].filter(Boolean) as string[] : []
  const advice = q?.ratioOk === false
    ? expected && expected >= 3
      // 目标比例 ≥3:1 时超出位图模型能力（上游压回约 2.4–2.9:1），重新生成无济于事。
      ? `注意：${expected.toFixed(2)}:1 属于超宽画幅，生图模型单次位图出不来，重新生成也会是这个结果；请让 Agent 按目标比例裁切底图或延展重排。`
      : `建议：回到对话让 Agent 按 ${expected ? `${expected.toFixed(2)}:1` : '物料比例'} 的正确画幅重新生成，或在成果展台点「重新生成」。`
    : '建议：在成果展台对该物料点「重新生成」。'
  return <>
    <div className="xc-subtabs">{done.map(x => <button key={x.id} type="button" className="xc-chip" aria-pressed={x.id === a.id} onClick={() => setPick(x.id)}>{nameOf(catalog, x.materialId)}</button>)}</div>
    <div className="xc-insp-grid">
      <button type="button" className="xc-preview" style={{ '--r': String(a.width && a.height ? a.width / a.height : 0.75), border: 0, padding: 0, cursor: 'pointer' } as React.CSSProperties} onClick={() => onFocusArtifact(a.id)} aria-label="查看生成详情">
        {urls[a.id] && <img src={urls[a.id]} alt={`${nameOf(catalog, a.materialId)}设计稿`} />}
      </button>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <ul className="xc-checks">
          <CheckRow ok={q?.fileOk ?? null} label="图片文件有效性" detail={q?.fileOk ? `可解码 · ${q.width}×${q.height}` : q?.fileOk === false ? '图片无法解码' : '检查中'} by="浏览器" />
          <CheckRow ok={q?.pdfOk ?? null} label="印刷文件" detail={a.task ? (q?.pdfOk ? '印刷 PDF 可下载' : q?.pdfOk === false ? '印刷 PDF 无法下载' : '检查中') : '未检查：这张图由生图插件直接生成，没有印刷文件'} by="浏览器" />
          <CheckRow ok={q?.ratioOk ?? null} label="画面尺寸及比例" detail={q?.ratioOk == null ? '未检查：没有可对照的要求比例' : `实际 ${q.width}×${q.height}，要求 ${expected?.toFixed(3)}:1`} by="浏览器" />
          <CheckRow ok={a.task?.moderation === 'pass' ? true : a.task?.moderation ? false : null} label="内容安全审核" detail={a.task?.moderation ? `结果：${a.task.moderation}` : '未检查'} by="研学后端" />
          <CheckRow ok={null} label="业务文字准确性" detail="未检查：没有接入文字识别" by="" />
          <CheckRow ok={null} label="排版安全区域" detail="未检查：没有接入出血与安全区检测" by="" />
          <CheckRow ok={null} label="主视觉一致性" detail="未检查：没有接入视觉相似度检测" by="" />
        </ul>
        {defects.length > 0
          ? <div className="xc-notice"><b>发现的问题</b><br />{defects.join('；')}<br />{advice}</div>
          : q && q.fileOk !== null && <span className="xc-muted" style={{ fontSize: 11.5 }}>已执行的自动检查没有发现问题；标为「未检查」的项目需要人工审核。</span>}
      </div>
    </div>
  </>
}
