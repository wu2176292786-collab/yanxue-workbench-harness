// Pure policy; safe to bundle into the planning client. The offline pilot keeps its own smaller cap.
export const LIVE_SHOWCASE_PAGE_LIMIT = 40
export const SCHOOL_PAGES = { min: 20, target: 24, max: 30 } as const
export const SCHOOL_PAGE_GUIDE = '目标 ' + SCHOOL_PAGES.target + ' 页，通常 ' + SCHOOL_PAGES.min + '–' + SCHOOL_PAGES.max + ' 页；资料不足时宁短不凑页'

export function pageLimitMessage(count: number, limit = LIVE_SHOWCASE_PAGE_LIMIT) {
  return `这份文稿有 ${count} 页，放映版最多支持 ${limit} 页。原稿仍可下载和编辑。请另做「校方汇报精简版」，或将文稿分册。`
}
