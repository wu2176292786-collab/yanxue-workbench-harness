/**
 * 研学执行画布 Client 插件：以同一个标签页 key、更高优先级接管研学业务插件的「生成工作区」右侧标签页。
 * 卸载本插件后，研学业务插件原来的工作区视图自动恢复。
 */
import type { Context } from '@deepseek-ai/cordis'
import { ExecutionWorkspace, type WorkspaceProps } from './ExecutionWorkspace.tsx'
import { InspirationPanel } from './inspiration.tsx'
import { registerConversation } from './conversation.tsx'
import { GATEWAY_DICT, GATEWAY_NAMESPACE } from '../shared/i18n.ts'
import type { ArtifactRecord } from '../shared/types.ts'
import { CANVAS_CSS } from './styles.ts'
import { XYFLOW_CSS } from './xyflow-css.ts'

/** Tab id owned by dsh-study-material-design; this plugin only renders its body. */
const TAB_ID = 'dsh-study-material-design/project-panel'
/** Renders before the study plugin's own body for the same key. */
const PRIORITY = -200

export const inject = ['slots', 'sessions', 'uiConversation', 'sidebarRightTabs']

export function apply(ctx: Context): void {
  const c = ctx as any
  ctx.effect(() => {
    const style = document.createElement('style')
    style.dataset.studyCanvasCss = ''
    style.textContent = XYFLOW_CSS + CANVAS_CSS
    document.head.appendChild(style)
    return () => style.remove()
  }, 'study-canvas: stylesheet')

  // 网关错误文案词典（zh 为基线，en 已备好；缺键回退中文）。
  ctx.effect(() => {
    const locale = c.get?.('locale') ?? c.locale
    return locale?.register?.(GATEWAY_NAMESPACE, GATEWAY_DICT)
  }, 'study-canvas: gateway dictionary')

  // 对话区：轮次失败文案 + 输入框上方的额度/排队状态。
  registerConversation(c)

  /** Same path as the composer's stop button: the Session-scoped conversation service cancels the running turn. */
  const cancelTurn = async (sessionId: string) => {
    const conversation = c.sessions.scope?.(sessionId)?.get?.('conversation')
    if (!conversation?.cancel) throw new Error('当前版本无法从这里中断，请用输入框旁的停止按钮')
    await conversation.cancel()
  }

  /** Image URLs come from the conversation service, which owns their cache and lifetime. */
  const readAttachment = (sessionId: string, ref: ArtifactRecord): Promise<string> =>
    c.uiConversation.imageUrl(sessionId, { attachmentId: ref.attachmentId, mediaType: ref.mediaType, bytes: ref.bytes, width: ref.width, height: ref.height })

  c.slots.inject('sidebar.right.pane.tab', () => c.slots.register(
    { name: 'sidebar.right.pane.tab', key: TAB_ID, priority: PRIORITY, inject: () => ({ cancelTurn, readAttachment }) },
    (props: { sessionId?: string; useProjection: (key: string) => unknown; cancelTurn: WorkspaceProps['cancelTurn']; readAttachment: WorkspaceProps['readAttachment'] }) =>
      ExecutionWorkspace({ sessionId: props.sessionId, useProjection: props.useProjection, cancelTurn: props.cancelTurn, readAttachment: props.readAttachment }),
  ))

  /** 研学视觉灵感库：独立标签页，数据来自 dsh-image-gen 的 /inspiration 接口。 */
  const INSPIRATION_TAB_ID = 'dsh-study-execution-canvas/inspiration'
  ctx.effect(() => c.sidebarRightTabs.register({
    id: INSPIRATION_TAB_ID, kind: 'study-inspiration', priority: 'extension', title: () => '灵感库',
    guide: [{ id: 'study-inspiration', order: 2, title: () => '灵感库', description: () => '研学视觉灵感案例，解构并应用到物料设计' }],
  }), 'study-canvas: inspiration tab type')
  c.slots.inject('sidebar.right.pane.tab', () => c.slots.register(
    { name: 'sidebar.right.pane.tab', key: INSPIRATION_TAB_ID },
    (props: { sessionId?: string }) => InspirationPanel({ sessionId: props.sessionId }),
  ))
}
