/**
 * 企业空间 Client 插件：注册主区页面 `study-context`。
 * 左侧研学导航（dsh-study-material-design）检测到本插件已安装时，「企业空间」入口打开本页面；
 * 项目空间的入口卡片可先写 sessionStorage 'yx:context-tab'（suppliers | references | profile）指定默认标签。
 */
import type { Context } from '@deepseek-ai/cordis'
import type { AskAgent } from './ask.ts'
import { ContextPage } from './ContextPage.tsx'
import { CONTEXT_CSS } from './styles.ts'

export const CONTEXT_PANEL_ID = 'study-context'

export const inject = ['slots']

export function apply(ctx: Context): void {
  const c = ctx as any
  ctx.effect(() => {
    const style = document.createElement('style')
    style.dataset.studyContextCss = ''
    style.textContent = CONTEXT_CSS
    document.head.appendChild(style)
    return () => style.remove()
  }, 'study-context: stylesheet')

  /**
   * 把请求交给研学 Agent：回到对话并新建一个会话，把请求预置到输入框，由用户确认后发送。
   * 这里绝不替用户发送，也不调用任何工具——要不要花对话额度由用户自己决定。
   * 宿主的布局 / 工作区服务取不到时，退回复制到剪贴板。
   */
  let handoff: ((text: string) => void) | null = null
  c.inject?.(['layout', 'uiWorkspace'], (scope: any) => {
    handoff = text => {
      scope.layout.selectPanel(null)
      scope.uiWorkspace.startSession(undefined, { prompt: text, whenDraftExists: 'replace' })
    }
    return () => { handoff = null }
  })
  const askAgent: AskAgent = async text => {
    if (handoff) {
      try { handoff(text); return 'draft' } catch (error) { console.warn('study-context: 把请求填进对话失败，改为复制到剪贴板', error) }
    }
    try { await navigator.clipboard.writeText(text); return 'copied' } catch { return 'failed' }
  }

  c.slots.inject('main', () => c.slots.register({ name: 'main', key: CONTEXT_PANEL_ID, inject: () => ({ askAgent }) }, ContextPage))
}
