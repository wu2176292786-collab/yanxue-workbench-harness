/**
 * 后端素材对象的 `url` 字段形如 `/api/files/…`，这是后端内部路径：
 * 浏览器与任何按 url 取文件的调用方都只能走插件 host 的 `/study/files` 代理。
 * 透传 /study/api/* 的 JSON 响应时把 url 字段重写成可直接请求的形式，
 * 避免「url 原样请求 404，只有前端知道要补前缀」（feature-test T5）。
 * 无宿主依赖，可独立单测。
 */

/** 已是代理形式的不再重复加前缀。 */
export function rewriteFileUrl(value: string): string {
  if (value.startsWith('/study/files/')) return value
  if (value.startsWith('/api/files/')) return `/study/files${value}`
  return value
}

/**
 * 深度遍历 JSON 响应体：名为 url 且值以 /api/files/ 开头的字段重写为
 * /study/files 前缀。其他字段原样保留。只处理可 JSON 化的对象/数组。
 */
export function rewriteAssetUrls(payload: unknown): unknown {
  if (Array.isArray(payload)) return payload.map(rewriteAssetUrls)
  if (!payload || typeof payload !== 'object') return payload
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(payload as Record<string, unknown>)) {
    if (key === 'url' && typeof value === 'string') out[key] = rewriteFileUrl(value)
    else out[key] = rewriteAssetUrls(value)
  }
  return out
}
