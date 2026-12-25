import { mkdirSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { out, read, save, pathFor, bodyFor, questions, prompts, request, fingerprint } from './runner.mjs'
import { score } from './score.mjs'
import { extra } from './extended.mjs'
const roles = await prompts()
mkdirSync(out, { recursive: true })
const queue = []
for (const [index, test] of extra.entries()) {
  const row = { ...roles.find((r) => r.test.id === test.roleId), test }
  for (const arm of index % 2 ? ['expert', 'base'] : ['base', 'expert']) {
    const file = pathFor('scale', test.id, arm, 2)
    const body = bodyFor('scale', questions(row, arm), test.shape)
    const cached = read(file)
    if (cached?.hash && cached.hash !== fingerprint(body)) throw Error('题目已改变 ' + test.id)
    if (!cached?.raw) queue.push({ row, arm, file, body })
  }
}
let stop = false
async function run({ row, arm, file, body }) {
  const r = await request('scale', body, file)
  save(file, {
    ...r,
    id: row.test.id,
    arm,
    round: '2',
    version: row.version,
    roleHash: fingerprint(row.role),
  })
  console.log(row.test.id, arm, r.error || score(row.test, r.raw).state, r.ms)
  if (r.error) {
    stop = true
    process.exitCode = 2
  }
}
const active = new Set()
for (const job of queue) {
  if (active.size >= 5) await Promise.race(active)
  if (stop) break
  const p = run(job).finally(() => active.delete(p))
  active.add(p)
  await sleep(3600)
}
await Promise.all(active)
