/**
 * In-process keyed mutex (DESIGN §4, Gate 2 re-review P0-3).
 *
 * Same-key callers run strictly one after another; different keys never block
 * each other. Used for:
 *   - task claim (prepared → submitting) vs cancelTask (prepared → cancelled)
 *   - bid analysis-task creation per project (key `bid-project:<id>`)
 *
 * Deployment boundary: this is an in-process lock — S0–S2 runs a single server
 * process. Cross-process deployments need a distributed lock (out of scope).
 */
const chains = new Map<string, Promise<void>>();

export async function withTaskLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = chains.get(key) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = prev.then(() => gate);
  chains.set(key, tail);
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (chains.get(key) === tail) chains.delete(key);
  }
}

/** Test-only visibility: number of keys currently held or waiting. */
export function activeLockCount(): number {
  return chains.size;
}
