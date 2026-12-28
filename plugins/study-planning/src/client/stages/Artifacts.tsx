/** 05 手册：分受众逐章编辑，文件由对话生成后登记。 */
import { useEffect, useState } from 'react'
import { Download, ExternalLink } from 'lucide-react'
import { planningApi, errText, PlanningApiError, type Audience, type Handbook, type Artifact } from '../api.ts'
import { ARTIFACT_LABEL, timeAgo } from '../format.ts'
import { Chip, EditForm, Empty, SectionHead } from '../parts.tsx'
import type { StudioCtx } from '../Studio.tsx'
import { deckFeedbackNote, type DeckFeedbackRequest } from '../deck-feedback.ts'
import { BookEntry } from '../BookEntry.tsx'
import { StudentA5 } from '../StudentA5.tsx'
import { DeckStage } from '../DeckStage.tsx'
import { isStageDeck } from '../deck-entry.ts'

const captions: Record<string, string> = {
  intro: '研学导读', packing: '行前准备', schedule: '活动日程', tasks: '探究任务', safety: '安全提示',
  evaluation: '评价与反馈', staffing: '岗位分工', rollcall: '集合点名', guidance: '带队指引', emergency: '应急安排',
}

function HandbookCard({ ctx, audience }: { ctx: StudioCtx; audience: Audience }) {
  const { projectId, revision } = ctx.snap
  const type = audience === 'student' ? 'student_handbook' : 'teacher_handbook'
  const label = ARTIFACT_LABEL[type] + (audience === 'student' ? ' · 分章版' : '')
  const [book, setBook] = useState<Handbook | null>(null)
  const [error, setError] = useState('')
  const [refresh, reload] = useState(0)
  const [draft, setDraft] = useState<{ key: string; value: string; revision: number } | null>(null)
  const [adding, setAdding] = useState(false)
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState('')
  useEffect(() => {
    let live = true
    setError('')
    planningApi.handbook(projectId, audience).then(b => {
      if (live) setBook(prev => !prev || b.revision >= prev.revision ? b : prev)
    }).catch(e => { if (live) setError(errText(e)) })
    return () => { live = false }
  }, [projectId, revision, audience, refresh])
  const list = ctx.snap.artifacts.filter(a => a.type === type).sort((a, b) => b.version - a.version)
  const busy = ctx.busy || saving
  const changed = draft && book && draft.revision !== book.revision
  const save = async (key: string, value: string, keep = false) => {
    if (!book || busy || changed) return
    if (!keep && !value.trim() && !window.confirm('确定删除这一章的正文吗？')) return
    setSaving(true); setNotice('')
    try {
      const next = await planningApi.saveHandbook(projectId, audience, {
        expectedRevision: draft?.revision ?? book.revision, chapters: keep ? {} : { [key]: value.trim() },
        ...(keep ? { keep: [key] } : {}),
      })
      setBook(next); setDraft(null); setNotice('已保存。')
      ctx.refreshSnapshot()
    } catch (e) {
      setNotice(errText(e))
      if (e instanceof PlanningApiError && e.status === 409) reload(n => n + 1)
    } finally { setSaving(false) }
  }
  return <div className="sp-card">
    <h4>{label} <small>{book && `第 ${book.version} 版 · ${book.ready ? '正文已齐' : '待补齐或核对'}`}</small></h4>
    {error ? <p role="alert">{error} <button className="sp-btn small" onClick={() => reload(n => n + 1)}>重试</button></p>
      : !book && <p>正在读取手册…</p>}
    {book && !error && <>
      {book.keys.map(key => {
        const chapter = book.chapters[key]
        return <div key={key} className="sp-field">
          <div className="sp-day-head"><b>{captions[key] ?? '手册章节'}</b>
            <small>{chapter?.stale ? '需核对' : chapter?.content ? '已写' : '未写'}</small>
            {!draft && <button className="sp-btn small" disabled={busy} onClick={() => {
              setNotice(''); setDraft({ key, value: chapter?.content ?? '', revision: book.revision })
            }}>{chapter?.content ? '编辑' : '撰写'}</button>}
          </div>
          {book.chapterFacts?.[key] && <details className="sp-facts"><summary>本章开头由策划数据自动生成（出文件时排在正文前面）</summary>
            <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{book.chapterFacts[key]}</p></details>}
          {chapter?.stale && <p className="sp-stale-reason">{chapter.staleReason}
            {!draft && chapter.content && <button className="sp-btn small" disabled={busy} onClick={() => void save(key, '', true)}>已核对，保留原文</button>}</p>}
          {draft?.key === key ? <>
            <textarea className="sp-input" aria-label={label + captions[key]} rows={6} disabled={saving} value={draft.value}
              onChange={e => setDraft({ ...draft, value: e.target.value })}/>
            {changed && <div className="sp-callout warn">策划已更新，输入已保留。最新正文：{chapter?.content || '暂无'}
              <button className="sp-btn small" onClick={() => setDraft({ ...draft, revision: book.revision })}>已对照，继续编辑</button></div>}
            <div className="sp-row-actions">
              <button className="sp-btn small" disabled={busy || !!changed} onClick={() => void save(key, draft.value)}>保存本章</button>
              <button className="sp-btn small" disabled={saving} onClick={() => { setDraft(null); setNotice('') }}>取消</button>
            </div>
          </> : chapter?.content && <details><summary>查看正文</summary><p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{chapter.content}</p></details>}
        </div>
      })}
      <p className="sp-muted">六章版，标题取自项目主题；地点介绍、每日详案和附录待补。制作前需开通文件核验服务，未开通时仍可编辑正文和查看历史文件。</p>
      <div className="sp-row-actions">
        {(['Word', 'PDF'] as const).map(format => <button key={format} className="sp-btn small" disabled={busy || !!draft || !book.ready}
          onClick={() => ctx.askAgent(`请按项目 ${projectId} 策划第 ${book.revision} 版、${label}正文第 ${book.version} 版制作${format}。只从已保存的章节制作，不生图；下载核验成功后按返回链接和两个版本登记，不代我审核。失败请说明，不另编正文。`)}>请助手制作 {format}</button>)}
        <button className="sp-btn small" disabled={busy || !!draft || book.ready} onClick={() => ctx.askAgent(`请读取项目 ${projectId} 的${label}及方案，仅补齐空白章节，需核对的内容先列出，不改我手写的文字。不编造、不生图、不生成文件。`)}>请助手补齐空白章节</button>
        <button className="sp-btn small" disabled={busy || !!draft || !book.ready} onClick={() => ctx.askAgent(`请用项目 ${projectId} 策划第 ${book.revision} 版、${label}正文第 ${book.version} 版制作可编辑的手册演示文稿。版本不同即停止，不生图，不覆盖旧文件。仅在生成成功后用返回的真实链接和两个版本登记到工作台，无此能力或失败请说明原因。`)}>请助手制作演示文稿</button>
      </div>
    </>}
    {book && !error && (adding ? <EditForm title={'登记已有' + label} busy={busy}
      fields={[
        { key: 'title', label: '文件名称', type: 'text', required: true },
        { key: 'url', label: '文件下载地址', type: 'text', required: true, wide: true },
        { key: 'inputRevision', label: '制作时的策划版本', type: 'text', required: true },
        ...(book.version ? [{ key: 'handbookVersion', label: '制作时的手册版本', type: 'text' as const, required: true }] : []),
        { key: 'note', label: '备注', type: 'text', wide: true },
      ]}
      initial={{ title: '', url: '', inputRevision: '', handbookVersion: '', note: '' }}
      onCancel={() => setAdding(false)} onSave={async v => {
        const ok = await ctx.post('artifacts', { type, title: v.title, url: v.url?.trim(), note: v.note,
          inputRevision: Number(v.inputRevision), ...(book.version ? { handbookVersion: Number(v.handbookVersion) } : {}) })
        if (ok) setAdding(false)
        return ok
      }}/> : <button type="button" className="sp-btn small" disabled={busy || !!draft || (!!book.version && !book.ready)} onClick={() => setAdding(true)}>登记已有文件</button>)}
    {notice && <p role="status">{notice}</p>}
    {list.map(a => <ArtifactRow key={a.artifactId} artifact={a} ctx={ctx} />)}
  </div>
}

