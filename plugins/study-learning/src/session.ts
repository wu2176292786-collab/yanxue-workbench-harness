import { createHash } from 'node:crypto'
import type { Access } from './access.ts'
import type { DigestMessage } from './digest.ts'

export interface LearningSession {
  id: string
  deriveMessages(): DigestMessage[]
  snapshotEvents?(): readonly {type: string; data: unknown}[]
}
export interface Caller { session: LearningSession }

/** 身份绑定独立于可刷新的学习策略。只在用户消息来源中保存不可逆范围标记，
 * 不增加模型输入，不保存令牌。恢复、派生会话也能识别原来的成员关系。
 */
export function sessionBindings() {
  // 只保留上次核实的身份用于拒绝旧会话。设置失联时不能靠它授权任何学习操作。
  let lastIdentity: string | undefined
  const owners = new WeakMap<LearningSession, string>()
  const blocked = new WeakSet<LearningSession>()
  let turns = new WeakMap<Caller, {session: LearningSession; access: Access}>()

  function accepts(session: LearningSession, a: Access | undefined, bind = false) {
    if (blocked.has(session)) return false
    let owner = owners.get(session)
    if (owner === undefined) {
      // 压缩可从当前上下文移除原用户消息，恢复时还需查首次绑定的持久记录。
      const previous = session.snapshotEvents?.().find(e => e.type === 'user/message' &&
        (e.data as DigestMessage).source?.studyLearningScope)
      owner = (previous?.data as DigestMessage | undefined)?.source?.studyLearningScope
        ?? session.deriveMessages?.().find(m => m.source?.kind === 'user' && m.source.studyLearningScope)?.source?.studyLearningScope
      if (owner) owners.set(session, owner)
      // 关系已改变且旧会话从未标明归属时，不能把旧历史归给当前企业。
      if (!owner && a?.policy.requiresBoundSession && (
        session.snapshotEvents?.().some(e => e.type === 'user/message' && (e.data as DigestMessage).source?.kind === 'user') ||
        session.deriveMessages?.().some(m => m.role === 'user' && m.source?.kind === 'user')
      )) {
        blocked.add(session)
        return false
      }
    }
    const expected = a?.identity ?? lastIdentity
    if (owner !== undefined && expected !== undefined && owner !== expected) {
      blocked.add(session)
      return false
    }
    if (bind && a?.identity) owners.set(session, a.identity)
    return true
  }

  function mark(messages: DigestMessage[], a: Access) {
    if (!a.identity) return messages
    return messages.map(m => m.source?.kind === 'user'
      ? { ...m, source: { ...m.source, studyLearningScope: a.identity } } : m)
  }
  function start(agent: Caller, access: Access) {
    turns.set(agent, {session: agent.session, access})
  }
  function bound(agent: Caller) {
    const turn = turns.get(agent)
    if (turn && turn.session === agent.session && !blocked.has(turn.session)) return turn
  }
  return {
    accepts, mark, start, bound,
    stop: (agent: Caller) => turns.delete(agent),
    invalidate(a?: Access) {
      turns = new WeakMap()
      if (a?.identity) lastIdentity = a.identity
    },
  }
}

export function identity(scopeKey: string, membershipRevision: number) {
  return scopeKey ? createHash('sha256').update(JSON.stringify([scopeKey, membershipRevision])).digest('hex') : ''
}
