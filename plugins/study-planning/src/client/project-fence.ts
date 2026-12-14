/** Reject a delayed read/write even after A → B → A; never replace a newer snapshot. */
export function createProjectFence() {
  let current: string | null | undefined
  let epoch = 0
  let latestRevision = -1
  return {
    select(id: string | null) {
      if (id === current) return false
      current = id
      epoch += 1
      latestRevision = -1
      return true
    },
    capture(id: string) { return id === current ? epoch : null },
    isCurrent(stamp: number) { return stamp === epoch },
    accepts(stamp: number, revision: number) {
      if (stamp !== epoch || !Number.isSafeInteger(revision) || revision < latestRevision) return false
      latestRevision = revision
      return true
    },
  }
}
