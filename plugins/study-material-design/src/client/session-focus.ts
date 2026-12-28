/**
 * 记录研学外壳最近展示的会话，供「模板中心 → 回到对话」把提示词写进该会话的输入框。
 *
 * 主区切到模板/素材/项目页面后，会话头部会卸载，所以这里只更新、不清空：
 * 用户再回到对话时，仍然是同一个会话。
 */
import { findOwner as findOwnerLink } from '../workspace-links.ts'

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
interface SessionLineage { parentSessionId?: string | null; parentId?: string | null; origin?: string }
export function projectConversations(ids: readonly string[] | undefined, existing: Record<string, SessionLineage | undefined>) {
  return (ids ?? []).filter(id => {
    const session = existing[id]
    return session && !session.parentId && !session.parentSessionId && session.origin !== 'subagent'
  })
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
interface Target { project: Project | null; sessionId?: string; draft?:string }
export type ReadFallback = () => Promise<Target>
interface Navigation {
  createSession(): Promise<string>
  openSession(id: string, draft?: string, planning?: boolean): void
  read(): Promise<{ links: Record<string, string[]>; recorded?: Record<string, string[]>; facts?: { status?:string; name?: string; school?: string; activityDate?: string; headcount?: number }; projectId: string | null }>
  focus(projectId: string, sessionId?: string, auto?:boolean): Promise<void>
  guardHistory?: boolean
  changed(): void
}

/** 只有明确取得的会话可以关联项目，不能把下一次挂载的任意会话当作新对话。 */
export function createProjectNavigation(nav: Navigation) {
  const ownersOf=(links:Record<string,string[]>,id:string)=>Object.keys(links).filter(key=>links[key]?.includes(id))
  let serial = 0
  let pinned: string | undefined
  const cancel = () => { ++serial; pinned = undefined }

  // 已经发出的 focus 不能撤销。后续写入和会话回读都等它结束，避免旧请求最后落盘。
  let pending = Promise.resolve()
  const focus = (request: number, projectId: string, sessionId?: string) => {
    const write = pending.then(() => {
      if (request === serial) return nav.focus(projectId, sessionId)
    })
    pending = write.catch(() => {}) // 当前调用方收到错误，下一次选择仍可继续。
    return write
  }
  const enter = async (target: Target | ReadFallback, source: 'menu' | 'planning' | 'deleted' | 'chat') => {
    const request = ++serial
    pinned = undefined
    let focused = false
    try {
      const { project, sessionId, draft:seed } = typeof target === 'function' ? await target() : target
      if (request !== serial) return
      // 历史文本里提过别的项目不代表会话属于它。冲突时保留原会话。
      let use = sessionId
      if (project && use && nav.guardHistory) {
        const {recorded,links}=await nav.read()
        if(request!==serial)return
        if(recorded){
          const owners=ownersOf(recorded,use)
          if((owners.length?owners:ownersOf(links,use)).some(key=>key!==project.projectId))use=undefined
        }
      }
      const id = use ?? await nav.createSession()
      if (request !== serial) return
      if (project) await focus(request, project.projectId, id)
      if (request !== serial) return
      focused = true
      // 一条历史会话可能同时提过多个项目，当前明确选择优先于历史回填。
      pinned = id
      const draft = project && !use && source!=='chat'
        ? `继续研学项目「${project.name}」（${project.projectId}）：请先用当前岗位可用的只读工具核对项目事实，再告诉我目前进度和下一步建议。`
        : seed
      nav.openSession(id, draft, source === 'planning')
    } finally {
      // 删除已生效时，即使无法打开回退会话，也要让右侧面板丢弃已删除项目。
      if (request === serial && (focused || source === 'deleted')) nav.changed()
    }
  }
  const syncSession = async (sessionId: string) => {
    if (pinned === sessionId) return
    pinned = undefined
    const request = ++serial
    await pending
    if (request !== serial) return
    const { links, recorded, projectId } = await nav.read()
    if (request !== serial) return
    // 显式记录优先于会话日志回填：回填按「文本提到就算」关联，一个对话
    // 参考了别的项目就会被多个项目同时认领，谁赢取决于对象键序——
    // 刷新后工作区项目被翻错（feature-test 问题 3）。平局时偏向当前项目，
    // 没有理由把用户正在看的项目翻走。
    const explicit=ownersOf(recorded??{},sessionId)
    const owner = recorded ? (explicit.length===1 ? explicit[0] : undefined) : findOwnerLink(links,sessionId,projectId)
    if (!owner || owner === projectId) return
    await focus(request, owner)
    if (request === serial) nav.changed()
  }
  return {
    async expertProject(sessionId: string, active: () => boolean, attach = false, expected?: string) {
      const request = serial
      const check = () => {
        if (!sessionId || request !== serial || !active()) throw new Error('对话已切换，请重新核对')
      }
      await pending
      check()
      let state = await nav.read()
      check()
      const id = state.projectId
      if (!id) throw new Error('请先选择或新建研学项目')
      if (state.facts?.status==='archived') throw new Error('当前项目已归档，请选择进行中的项目')
      if (expected && id !== expected) throw new Error('项目已切换，请重新核对')
      const owners = (map: Record<string, string[]>) =>
        Object.keys(map).filter(key => map[key]?.includes(sessionId))
      if (!state.recorded) throw new Error('暂时无法核实项目归属')
      const known = owners(state.recorded)
      if (known.some(other => other !== id) || (!known.length && owners(state.links).some(other => other !== id))) {
        throw new Error('对话涉及其他项目，请从当前项目新建对话')
      }
      if (!known.length && attach) {
        // A header, expert card and dock may mount together. Re-read inside
        // the write queue so only the first active caller can acquire this session.
        const bind = pending.then(async()=>{
          check()
          const latest=await nav.read()
          check()
          if(latest.projectId!==id||!latest.recorded||latest.facts?.status==='archived')
            throw Error('项目已切换，请重新核对')
          const recorded=owners(latest.recorded)
          if((recorded.length?recorded:owners(latest.links)).some(key=>key!==id))
            throw Error('对话涉及其他项目，请从当前项目新建对话')
          if(!recorded.length)await nav.focus(id,sessionId,true)
        })
        pending=bind.catch(()=>{})
        await bind
        check()
        state = await nav.read()
        check()
      }
      const confirmed = owners(state.recorded ?? {})
      if (state.projectId !== id || state.facts?.status==='archived' || confirmed.length !== 1 || confirmed[0] !== id) {
        throw new Error('尚未关联，请核对当前项目')
      }
      return {projectId:id, name:state.facts?.name || id, facts:state.facts}
    },
    newChat: (resolve: ReadFallback) => enter(resolve,'chat'),
    openProject: (projectId: string, name: string, sessionId?: string) => enter({ project: { projectId, name }, sessionId }, 'menu'),
    openFromPlanning: (resolve: ReadFallback) => enter(resolve, 'planning'),
    onCurrentDeleted: (fallback: ReadFallback) => enter(fallback, 'deleted'),
    syncSession,
    cancel,
  }
}
