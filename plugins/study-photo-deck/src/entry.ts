/** The same predicate drives the chat UI and the Agent's wait-for-confirmation policy. */
export function designRequest(text: string): boolean {
  const s = text.normalize('NFKC').replace(/\s+/g, '').toLowerCase()
  if (!/(?:pptx?|幻灯片|演示(?:文)?稿|演示文档)/.test(s)) return false
  if (/^(?:\/|如何|怎样|怎么|为什么|请问)|(?:先不|暂不|别|不要|不用|无需|禁止|取消|停止)(?:再|帮我|给我)?(?:做|制|生成|设计|创建|写|出|建|打开|开始|重|改|进入|跳转|ppt)|(?:怎么|如何|为什么|为何|哪个|教程|故障|报错|按钮|示例代码|流程|无法|失败|能否解释)|(?:只|仅)(?:要|需|写|做|生成|提供|讨论|看|导出|想)?(?:个|一份)?(?:ppt)?(?:大纲|文案|文字|提纲|建议|思路|图片|封面|配图)/.test(s)) return false
  const doc = '(?:pptx?|幻灯片|演示(?:文)?稿|演示文档)'
  if (new RegExp(doc+'(?:的)?(?:封面|配图|模板|文案|大纲|提纲|图片|第[0-9一二三四五六七八九十]+页)').test(s)) return false
  return new RegExp('(?:设计|做|制成|制作|生成|新建|创建|转成|变成|写|出一|来一|需要|我想要|打开|进入)[^。！？!?；;]{0,60}'+doc+'|'+doc+'(?:工作台)?(?:帮我|请|重新|给我|怎么)?(?:生成一份|做一份|重做|设计一下|做成|重新设计)|^'+doc+'$').test(s)
}

export interface Entry { sessionId: string; seq: number; time: number; prompt: string }
export const messageText = (m: any): string => (Array.isArray(m?.content) ? m.content : [])
  .filter((x: any) => x.type === 'text').map((x: any) => String(x.text ?? '')).join('\n').trim()
export function foldEntry(state: Entry, event: any): Entry {
  if (event.type !== 'user/message' || event.data?.source?.kind !== 'user') return state
  const text = messageText(event.data)
  return { sessionId: state.sessionId, seq: event.seq, time: event.time, prompt: designRequest(text) ? text.slice(0, 800) : '' }
}

export function requestedCount(text: string): number | undefined {
  const match = text.normalize('NFKC').match(/(?:^|[^\d.])(\d{1,3})\s*[页張张]/)
  return match ? Number(match[1]) : undefined
}
export function validCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 6 && value <= 40
}

export type Page = { kind: string; title?: string; heading?: string; kicker?: string; photo?: string; photos?: string[]; photosList?: string[]; photoScene?: string }
export const heading = (page: Page) => page.title || page.heading || page.kicker || ''
export const hasPhoto = (page: Page) => Boolean(page.photo || page.photosList?.some(Boolean) || page.photos?.some(Boolean))
export const pending = (page: Page) => /待生成|这个项目还没有内容/.test(JSON.stringify(page))
export const patchPhoto = (page: Page, key: string) => {
  const list = page.photosList ?? page.photos
  return page.kind === 'collage' || list
    ? { photosList: [key, list?.[1] ?? '', list?.[2] ?? ''] } : { photo: key }
}
export function photoPlan(pages: Page[]) {
  return pages.map((page, index) => {
    const label = heading(page)
    const subject = page.photoScene?.trim() || [heading(pages[0]!), page.kicker, label].filter(Boolean).join('，')
    const scene = (subject + (index === 0 ? '，湿润自然光，主体靠右，左下留出标题空间' : '') +
      '，研学现场纪实摄影，画面自然清晰，不含文字、标志或拼图').slice(0, 490)
    return { index, label, scene, recommended: Boolean(page.photoScene?.trim() || index === 0),
      orientation: ['timeline', 'split'].includes(page.kind) ? 'portrait' : 'landscape',
      available: !pending(page) && !hasPhoto(page) && Boolean(label) }
  })
}
