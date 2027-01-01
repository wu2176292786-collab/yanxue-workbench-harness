/**
 * 研学标书 Client 插件：注册主区页面 `study-bid`。
 * 左侧研学导航（dsh-study-material-design）检测到本插件已安装时显示「研学标书」入口，
 * 点击后 select('study-bid') 打开本页面；数据经同源 /study/api/bid/* 代理访问后端。
 */
import type { Context } from '@deepseek-ai/cordis'
import { BidApp } from './BidApp.tsx'
import { BID_CSS } from './styles.ts'

export const BID_PANEL_ID = 'study-bid'

export const inject = ['slots']

export function apply(ctx: Context): void {
  const c = ctx as any
  ctx.effect(() => {
    const style = document.createElement('style')
    style.dataset.studyBidCss = ''
    style.textContent = BID_CSS
    document.head.appendChild(style)
    return () => style.remove()
  }, 'study-bid: stylesheet')

  c.slots.inject('main', () => c.slots.register({ name: 'main', key: BID_PANEL_ID }, BidApp))
}
