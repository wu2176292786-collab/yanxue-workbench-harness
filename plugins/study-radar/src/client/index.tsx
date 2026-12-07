/**
 * 商机雷达 Client 插件：注册主区页面 `study-radar`。
 * 左侧研学导航（dsh-study-material-design）检测到本插件已安装时显示「商机雷达」入口，
 * 点击后 select('study-radar') 打开本页面。
 */
import type { Context } from '@deepseek-ai/cordis'
import { RadarPage } from './RadarPage.tsx'
import { RADAR_CSS } from './styles.ts'

export const RADAR_PANEL_ID = 'study-radar'

export const inject = ['slots', 'layout', 'uiWorkspace']

export function apply(ctx: Context): void {
  const c = ctx as any
  ctx.effect(() => {
    const style = document.createElement('style')
    style.dataset.studyRadarCss = ''
    style.textContent = RADAR_CSS
    document.head.appendChild(style)
    return () => style.remove()
  }, 'radar: stylesheet')

  const select = (panelId: string | null) => c.layout.selectPanel(panelId)
  /** 交给研学 Agent：新建对话并把商机信息预填为草稿，用户确认后才发送；不自动调用任何付费能力。 */
  const startPrompt = (prompt: string) => {
    select(null)
    c.uiWorkspace.startSession(undefined, { prompt, whenDraftExists: 'replace' })
  }

  c.slots.inject('main', () => c.slots.register({
    name: 'main', key: RADAR_PANEL_ID, inject: () => ({ select, startPrompt }),
  }, RadarPage))
}
