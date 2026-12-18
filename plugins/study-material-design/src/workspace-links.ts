/**
 * 对话与项目归属关系的纯逻辑（host 与 client 共用）。
 *
 * 背景（feature-test 问题 3）：一个对话同时挂在多个项目的关联里时，
 * 按对话反查项目的结果取决于对象键序，刷新后工作区项目被翻错。
 * 两条不变量由此而来：
 * - 显式记录里一个对话同一时刻只属于一个项目（linkExclusive 保证）。
 * - 反查时显式记录优先于会话日志回填；平局偏向调用方给的当前项目。
 */

export type SessionLinks = Record<string, string[]>

/** 排他地记录「这个对话在处理这个项目」：先把它从其他项目的关联里摘掉，再放到本项目最前。 */
export function linkExclusive(links: SessionLinks, projectId: string, sessionId: string): SessionLinks {
  const next: SessionLinks = { ...links }
  for (const [id, sessions] of Object.entries(next)) {
    if (id === projectId || !sessions?.includes(sessionId)) continue
    const rest = sessions.filter(s => s !== sessionId)
    if (rest.length) next[id] = rest
    else delete next[id]
  }
  next[projectId] = [sessionId, ...(next[projectId] ?? []).filter(id => id !== sessionId)].slice(0, 10)
  return next
}

/**
 * 按对话反查归属项目：数组首位（最近）优先；多个项目的首位都是它时
 * 平局偏向 prefer（通常是工作区当前项目——没有理由把用户正在看的翻走）。
 */
export function findOwner(links: SessionLinks, sessionId: string, prefer?: string | null): string | undefined {
  const ids = Object.keys(links)
  const heads = ids.filter(id => links[id]?.[0] === sessionId)
  if (prefer && heads.includes(prefer)) return prefer
  return heads[0] ?? ids.find(id => links[id]?.includes(sessionId))
}
