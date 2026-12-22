import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { Caller, LearningSession } from './session.ts'
import type { Access, Call, learningAccess } from './access.ts'
import { decide, freshCounters, onUserTurn, type CadenceConfig } from './cadence.ts'
import { digestHistory, hasFinalReply, loadedSkillNames, type DigestMessage } from './digest.ts'
import { skillName } from './catalog.ts'
import { mayReview } from './policy.ts'

interface ReviewState {
  access: Access
  session: LearningSession
  userOnly: boolean
  inputs: Map<string | DigestMessage, DigestMessage>
  latest: string | DigestMessage
  counters: ReturnType<typeof freshCounters>
}

interface Notice { jobId: string; lines: string[]; finishedAt: number; mode: 'shadow' | 'auto' }

function noticeText(item: Notice, auto: boolean) {
  if (auto && item.mode === 'auto' && !item.lines.some(line => line.includes('待核实'))) {
    return ['以下内容已经生效，请简短告诉用户「我记住了……」，可在企业空间「学到的内容」查看或撤销。', ...item.lines.map(l => '- ' + l)].join('\n')
  }
  // 观察结果只有数量可进入模型，不带入候选正文。旧回执或未知格式仅给通用提示。
  const count = /^有待核实建议（(\d+) 项），请到企业空间查看。$/u.exec(item.lines[0] ?? '')?.[1]
  return '有待核实建议' + (count ? '（' + count + ' 项）' : '') + '，请到企业空间查看。建议尚未生效，请只转告这一提示。'
}
const messageKey = (m: DigestMessage) => m.id || m

