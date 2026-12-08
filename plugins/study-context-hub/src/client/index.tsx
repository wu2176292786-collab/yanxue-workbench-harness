/**
 * 企业空间 Client 插件：注册主区页面 `study-context`。
 * 左侧研学导航（dsh-study-material-design）检测到本插件已安装时，「企业空间」入口打开本页面；
 * 项目空间的入口卡片可先写 sessionStorage 'yx:context-tab'（suppliers | references | profile）指定默认标签。
 */
import type { Context } from '@deepseek-ai/cordis'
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

  c.slots.inject('main', () => c.slots.register({ name: 'main', key: CONTEXT_PANEL_ID }, ContextPage))
}
