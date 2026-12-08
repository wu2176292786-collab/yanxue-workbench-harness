/**
 * 04 研学方案 / 05 研学手册：成果由研学 Agent 用现有的方案、手册能力在对话里生成，
 * 这里记录每份成果依据的策划版本、是否过期、是否审核。
 * 这个页面不会自己生成任何东西：按钮只是把请求填进对话输入框，由用户决定发不发。
 */
import { useState } from 'react'
import { ExternalLink, FilePlus2, Sparkles } from 'lucide-react'
import type { Artifact, ArtifactType } from '../api.ts'
import { ARTIFACT_LABEL, timeAgo } from '../format.ts'
import { Chip, EditForm, Empty, SectionHead, type FormField } from '../parts.tsx'
import type { StudioCtx } from '../Studio.tsx'

interface Kind { type: ArtifactType; blurb: string; prompt: (projectId: string, revision: number) => string }

const KINDS: Record<'proposal' | 'handbook', { title: string; sub: string; kinds: Kind[] }> = {
  proposal: {
    title: '研学方案',
    sub: '按现行 12 模块课程方案规范撰写。方案依据的是生成时那一版策划数据；之后需求、行程或预算有改动，它会被标成过期。',
    kinds: [{
      type: 'proposal', blurb: '面向学校的完整课程方案',
      prompt: (id, rev) => `请按策划工作台里项目 ${id} 当前的数据（第 ${rev} 版）撰写研学方案。先读取策划数据并记下版本号，按 12 模块课程方案规范写；数据里没有的信息标记待确认，不要编造；预算数字直接用策划数据里系统算好的。生成成功后登记到策划工作台。`,
    }],
  },
  handbook: {
    title: '研学手册',
    sub: '学生版按现行十章手册规范；教师带队版包含日程、分工、点名和应急联络。人员配置、医护、保险和联系方式必须是核实过的信息。',
    kinds: [
      {
        type: 'student_handbook', blurb: '学生随身使用的研学手册',
        prompt: (id, rev) => `请按策划工作台里项目 ${id} 当前的数据（第 ${rev} 版）生成学生研学手册。先读取策划数据和方案正文并记下版本号，按十章学生手册规范生成；内容要和课程行程、研学方案一致。生成成功后登记到策划工作台。`,
      },
      {
        type: 'teacher_handbook', blurb: '带队教师用的执行手册',
        prompt: (id, rev) => `请按策划工作台里项目 ${id} 当前的数据（第 ${rev} 版）写一份教师带队手册：每日日程、岗位分工、点名节点、学生分组、现场检查清单和应急联络。人员配置、医护资源、保险和联系方式只写策划数据里已有的，没有的明确标出「待核实」，不要自己补。写好后登记到策划工作台。`,
      },
    ],
  },
}

const MANUAL_FIELDS: FormField[] = [
  { key: 'type', label: '类型', type: 'select', options: [] },
  { key: 'title', label: '名称', type: 'text', required: true },
  { key: 'url', label: '文件链接', type: 'text', wide: true, placeholder: '对话里生成的文件下载地址（可不填）' },
  { key: 'note', label: '备注', type: 'text', wide: true },
]

