import { useEffect, useState } from 'react'
import { deskEnabled } from './api.ts'
import { openDesk } from './entry.ts'

interface ToolResult {
  meta?: { projectId: string; rows: { rowId: string; name: string; quantity: number }[] }
  isError?: boolean
  content?: readonly { text?: string }[]
}

export function ProposalCard({ phase, block }: { phase: string; block: ToolResult }) {
  const [enabled, setEnabled] = useState(false)
  const proposal = phase === 'result' && !block.isError ? block.meta : undefined
  useEffect(() => {
    if (!proposal?.projectId) return
    const controller = new AbortController()
    void deskEnabled(controller.signal).then(ok => {
      if (!controller.signal.aborted) setEnabled(ok)
    })
    return () => controller.abort()
  }, [proposal?.projectId])

  if (phase !== 'result') return <p>正在整理物料提议…</p>
  const text = block.content?.map(part => part.text).join('\n')
  if (!enabled || !proposal?.rows?.length) return <div style={{whiteSpace:'pre-wrap'}}>{text}</div>
  return <section aria-label="策划物料提议" style={{display:'grid',gap:8,justifyItems:'start'}}>
    <strong>物料建议 · {proposal.rows.length} 项待核对</strong>
    <small>在设计台查看简报和建议。打开不会建稿或扣费。</small>
    {proposal.rows.map(row => <button type="button" key={row.rowId}
      style={{padding:'7px 12px',borderRadius:8,border:'1px solid currentColor',background:'transparent',color:'inherit',cursor:'pointer'}}
      onClick={() => openDesk(proposal.projectId, row.rowId)}>核对{row.name} · {row.quantity} 份</button>)}
    <details><summary>原清单详情</summary><div style={{whiteSpace:'pre-wrap'}}>{text}</div></details>
  </section>
}
