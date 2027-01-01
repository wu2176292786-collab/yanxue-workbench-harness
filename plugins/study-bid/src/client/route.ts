/** 研学标书插件内部路由解析（纯函数，便于单测）。只认 #/study-bid 前缀，不碰宿主路由。 */
export const BID_ROUTE_PREFIX = '#/study-bid';

export function parseBidRoute(hash: string): string[] {
  const clean = hash.split('?')[0] ?? '';
  if (clean !== BID_ROUTE_PREFIX && !clean.startsWith(`${BID_ROUTE_PREFIX}/`)) return [];
  return clean.slice(BID_ROUTE_PREFIX.length).split('/').filter(Boolean).map((seg) => {
    try { return decodeURIComponent(seg); } catch { return seg; }
  });
}