export function ArtifactsStage({ ctx, stage }: { ctx: StudioCtx; stage: 'proposal' | 'handbook' }) {
  const { snap } = ctx
  const config = KINDS[stage]
  const [adding, setAdding] = useState(false)
  const types = config.kinds.map(k => k.type)
  const fields = MANUAL_FIELDS.map(f => (f.key === 'type' ? { ...f, options: types.map(value => ({ value, label: ARTIFACT_LABEL[value] })) } : f))
  const upstream = snap.stages.filter(s => ['requirements', 'curriculum', 'resources'].includes(s.key) && s.status !== 'done')

  return <section>
    <SectionHead title={config.title} sub={config.sub} />
    {!snap.persisted && <div className="sp-callout warn">还没有保存任何策划数据。先完成需求和课程行程，再来生成{config.title}。</div>}
    {snap.persisted && upstream.length > 0 && <div className="sp-callout">上游还有没确认的阶段：{upstream.map(s => s.label).join('、')}。现在生成的只是草案，上游改动后需要重做。</div>}
    {config.kinds.map(kind => {
      const list = snap.artifacts.filter(a => a.type === kind.type).sort((a, b) => b.version - a.version)
      return <div key={kind.type} className="sp-card">
        <div className="sp-day-head">
          <h4>{ARTIFACT_LABEL[kind.type]} <small>{kind.blurb}</small></h4>
          <button type="button" className="sp-btn small" disabled={!snap.persisted} title="把请求填进对话输入框，由你确认后发送" onClick={() => ctx.askAgent(kind.prompt(snap.projectId, snap.revision))}>
            <Sparkles size={13} />{list.length ? '请 Agent 按当前版本重做' : '请 Agent 生成'}
          </button>
        </div>
        {list.length === 0
          ? <p className="sp-muted">还没有{ARTIFACT_LABEL[kind.type]}。生成会消耗积分并需要一些时间，所以不会自动开始。</p>
          : list.map(a => <ArtifactRow key={a.artifactId} artifact={a} ctx={ctx} />)}
      </div>
    })}
    {adding
      ? <EditForm title="登记已有成果" fields={fields} busy={ctx.busy} initial={{ type: types[0]!, title: '', url: '', note: '' }} onCancel={() => setAdding(false)}
          onSave={v => ctx.post('artifacts', { type: v.type, title: v.title, ...(v.url?.trim() ? { url: v.url.trim() } : {}), ...(v.note?.trim() ? { note: v.note.trim() } : {}) })} />
      : snap.persisted && <button type="button" className="sp-btn ghost" onClick={() => setAdding(true)}><FilePlus2 size={14} />登记已有成果</button>}
    {snap.artifacts.length === 0 && !snap.persisted && <Empty title="这里会列出每一版成果">每份成果都记着它依据的策划版本。</Empty>}
  </section>
}

export function ArtifactRow({ artifact, ctx }: { artifact: Artifact; ctx: StudioCtx }) {
  const safeUrl = artifact.url && /^(\/[^/\\]|https?:\/\/)/i.test(artifact.url) ? artifact.url : null
  return <div className={`sp-artifact${artifact.stale ? ' stale' : ''}`}>
    <div className="sp-artifact-main">
      <b>{artifact.title}</b>
      <div className="sp-artifact-meta">
        <Chip tone="gray">第 {artifact.version} 版</Chip>
        <Chip tone="gray" title="生成时依据的策划数据版本">依据策划第 {artifact.inputRevision} 版</Chip>
        {artifact.stale ? <Chip tone="orange">已过期</Chip> : <Chip tone="green">与当前数据一致</Chip>}
        {artifact.reviewStatus === 'approved' ? <Chip tone="green">已审核</Chip> : <Chip tone="gray">未审核</Chip>}
        <span className="sp-muted">{artifact.createdBy === 'agent' ? '研学 Agent' : '你'}登记于{timeAgo(artifact.createdAt)}</span>
      </div>
      {artifact.stale && <p className="sp-stale-reason">{artifact.staleReason}。旧文件仍可查看，交付前需要按当前版本重做。</p>}
      {artifact.note && <p className="sp-muted">{artifact.note}</p>}
    </div>
    <div className="sp-row-actions">
      {safeUrl && <a className="sp-btn small" href={safeUrl} target="_blank" rel="noopener noreferrer"><ExternalLink size={13} />打开</a>}
      {artifact.reviewStatus === 'approved'
        ? <button type="button" className="sp-btn small" disabled={ctx.busy} onClick={() => void ctx.patchArtifact(artifact.artifactId, { reviewStatus: 'draft' })}>撤回审核</button>
        : <button type="button" className="sp-btn small" disabled={ctx.busy || artifact.stale} title={artifact.stale ? '已过期的成果不能通过审核' : '我已看过这份成果并同意'} onClick={() => void ctx.patchArtifact(artifact.artifactId, { reviewStatus: 'approved' })}>审核通过</button>}
      <button type="button" className="sp-btn small danger" disabled={ctx.busy} title="只删除这条记录，不删除文件"
        onClick={() => { if (window.confirm(`删除「${artifact.title}」的记录？文件本身不会被删除。`)) void ctx.post(`artifacts/${encodeURIComponent(artifact.artifactId)}/delete`) }}>删除记录</button>
    </div>
  </div>
}
