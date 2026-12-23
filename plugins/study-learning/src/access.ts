import { visibleMethods } from './catalog.ts'
import { identity } from './session.ts'
import { enabled, policyKey, policyOf, type Policy, type Snapshot } from './policy.ts'

export type Call = (method: string, path: string, body?: unknown, signal?: AbortSignal) => Promise<any>
export interface Access {
  policy: Policy
  key: string
  identity: string
  snapshot?: Snapshot
  refreshing?: Promise<void>
}

/** 一次授权对应一个对象。旧请求即使在暂停重开之后才完成，也不能复用新对象。 */
export function learningAccess(call: Call, invalidate: (changed: boolean) => void) {
  let current: Access | undefined
  let closed = false
  let request = 0
  let published = 0
  let snapshotRequest = 0
  const replace = (next?: Access) => {
    if (current === next) return
    current = next
    ++snapshotRequest
    invalidate(true)
  }
  const live = (a?: Access): a is Access => !!a && current === a && enabled(a.policy)

  async function check(): Promise<Access | undefined> {
    if (closed) return
    const id = ++request
    try {
      const policy = policyOf(await call('GET', '/api/learning/settings', undefined, AbortSignal.timeout(1000)))
      const key = policyKey(policy)
      if (id < published) return current?.key === key ? current : undefined
      published = id
      if (key !== current?.key) replace({ policy, key, identity: identity(policy.scopeKey, policy.membershipRevision) })
      else if (current.policy.contentRevision !== policy.contentRevision) {
        // 采纳只推进内容版本，不切断会话节拍、在途复盘、通知或原有的会话偏好。
        current.policy = policy
        current.snapshot = undefined
        current.refreshing = undefined
        ++snapshotRequest
        invalidate(false)
      }
      return current
    } catch {
      if (id >= published) { published = id; replace() }
      return undefined
    }
  }

  async function loadSnapshot(a: Access) {
    const id = ++snapshotRequest
    try {
      const next: Snapshot = await call('GET', '/api/learning/snapshot', undefined, AbortSignal.timeout(1500))
      if (id !== snapshotRequest || current !== a) return
      if (policyKey(policyOf(next)) !== a.key || !Array.isArray(next.methods) || typeof next.prompt !== 'string') {
        replace()
        return
      }
      if (a.policy.contentRevision !== next.contentRevision) {
        a.snapshot = undefined
        invalidate(false)
        return
      }
      const methods = visibleMethods(a.policy, next.methods)
      const previous = a.snapshot?.methods
      const unchanged = previous && JSON.stringify(previous) === JSON.stringify(methods)
      // 相同目录复用原来的条目对象，Harness 缓存的 locator 才能继续加载。
      a.snapshot = { ...next, methods: unchanged ? previous : methods }
      if (!unchanged) invalidate(false)
    } catch {
      if (id === snapshotRequest && current === a) {
        a.snapshot = undefined
        invalidate(false)
      }
    }
  }
  function refresh(a: Access) {
    if (!live(a)) return
    if (!a.refreshing) {
      const pending = loadSnapshot(a).finally(() => {
        if (a.refreshing === pending) a.refreshing = undefined
      })
      a.refreshing = pending
    }
    return a.refreshing
  }
  async function sync(force = false) {
    const a = await check()
    if (live(a) && (force || !a.snapshot)) {
      await refresh(a)
      // 读取期间若只有内容发生变化，再读一次当前版本。授权冲突不能用旧设置放行。
      if (live(a) && !a.snapshot && a.policy.contentRevision && await check() === a) await refresh(a)
    }
    return a
  }
  function close() {
    closed = true
    published = ++request
    replace()
  }
  return { check, sync, refresh, live, close, current: () => current }
}