export function ArtifactsStage({ ctx }: { ctx: StudioCtx }) {
  const { snap } = ctx
  return <section>
    <SectionHead title="研学手册" sub="学生版和教师版分别编辑。保存草稿不生图；请助手制作时先填入对话，发送后才会处理。" />
    {!snap.persisted ? <Empty title="请先保存策划数据">完成项目需求后再来编辑。</Empty> : <>
      <BookEntry key={'editor:'+snap.projectId} snap={snap}/>
      {(snap.studentA5Available === true ||
        (snap.studentA5Available === undefined && !!snap.studentA5Summary)) &&
        <StudentA5 key={snap.projectId} ctx={ctx}/>}
      {(['student', 'teacher'] as const).map(audience => <HandbookCard key={snap.projectId + audience} ctx={ctx} audience={audience} />)}
    </>}
  </section>
}

export function ArtifactRow({ artifact, ctx, entry = false, returnPage, closePrevious, onFeedback }: {
  artifact: Artifact; ctx: StudioCtx; entry?: boolean; returnPage?: number; closePrevious?: boolean
  onFeedback?: (request: DeckFeedbackRequest) => void
}) {
  const [stageOpen, setStageOpen] = useState(!!returnPage)
  useEffect(() => { if (closePrevious) setStageOpen(false) }, [closePrevious])
  useEffect(() => { if (returnPage) setStageOpen(true) }, [returnPage])
  const receipt = deckFeedbackNote(artifact.note)
  const safeUrl = artifact.url && /^(\/[^/\\]|https?:\/\/)/i.test(artifact.url) ? artifact.url : null
  const preview = isStageDeck(safeUrl) && <button type="button" className="sp-btn small" aria-expanded={stageOpen}
    onClick={() => setStageOpen(v => !v)}>{stageOpen ? '收起展播' : '打开展播'}</button>
  const record = <div className={`sp-artifact${artifact.stale ? ' stale' : ''}`}>
    <div className="sp-artifact-main">
      <b>{artifact.title}</b>
      <div className="sp-artifact-meta">
        <Chip tone="gray">第 {artifact.version} 版</Chip>
        <Chip tone="gray" title="生成时依据的策划数据版本">依据策划第 {artifact.inputRevision} 版</Chip>
        {artifact.stale ? <Chip tone="orange">需重做</Chip> : <Chip tone="green">与当前数据一致</Chip>}
        {artifact.reviewStatus === 'approved' ? <Chip tone="green">已审核</Chip> : <Chip tone="gray">未审核</Chip>}
        <span className="sp-muted">{artifact.createdBy === 'agent' ? '研学 Agent' : '你'}登记于{timeAgo(artifact.createdAt)}</span>
      </div>
      {artifact.stale && <p className="sp-stale-reason">{artifact.staleReason}。旧文件仍可查看，交付前需要按当前版本重做。</p>}
      {artifact.note && <p className="sp-muted">{receipt ? '第 ' + receipt.page + ' 页' + (receipt.kind === 'edit' ? '精修稿' : '撤销稿') : artifact.note}</p>}
    </div>
    <div className="sp-row-actions">
      {!entry && preview}
      {!entry && safeUrl && <a className="sp-btn small" href={safeUrl} target="_blank" rel="noopener noreferrer"><ExternalLink size={13} />打开</a>}
      {artifact.reviewStatus === 'approved'
        ? <button type="button" className="sp-btn small" disabled={ctx.busy} onClick={() => void ctx.patchArtifact(artifact.artifactId, { reviewStatus: 'draft' })}>撤回审核</button>
        : <button type="button" className="sp-btn small" disabled={ctx.busy || artifact.stale} title={artifact.stale ? '需要重做的成果不能通过审核' : '我已看过这份成果并同意'} onClick={() => void ctx.patchArtifact(artifact.artifactId, { reviewStatus: 'approved' })}>审核通过</button>}
      <button type="button" className="sp-btn small danger" disabled={ctx.busy} title="只删除这条记录，不删除文件"
        onClick={() => { if (window.confirm(`删除「${artifact.title}」的记录？文件本身不会被删除。`)) void ctx.post(`artifacts/${encodeURIComponent(artifact.artifactId)}/delete`) }}>删除记录</button>
    </div>
  </div>
  const stage = (entry || stageOpen) && isStageDeck(safeUrl) &&
    <DeckStage key={JSON.stringify([ctx.snap.projectId, artifact.artifactId, safeUrl])} entry={entry} open={stageOpen}
      artifact={artifact} ctx={ctx} returnPage={returnPage} onFeedback={onFeedback} close={() => setStageOpen(false)} />

  if (!entry || !safeUrl) return <>{record}{stage}</>
  return <>
    <div className="sp-day-head" style={{ flexWrap: 'wrap' }}>
      <h4 style={{ overflowWrap: 'anywhere' }}>{artifact.title} <small>第 {artifact.version} 版</small></h4>
      <div className="sp-row-actions">
        <a className="sp-btn" href={safeUrl} download><Download size={15} />下载可编辑稿</a>
        {preview}
      </div>
    </div>
    {stage}
    <details style={{ marginTop: 8 }}>
      <summary className="sp-muted" style={{ cursor: 'pointer' }}>文件信息与审核</summary>
      {record}
    </details>
  </>
}
