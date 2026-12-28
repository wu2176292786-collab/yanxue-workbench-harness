import {inkEnabled} from '../ink.ts'
import { QuickGlyph, type QuickKind } from './art.tsx'
import type { PluginCaps } from './data.ts'

export type QuickActionKey = 'plan' | 'design' | 'batch' | 'manual' | 'schedule'

interface Action {
  key: QuickActionKey
  kind: QuickKind
  label: string
  desc: string
  available: boolean
  reason?: string
  badge?: string
}

interface Props {
  caps: PluginCaps
  onAction: (key: QuickActionKey) => void
}

export function QuickActions({ caps, onAction }: Props) {
  const actions: Action[] = [
    { key: 'plan', kind: 'plan', label: '研学策划', desc: '制定活动方案', available: caps.agent },
    { key: 'design', kind: 'design', label: '物料设计', desc: '海报 / 展板 / PPT', available: caps.templates, reason: '研学设计插件不可用' },
    { key: 'batch', kind: 'batch', label: '批量生成', desc: '多物料批量出图', available: caps.imagegen, reason: '图像生成插件尚未安装' },
    { key: 'manual', kind: 'manual', label: '研学手册', desc: '课程与任务卡', available: caps.manual, reason: '研学手册插件尚未安装' },
    {
      key: 'schedule', kind: 'schedule', label: inkEnabled?'项目日历':'活动排期', desc: '行程 / 预算 / 场地',
      available: inkEnabled||caps.schedule, reason: '活动排期插件尚未安装', badge: '即将上线',
    },
  ]
  return <section className="ws-section" aria-labelledby="ws-quick-title">
    <header className="ws-section-head">
      <h2 id="ws-quick-title">快速创作</h2>
      {!inkEnabled&&<span className="ws-section-hint">入口由已安装插件能力决定</span>}
    </header>
    <div className="ws-quick-grid">
      {actions.map(action => <button
        key={action.key}
        type="button"
        className={`ws-quick${action.available ? '' : ' is-off'}`}
        disabled={!action.available}
        title={action.available ? action.desc : action.reason}
        onClick={() => onAction(action.key)}
      >
        <QuickGlyph kind={action.kind} />
        <b>{action.label}</b>
        {!inkEnabled&&<span>{action.desc}</span>}
        {!inkEnabled&&action.badge && <em>{action.badge}</em>}
      </button>)}
    </div>
  </section>
}
