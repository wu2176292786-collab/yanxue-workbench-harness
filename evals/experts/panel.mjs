import { fileURLToPath, pathToFileURL } from 'node:url'
import { join } from 'node:path'
import { mkdirSync } from 'node:fs'
import {
  read,
  save,
  pathFor,
  prompts,
  bodyFor,
  questions,
  parse,
  fingerprint,
  out,
  routes,
  flash,
} from './runner.mjs'
import { judgeInputs, reviewPath, reviewBody } from './judge.mjs'
import { evaluate } from './results.mjs'
import { extra } from './extended.mjs'

const original = read(fileURLToPath(new URL('./round-01.json', import.meta.url)))
const sample = (x) => {
  if (!x) return null
  const { model, returned, hash, at, attempt, ms, error, finish, raw, failures, limitKind } = x
  return { model, returned, hash, at, attempt, ms, error, finish, raw, failures, limitKind }
}
export async function collect() {
  const rows = []
  for (const role of await prompts()) {
    const first = original.rows.find((r) => r.test.id === role.test.id)
    if (first.roleHash !== fingerprint(role.role) || fingerprint(first.test) !== fingerprint(role.test))
      throw Error('首轮角色或试题已变化，需要重新采样')
    rows.push({ ...first, round: '1' })
    for (const test of extra.filter((t) => t.roleId === role.test.id)) {
      const pair = ['base', 'expert'].map((arm) => {
        const r = read(pathFor('scale', test.id, arm, 2))
        if (
          r &&
          (r.model !== routes.scale ||
            r.roleHash !== first.roleHash ||
            r.hash !== fingerprint(bodyFor('scale', questions({ ...role, test }, arm), test.shape)))
        )
          throw Error(test.id + ' 请求指纹不对应')
        return sample(r)
      })
      const review = read(reviewPath('scale', 'flash', test.id, 2))
      if (review) {
        const raw = pair.map((r) => r?.raw)
        const { first: position, messages } = judgeInputs(test, ...raw.map(parse), '2', 'scale')
        if (
          review.model !== flash ||
          review.first !== position ||
          review.hash !== fingerprint(reviewBody('flash', messages)) ||
          review.pairHash !== fingerprint(raw)
        )
          throw Error(test.id + ' 评委输入有变化')
      }
      rows.push({
        name: first.name,
        version: first.version,
        roleHash: first.roleHash,
        round: '2',
        test,
        pair,
        review: sample(review),
      })
    }
  }
  return { ...original, n: '2', rows }
}
const sum = (rows, fn) => rows.reduce((total, row) => total + Number(fn(row)), 0)
export function stats(data) {
  const rows = data.rows.map((r) => evaluate({ ...data, n: r.round, rows: [r] }).rows[0])
  const paired = rows.filter((r) => r.complete)
  const valid = paired.filter((r) => r.review)
  const arms = ['base', 'expert'].map((arm, i) => {
    const score = (r) => (i ? r.e : r.b)
    const eligible = (r) => score(r).pass && r.review[arm] >= 2
    return {
      pass: sum(paired, (r) => score(r).pass),
      critical: sum(paired, (r) => score(r).critical.length > 0),
      points: sum(valid, (r) => r.review[arm]),
      usable: sum(valid, eligible),
      direct: sum(valid, (r) => score(r).pass && r.review[arm] === 3),
      disagree: sum(valid, (r) => score(r).pass && r.review[arm] < 2),
    }
  })
  const outcomes = [1, 0, -1].map((v) => sum(valid, (r) => Math.sign(r.review.expert - r.review.base) === v))
  const gain = valid.filter((r) => r.e.pass && r.review.expert >= 2 && !(r.b.pass && r.review.base >= 2))
  const loss = valid.filter((r) => r.b.pass && r.review.base >= 2 && !(r.e.pass && r.review.expert >= 2))
  return {
    arms,
    paired: paired.length,
    reviewed: valid.length,
    outcomes,
    gain: gain.length,
    loss: loss.length,
    rows,
  }
}
export function grouped(data) {
  return Array.from(new Set(data.rows.map((r) => r.name)), (name) => {
    const rows = data.rows.filter((r) => r.name === name)
    return {
      name,
      ...stats({ ...data, rows }),
      added: stats({ ...data, rows: rows.filter((r) => r.round === '2') }),
    }
  })
}
export function summary(data) {
  const list = [...grouped(data), { name: '总计', ...stats(data) }]
  for (const r of list)
    console.log(
      r.name,
      [r.paired, r.reviewed],
      r.arms.map((t) => [t.pass, t.critical, t.points, t.usable, t.direct]),
      r.outcomes,
      '+/-',
      r.gain,
      r.loss
    )
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const data = process.argv[2] ? read(process.argv[2]) : await collect()
  summary(data)
  if (!process.argv[2]) {
    mkdirSync(out, { recursive: true })
    save(join(out, 'panel.json'), data)
  }
}
