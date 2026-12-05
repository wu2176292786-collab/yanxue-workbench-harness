/** 手册工具卡片：结果出来后显示页数、章节和 DOCX/PDF 下载按钮。 */
import type { Context } from '@deepseek-ai/cordis'
import type { CSSProperties, ReactNode } from 'react'

export const inject = ['slots']

type ToolProps = {
  phase: 'preparing' | 'start' | 'result'
  block: { meta?: any; isError?: boolean; content?: readonly { type: string; text?: string }[] }
}

const card: CSSProperties = {
  border: '1px solid var(--dsw-alias-border-l2, rgba(127,127,127,.25))', borderRadius: 14, padding: 14, margin: '6px 0',
  background: 'var(--dsw-alias-card-fill, transparent)', display: 'flex', flexDirection: 'column', gap: 10, fontSize: 14,
}
const muted: CSSProperties = { color: 'var(--dsw-alias-label-secondary, #888)', fontSize: 12 }
const primary: CSSProperties = {
  background: 'var(--dsw-alias-brand-primary, #ff9418)', color: '#fff', border: 0, borderRadius: 10,
  padding: '8px 14px', fontWeight: 600, cursor: 'pointer', textDecoration: 'none', display: 'inline-block',
}
const ghost: CSSProperties = {
  background: 'transparent', color: 'inherit', border: '1px solid var(--dsw-alias-border-l2, rgba(127,127,127,.35))',
  borderRadius: 10, padding: '7px 12px', cursor: 'pointer', textDecoration: 'none', display: 'inline-block',
}

function Card({ badge, children }: { badge?: string; children: ReactNode }) {
  return <div style={card} data-study-manual-card="">
    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
      <strong style={{ fontSize: 15 }}>研学手册生成</strong>
      {badge && <span style={{ ...muted, border: '1px solid currentColor', borderRadius: 999, padding: '0 8px' }}>{badge}</span>}
    </div>
    {children}
  </div>
}

export function ManualCard(props: ToolProps) {
  if (props.phase !== 'result') {
    return <Card badge="进行中"><div style={muted}>正在排版手册并生成 DOCX / PDF，通常需要十几秒…</div></Card>
  }
  const meta = props.block.meta as Record<string, any> | undefined
  if (props.block.isError || !meta) {
    const text = props.block.content?.map(part => part.text ?? '').join('\n') || '生成失败'
    return <Card badge="失败"><div style={{ ...muted, color: 'var(--dsw-alias-state-error-primary, #e5484d)' }}>{text}</div></Card>
  }
  return <Card badge={meta.pageCount ? `${meta.pageCount} 页` : '已完成'}>
    <div style={{ fontWeight: 600 }}>{meta.title}</div>
    <div style={muted}>
      {meta.chapters?.length ? `${meta.chapters.length} 个章节 · ` : ''}
      约 {meta.wordCount ?? 0} 字 · {meta.tableCount ?? 0} 张表格
      {meta.taskCount ? ` · ${meta.taskCount} 张任务卡` : ''}
      {meta.dayCount ? ` · ${meta.dayCount} 天课程` : ''}
    </div>
    {meta.pdfBlockedReason ? <div style={{ ...muted, color: 'var(--dsw-alias-state-error-primary, #e5484d)' }}>{meta.pdfBlockedReason}</div> : null}
    {meta.warnings?.length ? <div style={{ ...muted, color: 'var(--dsw-alias-state-warning-primary, #b7791f)' }}>{meta.warnings.join('；')}</div> : null}
    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
      {meta.pdfUrl && <a href={meta.pdfUrl} target="_blank" rel="noreferrer" style={primary}>打开 PDF</a>}
      {meta.docxUrl && <a href={meta.docxUrl} style={ghost}>下载 DOCX</a>}
    </div>
  </Card>
}

export function apply(ctx: Context): void {
  const c = ctx as any
  c.slots.inject('tool.call.toolview', () => c.slots.register({ name: 'tool.call.toolview', key: 'study_generate_manual' }, ManualCard))
}
