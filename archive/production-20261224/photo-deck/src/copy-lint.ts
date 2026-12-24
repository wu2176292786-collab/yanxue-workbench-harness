/**
 * 文案纪律：拦截典型 AI 腔。规则来自用户明确要求「文字内容不能过度 AI 化」。
 * 生成时自检，命中即在结果里如实警告（不静默改写）。
 */

/** 典型 AI/营销腔用词，面向学校家长的正式交付物不该出现。 */
export const BANNED_PHRASES = [
  '赋能', '助力', '打造', '深耕', '开启新篇章', '新篇章', '之旅', '启程', '起航',
  '沉浸式', '满满的', '干货', '零距离', '嗨翻', '盛宴', '华丽', '极致', '无与伦比',
  '等你来', '不见不散', '玩转', '嗨玩', '棒棒哒', '点亮', '圆梦', '逐梦', '筑梦',
  '精彩纷呈', '别具一格', '独一无二', '前所未有', '量身打造', '匠心',
  '在...的海洋里', '知识的海洋', '遨游', '探索未知', '发现之旅', '奇妙之旅',
]

export interface CopyIssue {
  text: string
  phrase: string
}

export function lintCopy(texts: string[]): CopyIssue[] {
  const issues: CopyIssue[] = []
  for (const text of texts) {
    for (const phrase of BANNED_PHRASES) {
      if (text.includes(phrase)) issues.push({ text: text.slice(0, 40), phrase })
    }
    const bangs = (text.match(/!/g) ?? []).length + (text.match(/！/g) ?? []).length
    if (bangs > 0) issues.push({ text: text.slice(0, 40), phrase: '感叹号' })
  }
  return issues
}
