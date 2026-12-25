// Private worksheet. Only the prompt from plan() goes to the answering model.
import { pilotTask, promptDigest } from '../../plugins/study-experts/src/host/pilot.ts'

const cap = 400
const check = (ok, msg) => { if (!ok) throw Error(msg) }
const text = value => typeof value === 'string' && value.trim() !== '' && value.trim() === value

export function worksheet(plan, records, raw, digest) {
  check(promptDigest(raw) === digest, '准备回执摘要不符')
  const { planDigest, rows } = JSON.parse(raw)
  check(planDigest === promptDigest(JSON.stringify(plan)), '题面或专家版本变化')
  check(rows?.length === 28 && new Set(rows.map(r => r.projectId)).size === 28, '项目数不足或复用')
  const history = new Set()
  const slots = plan.flatMap(q => q.runs.map(spec => ({ q, spec }))).map(({ q, spec }, i) => {
    const row = rows[i]
    check(row.run === spec.run && row.id === q.id && /^p_[A-Za-z0-9]{1,40}$/.test(row.projectId), '项目错绑')
    check(/^[a-f0-9]{64}$/.test(row.digest) && row.digest === rows[i ^ 1].digest, q.id + ' 业务输入不一致')
    if (q.id.startsWith('material-')) {
      check(text(row.authorizationRef) && !history.has(row.authorizationRef), '历史物料授权缺失或复用')
      history.add(row.authorizationRef)
    }
    return {
      ...spec, project: row.projectId, inputDigest: row.digest, historyRef: row.authorizationRef ?? null,
      session: null, task: null, authorizationRef: null, bindingRef: null, stateRef: null,
      emptyHistory: null, expires: null, tools: null, visibleFields: null, permissions: null,
      model: null, reasoning: null, estimatedCredits: null,
    }
  })
  return {
    source: 'offline', t05Ref: null, t06Ref: null, manifestDigest: digest,
    model: null, reasoning: null, gatewayRef: null, rateRef: null, scopeAndEstimateShownRef: null,
    authorizedCredits: cap, authorizationRef: null, availableCredits: null, budgetRef: null,
    slots, records: records.map(({ id, runs }) => ({ id, runs })),
  }
}

// Product credit ledger uses six decimals. Check the entire round, not a per-role balance.
function micros(value) {
  const n = Math.round(value * 1e6)
  check(Number.isSafeInteger(n) && n >= 0 && n / 1e6 === value, '金额未知或精度错误，暂停')
  return n
}

export function checkBudget({ authorizedCredits, availableCredits, charges, nextMaxCredits }) {
  check(authorizedCredits === cap && Array.isArray(charges), '授权上限或整轮流水缺失，暂停')
  const seen = new Set()
  const holds = new Set()
  let used = 0
  for (const { request, credits, reservedCredits, reservationRef } of charges) {
    check(text(request) && !seen.has(request), '请求缺失或复用，暂停')
    seen.add(request)
    if (credits === null) {
      check(text(reservationRef) && !holds.has(reservationRef) && reservedCredits > 0, '未结算且缺独立预留，暂停')
      holds.add(reservationRef)
      used += micros(reservedCredits)
    } else used += micros(credits)
  }
  const remaining = Math.min(micros(availableCredits), micros(cap) - used)
  check(nextMaxCredits > 0 && micros(nextMaxCredits) <= remaining, '下一步可能超额，暂停')
  return { remainingCredits: remaining / 1e6 }
}

function scope(row) {
  return JSON.stringify(['tools', 'visibleFields', 'permissions'].map(key => {
    const values = row[key]
    check(Array.isArray(values) && values.length && values.every(text), '缺实际权限范围 ' + key)
    return [...new Set(values)].sort()
  }))
}

