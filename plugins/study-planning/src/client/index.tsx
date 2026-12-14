import { observeSend } from './metrics.ts'
/**
 * 研学策划工作台 Client 插件：在研学 Agent 右侧栏注册独立的「策划工作台」标签页。
 * 不改左侧导航和中间对话区，不新增一级页面；和「项目数据」「灵感库」一样是右侧栏的一个标签类型。
 */
import type { Context } from '@deepseek-ai/cordis'
import { PlanningStudio, type AskAgent, type Projection } from './Studio.tsx'
import { STUDIO_CSS } from './styles.ts'

export const TAB_ID = 'dsh-study-planning/studio'
export const TAB_KIND = 'study-planning'

export const inject = ['slots', 'sessions', 'sidebarRightTabs']

export function apply(ctx: Context): void {
  const c = ctx as any
  ctx.effect(() => {
    const style = document.createElement('style')
    style.dataset.studyPlanningCss = ''
    style.textContent = STUDIO_CSS
    document.head.appendChild(style)
    return () => style.remove()
  }, 'study-planning: stylesheet')

  /**
   * 把一段话填进当前对话的输入框（接在已有草稿后面），由用户确认后发送。
   * 这里绝不替用户发送，也不调用任何工具——生成方案、手册这类要花积分的事由用户自己决定。
   */
  const observers = new Map<string, () => void>()
  ctx.effect(() => () => { for (const stop of observers.values()) stop() })
  const askAgent = (sessionId: string | undefined): AskAgent => (text, outcome) => {
    try {
      const scope = sessionId === undefined ? undefined : c.sessions.scope(sessionId)
      const conversation = scope?.get('conversation')
      if (scope !== undefined && conversation?.input !== undefined) {
        const input = conversation.input.for(scope)
        const existing = String(input.state?.getSnapshot?.().draft ?? '')
        input.setDraft(existing.trim() ? `${existing.trimEnd()}\n\n${text}` : text)
        if (sessionId && outcome && input.state?.subscribe) {
          observers.get(sessionId)?.()
          try {
            observers.set(sessionId, observeSend(input.state, value => {
              observers.delete(sessionId)
              outcome(value)
            }))
          } catch { outcome('unknown') }
        }
        window.setTimeout(() => { try { input.focus() } catch { /* 输入框可能已经卸载 */ } }, 60)
        return 'draft'
      }
    } catch { /* 取不到对话输入框时改为复制到剪贴板 */ }
    try {
      void navigator.clipboard.writeText(text)
      return 'copied'
    } catch {
      return 'failed'
    }
  }

  ctx.effect(() => c.sidebarRightTabs.register({
    id: TAB_ID, kind: TAB_KIND, priority: 'extension', title: () => '策划工作台',
    guide: [{ id: 'study-planning', order: 1.5, title: () => '策划工作台', description: () => '需求、课程、计调预算、方案、手册、质检，六步完成研学策划' }],
  }), 'study-planning: tab type')

  // Mark only our own title. DockKit retains ownership of focus, dragging and layout.
  c.slots.inject('sidebar.right.pane.tab.title', () => c.slots.register(
    { name: 'sidebar.right.pane.tab.title', key: TAB_ID }, () => <span className="sp-tab-title">策划工作台</span>,
  ))

  c.slots.inject('sidebar.right.pane.tab', () => c.slots.register(
    { name: 'sidebar.right.pane.tab', key: TAB_ID },
    (props: { sessionId?: string; useProjection?: Projection }) => PlanningStudio({ sessionId: props.sessionId, useProjection: props.useProjection, askAgent: askAgent(props.sessionId) }),
  ))
}
