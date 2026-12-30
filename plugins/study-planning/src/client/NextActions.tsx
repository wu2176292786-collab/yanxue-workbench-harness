/**
 * M3 下一步行动中心：跨模块聚合的待办，按严重度排序、分组可折叠；
 * 每条动作带「去处理」直达字段/阶段/文件；影响面模块以标签列出。
 * 旧后端没有 nextActions/layers 字段时整体不渲染。
 */
import { useState } from 'react'
import { AlertTriangle, ArrowRight, CheckCircle2, CircleAlert, Info, Sparkles } from 'lucide-react'
import type { LayerReport, NextAction, StageKey } from './api.ts'
import type { StudioCtx } from './Studio.tsx'

const STAGE_LABEL: Record<StageKey, string> = {
  requirements: '需求', curriculum: '课程行程', resources: '资源与成本',
  proposal: '方案', handbook: '手册', delivery: '成果交付',
}

const SEVERITY: Record<NextAction['severity'], { label: string; tone: 'error' | 'warn' | 'info' | 'green' }> = {
  blocker: { label: '阻断', tone: 'error' },
  warning: { label: '待处理', tone: 'warn' },
  info: { label: '待确认', tone: 'info' },
  ready: { label: '可导出', tone: 'green' },
}

const SEVERITY_ORDER: NextAction['severity'][] = ['blocker', 'warning', 'info', 'ready']

function focusField(ctx: StudioCtx, action: NextAction) {
  ctx.goto(action.target.stage)
  if (action.target.field) {
    requestAnimationFrame(() => {
      const el = document.getElementById(`sp-req-${action.target.field}`)
      if (el) { el.scrollIntoView({ block: 'center' }); (el as HTMLElement).focus() }
    })
  }
}

export function LayerStrip({ layers }: { layers: LayerReport[] }) {
  return (
    <div className="sp-layer-strip" role="list" aria-label="必填信息完成度">
      {layers.map((layer) => {
        const status = layer.missing > 0
          ? { tone: 'error', text: `缺 ${layer.missing} 项` }
          : layer.pending > 0
            ? { tone: 'warn', text: `${layer.pending} 项待确认` }
            : { tone: 'green', text: '已满足' }
        return (
          <div key={layer.key} className={`sp-layer sp-layer-${status.tone}`} role="listitem">
            <div className="sp-layer-head">
              <b>{layer.label}</b>
              <span className={`sp-chip ${status.tone === 'green' ? 'green' : status.tone === 'error' ? 'orange' : ''}`}>{status.text}</span>
            </div>
            <div className="sp-layer-progress">{layer.done}/{layer.total} 已确认</div>
            {layer.items.some((i) => i.status === 'missing') && (
              <p className="sp-layer-missing">还缺：{layer.items.filter((i) => i.status === 'missing').map((i) => i.label).join('、')}</p>
            )}
          </div>
        )
      })}
    </div>
  )
}

function ActionRow({ ctx, action, onDismiss }: { ctx: StudioCtx; action: NextAction; onDismiss: (id: string) => void }) {
  const sev = SEVERITY[action.severity]
  const regenerate = () => {
    const modules = action.impacts?.length ? action.impacts.join('、') : '下游草稿'
    ctx.askAgent(`需求已变更，请基于当前已确认的策划数据，重新生成受影响的${modules}草稿；旧草稿先保留，不要覆盖已确认的方案、报价或已发送文件。`)
  }
  const confirmRequirements = () => { void ctx.post('stages/requirements/confirm') }
  return (
    <li className={`sp-action ${action.strong ? 'sp-action-strong' : ''}`}>
      <div className="sp-action-main">
        <div className="sp-action-title">
          {sev.tone === 'error' ? <CircleAlert size={15} /> : sev.tone === 'warn' ? <AlertTriangle size={15} /> : sev.tone === 'info' ? <Info size={15} /> : <CheckCircle2 size={15} />}
          <b>{action.title}</b>
          {action.strong && <span className="sp-chip orange">已锁定/已确认，不自动覆盖</span>}
        </div>
        {action.detail && <p className="sp-action-detail">{action.detail}</p>}
        {action.impacts && action.impacts.length > 0 && (
          <div className="sp-action-impacts" aria-label="受影响模块">
            {action.impacts.map((m) => <span key={m} className="sp-chip">{m}</span>)}
          </div>
        )}
      </div>
      <div className="sp-action-actions">
        <button type="button" className="sp-btn primary small" onClick={() => focusField(ctx, action)}>
          去处理<ArrowRight size={13} />
        </button>
        {(action.category === 'stale' || action.impacts?.length) && (
          <button type="button" className="sp-btn ghost small" onClick={regenerate}><Sparkles size={13} />重新生成受影响草稿</button>
        )}
        {action.category === 'requirements' && (
          <button type="button" className="sp-btn ghost small" onClick={confirmRequirements}>仅确认需求</button>
        )}
        <button type="button" className="sp-btn ghost small" onClick={() => onDismiss(action.id)}>稍后处理</button>
      </div>
    </li>
  )
}

export function NextActions({ ctx, actions, layers }: { ctx: StudioCtx; actions: NextAction[]; layers: LayerReport[] }) {
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(new Set())
  const visible = actions.filter((a) => !dismissed.has(a.id))
  if (visible.length === 0 && layers.length === 0) return null
  const bySeverity = SEVERITY_ORDER.map((sev) => ({
    sev,
    items: visible.filter((a) => a.severity === sev),
  })).filter((g) => g.items.length > 0)

  return (
    <section className="sp-actions" aria-label="下一步行动中心">
      {layers.length > 0 && <LayerStrip layers={layers} />}
      {bySeverity.map(({ sev, items }, groupIndex) => {
        const meta = SEVERITY[sev]
        return (
          <details key={sev} className={`sp-action-group sp-${meta.tone}`} open={groupIndex === 0}>
            <summary>
              <b>{meta.label}</b>
              <span className="sp-chip">{items.length}</span>
            </summary>
            <ul>
              {items.map((action) => <ActionRow key={action.id} ctx={ctx} action={action}
                onDismiss={(id) => setDismissed((prev) => new Set(prev).add(id))} />)}
            </ul>
          </details>
        )
      })}
    </section>
  )
}