export function reviews(call: Call, access: ReturnType<typeof learningAccess>, cadence: CadenceConfig, pollPlan: number[]) {
  let states = new WeakMap<object, ReviewState>()
  const seen = new WeakSet<LearningSession>()
  const notices = new Map<string, Notice[]>()
  const polling = new Map<string, ReturnType<typeof setTimeout>>()
  function clear() {
    states = new WeakMap()
    notices.clear()
    for (const timer of polling.values()) clearTimeout(timer)
    polling.clear()
  }

  function start(agent: Caller, a: Access | undefined, claimed: DigestMessage[], accepted: DigestMessage[]) {
    const {session} = agent
    const previous = seen.has(session)
    seen.add(session)
    if (!access.live(a) || !mayReview(a.policy)) { states.delete(agent); return }
    const inputs = new Map<string | DigestMessage, DigestMessage>()
    for (const m of accepted) {
      if (m.source?.kind !== 'user') continue
      const original = claimed.find(input => input.source?.kind === 'user' &&
        (m.id ? m.id === input.id : m.content === input.content))
      if (original) inputs.set(messageKey(m), original)
    }
    const latest = inputs.keys().next().value
    if (!latest) { states.delete(agent); return }
    let st = states.get(agent)
    if (!st || st.access !== a || st.session !== session) {
      // 恢复会话、首次授权前有历史、授权变更或重开：助手与任意工具都可能复述旧话题。
      // 只认本次授权后由宿主实际接收的用户消息，不靠数组位置或 epoch 0 推断来源。
      const userOnly = previous || session.deriveMessages().length > 0
      st = { access: a, session, userOnly, inputs: new Map(), latest, counters: freshCounters() }
      states.set(agent, st)
    }
    for (const [key, input] of inputs) st.inputs.set(key, input)
    st.latest = latest
    onUserTurn(st.counters)
  }
  function counters(agent: object) {
    const st = states.get(agent)
    if (st && access.live(st.access)) return st.counters
  }

  function poll(sessionId: string, a: Access, step = 0) {
    if (!access.live(a) || polling.has(sessionId) || step >= pollPlan.length) return
    const delay = Math.max(0, pollPlan[step]! - (pollPlan[step - 1] ?? 0))
    const timer = setTimeout(async () => {
      try {
        if (await access.check() !== a || !access.live(a)) return
        const result = await call('GET', '/api/learning/notices?sessionId=' + encodeURIComponent(sessionId))
        if (!access.live(a) || polling.get(sessionId) !== timer) return
        const found = (result.notices as Notice[]).filter(n => n.jobId && Array.isArray(n.lines) && n.lines.length && n.lines.every(line => typeof line === 'string'))
        if (found.length) {
          const pending = notices.get(sessionId) ?? []
          const known = new Set(pending.map(n => n.jobId))
          notices.set(sessionId, [...pending, ...found.filter(n => !known.has(n.jobId))])
          if (found.some(n => n.mode === 'auto') && a.policy.canAutoApply) void access.refresh(a)
          return
        }
      } catch { /* 下一个轮询点重试 */ }
      finally { if (polling.get(sessionId) === timer) polling.delete(sessionId) }
      poll(sessionId, a, step + 1)
    }, delay)
    timer.unref?.()
    polling.set(sessionId, timer)
  }

  function takeNotice(sessionId: string, a: Access) {
    const pending = notices.get(sessionId)
    if (!access.live(a) || !pending?.length) return
    notices.delete(sessionId)
    void call('POST', '/api/learning/notices/ack', { jobIds: pending.map(n => n.jobId) }).catch(() => {})
    const auto = a.policy.effectiveMode === 'auto' && a.policy.canAutoApply
    const text = [...pending.map(n => noticeText(n, auto)), '然后照常处理本轮任务。'].join('\n')
    const summary = pending.every(n => auto && n.mode === 'auto') ? '学习库更新' : '有待核实建议'
    return createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'study-learning', form: 'notice', summary } })
  }

  async function stop(agent: Caller, signal?: AbortSignal) {
    const st = states.get(agent)
    if (!st || !access.live(st.access) || !mayReview(st.access.policy)) return
    const decision = decide(st.counters, cadence)
    if (!decision || signal?.aborted) return
    const { access: a, latest, session } = st
    const p = a.policy
    const reviewMemory = decision.reviewMemory && (p.allowedTypes.includes('preference') || p.allowedTypes.includes('insight'))
    const reviewSkills = decision.reviewSkills && p.allowedTypes.includes('method')
    if (!reviewMemory && !reviewSkills) return
    try {
      // 在任何摘要处理（包括检查末条回复）之前复验，之后到发出请求之间不 yield。
      if (await access.check() !== a || !access.live(a) || signal?.aborted || states.get(agent) !== st ||
        agent.session !== session || st.latest !== latest) return
      const history = session.deriveMessages()
      const last = history.findIndex(m => messageKey(m) === latest)
      if (last < 0 || !hasFinalReply(history.slice(last))) return
      // 同一个 id 的模型投影可能被其他插件扩写。始终只取 pre-step 接收的用户原话。
      const messages: DigestMessage[] = []
      for (const m of history) {
        if (m.role === 'user' && (m.source?.kind ?? 'user') === 'user') {
          const original = st.inputs.get(messageKey(m))
          if (original) messages.push(original)
        } else if (!st.userOnly && messages.length) messages.push(m)
      }
      const digest = digestHistory(messages)
      if (!digest) return
      const names = new Map<string, string>()
      for (const m of a.snapshot?.methods ?? []) {
        names.set(m.name, m.name)
        names.set(skillName(m.name), m.name)
      }
      const loaded = reviewSkills && !st.userOnly ? loadedSkillNames(messages, names).map(name => names.get(name)!) : []
      const sessionId = String(session.id)
      const r = await call('POST', '/api/learning/reviews', {
        sessionId, settingsEpoch: p.epoch, reviewToken: p.reviewToken, digest,
        loadedMethods: [...new Set(loaded)], reviewMemory, reviewSkills,
      })
      if (r.queued) poll(sessionId, a)
    } catch { console.warn('[study-learning] 复盘上报失败') }
  }
  return { start, counters, stop, clear, takeNotice, dispose: (agent: object) => states.delete(agent) }
}