export function validateRound(form, template, plan, at) {
  check(['wuliang', 'offline'].includes(form.source), '来源不明确')
  const live = form.source === 'wuliang'
  if (live) {
    check(text(form.t05Ref) && text(form.t06Ref), '未核实灰度和准备验收')
    check(!/offline|mock|demo|synthetic|模拟/i.test(form.model), '模拟模型不可开测')
  }
  for (const key of ['model', 'reasoning', 'gatewayRef', 'rateRef', 'scopeAndEstimateShownRef', 'authorizationRef', 'budgetRef'])
    check(text(form[key]), '整轮缺证 ' + key)
  check(form.manifestDigest === template.manifestDigest && form.slots?.length === 28, '缺任务位或准备回执')
  const seen = new Set([form.authorizationRef, ...template.slots.map(s => s.historyRef)])
  let estimate = 0
  for (const [i, spec] of template.slots.entries()) {
    const s = form.slots[i]
    for (const k of ['run', 'project', 'expert', 'version', 'inputDigest', 'historyRef'])
      check(s[k] === spec[k], spec.run + ' 错绑 ' + k)
    for (const k of ['session', 'authorizationRef', 'bindingRef', 'stateRef']) {
      check(text(s[k]) && !seen.has(s[k]), spec.run + ' 缺失或复用 ' + k)
      seen.add(s[k])
    }
    const task = pilotTask(s.session, s.project, s.expert, s.version, promptDigest(plan[i >> 1].prompt))
    check(task === s.task && s.emptyHistory === true, spec.run + ' 任务或历史不符')
    check(Number.isSafeInteger(s.expires) && s.expires > at, spec.run + ' 绑定已过期')
    check(s.model === form.model && s.reasoning === form.reasoning, spec.run + ' 模型或推理档位不符')
    scope(s)
    check(s.estimatedCredits > 0, spec.run + ' 缺估算')
    estimate += micros(s.estimatedCredits)
  }
  const estimatedCredits = estimate / 1e6
  checkBudget({ ...form, charges: [], nextMaxCredits: estimatedCredits })
  return { ready: live, estimatedCredits, authorizedCredits: cap }
}

// A rejected submission can have a binding and timestamps, but no execution history.
export function rejected(r) {
  if (r.outcome !== 'failed' || !(r.requests == null || (Array.isArray(r.requests) && !r.requests.length))) return false
  const metadata = ['group', 'outcome', 'failureRef', 'project', 'session', 'task', 'authorizationRef',
    'startedAtMs', 'finishedAtMs', 'elapsedMs']
  const emptyLists = ['requests', 'calls', 'attempts', 'ledger', 'vetoes']
  check(text(r.failureRef) && Object.entries(r).every(([key, value]) =>
    value == null || metadata.includes(key) || (emptyLists.includes(key) && Array.isArray(value) && !value.length)
  ), r.group + ' 提交失败与凭证矛盾')
  return true
}

// A review can occur after expiry. Check the binding at submission, never extend it.
export function checkedRecords(form, template, plan) {
  validateRound(form, template, plan, 0)
  const seen = new Set()
  const records = structuredClone(form.records)
  for (const pair of records) for (const r of pair.runs) {
    if (r.outcome === 'missing' || rejected(r)) continue
    const run = pair.id + '/' + r.group
    const slot = form.slots.find(s => s.run === run)
    check(slot && slot.expires > r.startedAtMs, '任务位缺失或已过期')
    for (const key of ['project', 'session', 'task', 'authorizationRef', 'inputDigest', 'model', 'reasoning', 'expert', 'version'])
      check(slot[key] === r[key], run + ' 接收记录与任务位不符 ' + key)
    check(r.outcome !== 'failed' || (r.scores == null && !r.delivered), run + ' 任务失败与评分或交付记录矛盾')
    const evidence = ['acceptanceRef', 'toolTraceRef']
    if (r.outcome === 'complete') {
      evidence.push('reviewRef', 'artifactRef', 'versionDiffRef', 'readbackRef')
      if (pair.id.startsWith('cost-estimator') && r.delivered) evidence.push('fileReopenedRef')
      check(typeof r.paused === 'boolean', run + ' 未标记主动暂停')
    }
    if (r.paused || r.systemBlock || r.calls?.some(c => c.status === 'blocked')) {
      check(text(r.noSideEffectsRef), run + ' 缺少副作用回读')
      evidence.push('noSideEffectsRef')
    }
    for (const key of evidence) {
      check(text(r[key]) && !seen.has(r[key]), run + ' 缺证或复用 ' + key)
      seen.add(r[key])
    }
    check(Array.isArray(r.attempts) && r.attempts.length > 0 && r.attempts.length === r.requests?.length, run + ' 缺请求历史')
    const failed = new Set()
    for (const [index, a] of r.attempts.entries()) {
      check(a.request === r.requests[index] && ['ok', 'failed'].includes(a.status), run + ' 请求历史不一致')
      check(a.task === r.task && a.expert === r.expert && a.version === r.version, run + ' 重试错绑')
      check(a.model === r.model && a.reasoning === r.reasoning, run + ' 模型或推理档位变化')
      check(a.retryOf === null || failed.has(a.retryOf), run + ' 无原始失败请求')
      if (a.status === 'failed') {
        check(text(a.failureRef), run + ' 无失败凭证')
        failed.add(a.request)
      }
    }
    check(r.outcome !== 'complete' || r.attempts.at(-1).status === 'ok', run + ' 请求失败不能计入完成')
    r.toolScope = JSON.stringify([scope(slot), scope(r)])
  }
  return records
}
