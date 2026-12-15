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

/** 和宿主的「新建对话」一样，优先当前工作区，其次是最近使用过的工作区。 */
export function projectWorkspace(
  current: string | undefined,
  workspaces: readonly { workspaceId: string; sessionIds: readonly string[]; createdAt: string }[],
  sessions: Record<string, { updatedAt: number } | undefined>,
): string {
  let recent: string | undefined
  let latest = -Infinity
  for (const workspace of workspaces) {
    if (current && workspace.sessionIds.includes(current)) return workspace.workspaceId
    let time = -Infinity
    for (const id of workspace.sessionIds) time = Math.max(time, sessions[id]?.updatedAt ?? -Infinity)
    if (time === -Infinity) time = Date.parse(workspace.createdAt)
    if (!recent || time > latest) { recent = workspace.workspaceId; latest = time }
  }
  if (!recent) throw new Error('工作区尚未就绪，请稍后从项目列表进入。')
  return recent
}

interface Project { projectId: string; name: string }
export type ReadFallback = () => Promise<{ project: Project | null; sessionId?: string }>
interface Navigation {
  createSession(): Promise<string>
  openSession(id: string, draft?: string): void
  read(): Promise<{ links: Record<string, string[]>; projectId: string | null }>
  focus(projectId: string, sessionId?: string): Promise<void>
  changed(): void
}

/** 只有明确取得的会话可以关联项目，不能把下一次挂载的任意会话当作新对话。 */
export function createProjectNavigation(nav: Navigation) {
  let serial = 0
  let pinned: string | undefined
  const cancel = () => { ++serial; pinned = undefined }

  const enter = async (project: Project | null, sessionId?: string, fallback?: ReadFallback) => {
    const request = ++serial
    let focused = false
    try {
      if (fallback) {
        const next = await fallback()
        if (request !== serial) return
        project = next.project
        sessionId = project ? next.sessionId : undefined
      }
      const id = sessionId ?? await nav.createSession()
      if (request !== serial) return
      if (project) await nav.focus(project.projectId, id)
      if (request !== serial) return
      focused = true
      // 一条历史会话可能同时提过多个项目，当前明确选择优先于历史回填。
      pinned = id
      const draft = project && !sessionId
        ? `继续研学项目「${project.name}」（${project.projectId}）：请先用 study_get_project 读取项目事实和物料清单，再告诉我目前进度和下一步建议。`
        : undefined
      nav.openSession(id, draft)
    } finally {
      // 删除已生效时，即使无法打开回退会话，也要让右侧面板丢弃已删除项目。
      if (request === serial && (focused || fallback)) nav.changed()
    }
  }
  const syncSession = async (sessionId: string) => {
    if (pinned === sessionId) return
    pinned = undefined
    const request = ++serial
    const { links, projectId } = await nav.read()
    if (request !== serial) return
    const ids = Object.keys(links)
    const owner = ids.find(id => links[id]![0] === sessionId) ?? ids.find(id => links[id]!.includes(sessionId))
    if (!owner || owner === projectId) return
    await nav.focus(owner)
    if (request === serial) nav.changed()
  }
  return {
    openProject: (projectId: string, name: string, sessionId?: string) => enter({ projectId, name }, sessionId),
    onCurrentDeleted: (fallback: ReadFallback) => enter(null, undefined, fallback),
    syncSession,
    cancel,
  }
}
