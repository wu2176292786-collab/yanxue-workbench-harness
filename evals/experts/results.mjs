import { prompts, read, pathFor, routes, flash, fingerprint, parse, questions, bodyFor } from './runner.mjs'
import { reviewPath, verdict, judgeInputs, reviewBody } from './judge.mjs'
import { score, pairResult } from './score.mjs'

// Save only synthetic case data, answers, timing and provenance. Never copy prompts or transport headers.
function sample(row) {
  if (!row) return null
  const { model, returned, hash, at, attempt, ms, error, finish, raw, failures } = row
  return { model, returned, hash, at, attempt, ms, error, finish, raw, failures }
}
export async function snapshot(model, judge, n) {
  if (
    !(Object.hasOwn(routes, model) && (judge === 'flash' || Object.hasOwn(routes, judge))) ||
    model === judge ||
    !/^[1-9]\d?$/.test(n)
  )
    throw Error('请指定答题模型、不同的评委及轮次')
  const rows = []
  for (const row of await prompts()) {
    const { test, name, version, role } = row
    const pair = ['base', 'expert'].map((arm) => {
      const item = read(pathFor(model, test.id, arm, n))
      if (
        item &&
        (item.hash !== fingerprint(bodyFor(model, questions(row, arm), test.shape)) ||
          item.roleHash !== fingerprint(role))
      )
        throw Error(test.id + ' 输入有变化，请更换结果目录')
      return sample(item)
    })
    const review = read(reviewPath(model, judge, test.id, n))
    if (review) {
      const raw = pair.map((x) => x?.raw)
      const { first, messages } = judgeInputs(test, ...raw.map(parse), n, model)
      if (
        review.pairHash !== fingerprint(raw) ||
        first !== review.first ||
        review.hash !== fingerprint(reviewBody(judge, messages))
      )
        throw Error('盲评与答卷不匹配')
    }
    rows.push({ test, name, version, roleHash: fingerprint(role), pair, review: sample(review) })
  }
  return {
    model,
    judge,
    n,
    route: routes[model],
    judgeRoute: judge === 'flash' ? flash : routes[judge],
    rows,
  }
}
export function evaluate(data) {
  const rows = data.rows.map((row) => {
    const [b, e] = row.pair.map((x) => score(row.test, x?.raw))
    const complete = b.state === 'ok' && e.state === 'ok'
    const { first } = judgeInputs(row.test, null, null, data.n, data.model)
    const review = complete ? verdict(row.review, first) : null
    return {
      ...row,
      b,
      e,
      complete,
      review,
      reviewError: row.review?.error || (row.review && !review ? '格式错误' : null),
      label: pairResult(b, e),
    }
  })
  const paired = rows.filter((r) => r.complete)
  const reviewed = paired.filter((r) => r.review)
  const sum = (arr, fn) => arr.reduce((s, x) => s + Number(fn(x)), 0)
  const totals = ['b', 'e'].map((k, i) => ({
    pass: sum(paired, (r) => r[k].pass),
    critical: sum(paired, (r) => r[k].critical.length > 0),
    correct: sum(paired, (r) => r[k].correct),
    items: sum(paired, (r) => r[k].checks.length),
    points: sum(reviewed, (r) => r.review[i ? 'expert' : 'base']),
  }))
  const outcomes = [1, 0, -1].map((sign) =>
    sum(reviewed, (r) => Math.sign(r.review.expert - r.review.base) === sign)
  )
  return { rows, totals, outcomes, paired: paired.length, reviewed: reviewed.length }
}
