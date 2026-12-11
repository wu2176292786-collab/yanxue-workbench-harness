/**
 * 记录研学外壳最近展示的会话，供「模板中心 → 回到对话」把提示词写进该会话的输入框。
 *
 * 主区切到模板/素材/项目页面后，会话头部会卸载，所以这里只更新、不清空：
 * 用户再回到对话时，仍然是同一个会话。
 */
let lastSessionId: string | undefined

/** 会话头部或左栏「最近对话」每次确定当前会话时调用。 */
export function rememberStudySession(id: string | undefined): void {
  if (id) lastSessionId = id
}

/** 最近一次展示的会话 id；从未打开过会话时为空。 */
export function currentStudySession(): string | undefined {
  return lastSessionId
}

/** Links are ordered most-recent first; deleted sessions and subagents have no project chat entry. */
export function projectConversations(ids: readonly string[] | undefined, existing: Record<string, { parentSessionId?: string | null } | undefined>) {
  return (ids ?? []).filter(id => existing[id] && !existing[id]!.parentSessionId)
}
