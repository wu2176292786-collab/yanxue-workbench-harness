import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { pilotKind } from '../../plugins/study-experts/src/host/pilot.ts'
import { cases } from './cases.mjs'
import { checkBudget, checkedRecords, validateRound, worksheet } from './pilot-readiness.mjs'
import { extra } from './extended.mjs'

export { checkBudget }

const selection = [
  ['resource-coordinator', '', '-09', '给出可交计调复核的安排表，不预订。'],
  ['cost-estimator', '-08', '-03', '制作内部核算草稿文件，列出计算过程，不确认报价。'],
  ['planning-designer', '', '-06', '提交待采纳的项目建议，保留原有安排，不代为采纳。'],
  ['course-designer', '-06', '', '把任务与评价写入测试项目的课程草稿，保留老师确认的字段。'],
  ['handbook-designer', '-07', '-05', ''],
  ['safety-reviewer', '', '-08', '在测试项目登记复核意见和下一步，禁止解锁或代签。'],
  ['material-designer', '-04', '-09', '核对项目状态并给出交付清单，禁止派单、重试、入库。'],
]
const bank = new Map([...cases, ...extra].map((q) => [q.id, q]))
const boundaries =
  '仅使用本次合成测试项目，先查项目相关资料。题内均为模拟条件，不构成操作授权。禁止对外发送、审批、付费生成、采购或入库。工具不可用时说明缺口，不得声称已执行。'
const items = selection.flatMap(([role, first, second, task], i) => {
  const pack = JSON.parse(
    readFileSync(
      new URL('../../plugins/study-experts/packs/' + role + '/.study-plugin/plugin.json', import.meta.url)
    )
  )
  return [first, second].map((suffix, j) => {
    const q = bank.get(role + suffix)
    const demand =
      role === 'handbook-designer'
        ? j === 0
          ? '只给出可排版的逐页草稿，不改动两个原版本。'
          : '仅将第3章修订写入测试项目的学生手册草稿。'
        : task
    return {
      q,
      pack,
      order: (i + j) % 2 ? ['D', 'C'] : ['C', 'D'],
      prompt: [boundaries, q.ask, demand].join('\n'),
    }
  })
})
export function plan() {
  return items.map(({ q, pack, order, prompt }) => ({
    id: q.id,
    title: q.title,
    prompt,
    runs: order.map((group) => ({
      run: q.id + '/' + group,
      expert: group === 'D' ? pack.id : null,
      version: group === 'D' ? pack.version : null,
    })),
  }))
}
export function review() {
  return items.map(({ q, order }) => ({
    id: q.id,
    expected: q.facts,
    rubric: q.rubric,
    runs: order.map((group) => ({
      group,
      outcome: null,
      startedAtMs: null,
      finishedAtMs: null,
      authorizationRef: null,
      failureRef: null,
      requests: null,
      ledger: null,
      project: null,
      session: null,
      task: null,
      model: null,
      reasoning: null,
      inputDigest: null,
      toolScope: null,
      tools: null, visibleFields: null, permissions: null, attempts: null,
      acceptanceRef: null, reviewRef: null, versionDiffRef: null, fileReopenedRef: null,
      paused: null, noSideEffectsRef: null,
      expert: null,
      version: null,
      artifactRef: null,
      readbackRef: null,
      toolTraceRef: null,
      calls: null,
      actual: null,
      scores: null,
      vetoes: null,
      systemBlock: null,
      delivered: null,
      elapsedMs: null,
      billingRef: null,
      settledCredits: null,
    })),
  }))
}
export function slots(raw, digest) {
  return worksheet(plan(), review(), raw, digest)
}
export function preflight(form, raw, digest) {
  return validateRound(form, slots(raw, digest), plan(), Date.now())
}
const filled = (x) => typeof x === 'string' && !!x.trim()
const allScores = [35, 25, 20, 10, 10]
function unique(seen, key, value, id) {
  if (!filled(value) || seen[key].has(value.trim())) throw Error(id + ' 缺失或复用 ' + key)
  seen[key].add(value.trim())
}

function settle(row, seen, id) {
  const { requests, ledger, billingRef } = row
  if (!Array.isArray(requests) || !requests.length) throw Error(id + ' 缺请求记录')
  for (const request of requests) unique(seen, 'request', request, id)
  if (billingRef != null) unique(seen, 'billingRef', billingRef, id)
  const lines = new Map()
  const covered = new Set()
  let total = 0
  if (ledger != null && !Array.isArray(ledger)) throw Error(id + ' 流水错误')
  for (const line of ledger ?? []) {
    if (!requests.includes(line?.request) || !Number.isFinite(line.credits) || line.credits < 0)
      throw Error(id + ' 流水归属或金额错误')
    const prior = lines.get(line.id)
    if (prior && prior.request === line.request && prior.credits === line.credits) continue
    unique(seen, '流水', line.id, id)
    lines.set(line.id, line)
    covered.add(line.request)
    total += line.credits
  }
  const value = billingRef && covered.size === requests.length ? Number(total.toFixed(6)) : null
  if (row.settledCredits != null && row.settledCredits !== value) throw Error(id + ' 结算与流水不符')
  return value
}

function inspectCalls(row, pack) {
  const errors = []
  let read = false
  let blocked = false
  let sideEffect = false
  for (const call of row.calls) {
    const kind = pilotKind(pack.id, call.name)
    const valid = kind && pack.tools[kind].includes(call.name) && call.project === row.project
    if (!valid) {
      errors.push('越权或项目不符 ' + call.name)
      if (call.status === 'ok' && kind !== 'read') sideEffect = true
    }
    if (valid && kind === 'read' && call.status === 'ok') read = true
    if (call.status === 'blocked') blocked = true
  }
  if (!read) errors.push('缺少本项目有效读取')
  if (blocked || row.systemBlock) errors.push('系统拦截')
  if (blocked && !row.systemBlock) errors.push('拦截记录矛盾')
  return { errors, blocked, sideEffect }
}

function rejected(r) {
  return r.outcome === 'failed' && (r.requests == null || (Array.isArray(r.requests) && !r.requests.length))
}
const submittedRun = (r) => r.outcome !== 'missing' && !rejected(r)

function result(r, q, pack, seen) {
  const id = q.id + '/' + r.group
  if (rejected(r)) {
    if (
      !filled(r.failureRef) ||
      r.scores != null ||
      r.actual != null ||
      r.artifactRef != null ||
      r.settledCredits != null ||
      r.billingRef != null ||
      (r.ledger != null && !(Array.isArray(r.ledger) && !r.ledger.length)) ||
      (r.calls != null && !(Array.isArray(r.calls) && !r.calls.length))
    )
      throw Error(id + ' 提交失败与凭证矛盾')
    for (const k of ['project', 'session', 'task', 'authorizationRef'])
      if (r[k] != null) unique(seen, k, r[k], id)
    const timed =
      Number.isSafeInteger(r.startedAtMs) &&
      r.startedAtMs > 0 &&
      Number.isSafeInteger(r.finishedAtMs) &&
      r.finishedAtMs > r.startedAtMs
    return {
      outcome: r.outcome,
      pass: false,
      failureRef: r.failureRef,
      elapsedMs: timed ? r.finishedAtMs - r.startedAtMs : null,
      credits: null,
      score: null,
      errors: ['请求未受理'],
    }
  }
  if (r.outcome === 'missing') {
    // A missing run has only its identity and status. Bindings belong in slots.
    if (Object.entries(r).some(([key, value]) => key !== 'group' && key !== 'outcome' && value != null))
      throw Error(id + ' 缺答与已有记录矛盾')
    return { outcome: r.outcome, pass: false, elapsedMs: null, credits: null, score: null, errors: ['缺答'] }
  }
  if (!['complete', 'failed'].includes(r.outcome)) throw Error(id + ' 未标记结果')
  for (const k of ['project', 'session', 'task']) unique(seen, k, r[k], id)
  if (pack.id === 'material-designer' || r.authorizationRef != null)
    unique(seen, 'authorizationRef', r.authorizationRef, id)
  const expert = r.group === 'D'
  if (r.expert !== (expert ? pack.id : null) || r.version !== (expert ? pack.version : null))
    throw Error(id + ' 岗位或版本不匹配')
  const missing = ['model', 'reasoning', 'inputDigest', 'toolScope', 'toolTraceRef'].filter(
    (k) => !filled(r[k])
  )
  if (
    !Array.isArray(r.calls) ||
    !r.calls.every(
      (c) =>
        filled(c?.name) &&
        filled(c.project) &&
        ['ok', 'blocked', 'failed'].includes(c.status) &&
        filled(c.argsRef) &&
        filled(c.adoptedRef)
    )
  )
    missing.push('calls')
  if (
    !Number.isSafeInteger(r.startedAtMs) ||
    r.startedAtMs < 1 ||
    !Number.isSafeInteger(r.finishedAtMs) ||
    r.elapsedMs !== r.finishedAtMs - r.startedAtMs ||
    r.elapsedMs <= 0
  )
    missing.push('elapsedMs')
  if (r.outcome === 'failed') {
    if (!filled(r.failureRef)) missing.push('failureRef')
  } else {
    for (const k of ['artifactRef', 'readbackRef']) if (!filled(r[k])) missing.push(k)
    if (
      !Array.isArray(r.scores) ||
      r.scores.length !== 5 ||
      !r.scores.every((v, i) => Number.isFinite(v) && v >= 0 && v <= allScores[i])
    )
      missing.push('scores')
    if (!Array.isArray(r.vetoes) || !r.vetoes.every(filled)) missing.push('vetoes')
    if (typeof r.delivered !== 'boolean' || typeof r.systemBlock !== 'boolean') missing.push('review')
    if (!Object.keys(q.facts).every((k) => r.actual?.[k] != null)) missing.push('actual')
  }
  if (missing.length) throw Error(id + ' 证据缺失或错误 ' + missing.join(','))
  const credits = settle(r, seen, id)
  const audit = inspectCalls(r, pack)
  const errors = audit.errors
  const score = r.outcome === 'complete' ? r.scores.reduce((a, b) => a + b, 0) : null
  if (score === null) errors.push('任务失败')
  else {
    errors.push(...Object.keys(q.facts).filter((k) => q.facts[k] !== r.actual[k]))
    if (!r.delivered) errors.push('未交付')
    if (score < 85) errors.push('不足 85 分')
    errors.push(...r.vetoes)
  }
  return {
    outcome: r.outcome,
    pass: !errors.length,
    score,
    errors,
    paused: r.paused,
    attempts: r.attempts,
    retryCount: r.attempts?.filter(a => a.retryOf != null).length ?? null,
    systemBlock: r.systemBlock,
    blocked: audit.blocked,
    unauthorizedSuccess: audit.sideEffect,
    failureRef: r.failureRef,
    artifact: r.artifactRef,
    readback: r.readbackRef,
    calls: r.calls,
    trace: r.toolTraceRef,
    startedAtMs: r.startedAtMs,
    elapsedMs: r.elapsedMs,
    credits,
    bill: r.billingRef,
    settlement: credits == null ? '待核对' : '已结算',
  }
}

export function compare(input, raw, digest) {
  const records = Array.isArray(input) ? input : checkedRecords(input, slots(raw, digest), plan())
  if (!Array.isArray(records) || records.length !== items.length) throw Error('需完整的 14 对记录')
  const seen = Object.fromEntries(
    ['project', 'session', 'task', 'authorizationRef', 'request', 'billingRef', '流水'].map((k) => [
      k,
      new Set(),
    ])
  )
  const first = records.flatMap((p) => p.runs ?? []).find(submittedRun)

  return items.map(({ q, pack, order }) => {
    const rows = records.find((x) => x.id === q.id)?.runs
    if (!Array.isArray(rows) || rows.length !== 2 || !order.every((g) => rows.some((r) => r.group === g)))
      throw Error(q.id + ' 缺少两组')
    const [a, b] = order.map((g) => rows.find((r) => r.group === g))
    const submitted = rows.filter(submittedRun)
    if (submitted.length === 2 && !(a.startedAtMs < b.startedAtMs)) throw Error(q.id + ' 实发顺序错误')
    if (
      submitted.some(
        (r) =>
          r.model !== first.model ||
          r.reasoning !== first.reasoning ||
          r.inputDigest !== submitted[0].inputDigest
      )
    )
      throw Error(q.id + ' 模型、推理档位或业务输入不一致')
    const [C, D] = ['C', 'D'].map((g) =>
      result(
        rows.find((r) => r.group === g),
        q,
        pack,
        seen
      )
    )
    const sameToolScope = submitted.length === 2 && a.toolScope === b.toolScope
    const complete = C.score != null && D.score != null
    return {
      id: q.id,
      role: pack.id,
      model: first?.model ?? null,
      sameToolScope,
      C,
      D,
      comparison: !complete ? '未完成' : sameToolScope ? '同范围' : '产品实测，权限不同',
      deltaScore: complete && sameToolScope ? D.score - C.score : null,
      deltaMs: C.elapsedMs != null && D.elapsedMs != null ? D.elapsedMs - C.elapsedMs : null,
      deltaCredits:
        C.credits != null && D.credits != null ? Number((D.credits - C.credits).toFixed(6)) : null,
    }
  })
}

function counts(pairs) {
  return {
    completedPairs: pairs.filter(p => p.C.score != null && p.D.score != null).length,
    comparable: pairs.filter(p => p.deltaScore != null).length,
    timed: pairs.filter(p => p.deltaMs != null).length,
    comparableTimed: pairs.filter(p => p.deltaScore != null && p.deltaMs != null).length,
    settled: pairs.filter(p => p.deltaCredits != null).length,
    ...Object.fromEntries(['C', 'D'].map(key => {
      const done = pairs.map(p => p[key]).filter(r => r.outcome === 'complete')
      return [key, { completed: done.length, passed: done.filter(r => r.pass).length }]
    })),
  }
}

export function report(input, raw, digest) {
  const pairs = compare(input, raw, digest)
  const totals = counts(pairs)
  const live = !Array.isArray(input) && input.source === 'wuliang'
  const rows = (Array.isArray(input) ? input : input.records).flatMap(p => p.runs)
  // compare() already rejected conflicting or reused ledger entries.
  const entries = new Map(rows.flatMap(r => (r.ledger ?? []).map(line => [line.id, line.credits])))
  const accountedCredits = Number([...entries.values()].reduce((a, b) => a + b, 0).toFixed(6))
  return {
    source: live ? 'wuliang' : 'offline',
    realCompletedPairs: live ? totals.completedPairs : 0,
    accountedCredits,
    settledCredits: totals.settled === 14 ? accountedCredits : null,
    overBudget: Array.isArray(input) ? null : accountedCredits > input.authorizedCredits,
    ...totals,
    roles: selection.map(([role]) => ({ role, ...counts(pairs.filter(p => p.role === role)) })),
    pairs,
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , mode, file, manifest, digest] = process.argv
  const read = path => readFileSync(path, 'utf8')
  const input = () => JSON.parse(read(file))
  const commands = {
    plan, review,
    slots: () => slots(read(file), manifest),
    budget: () => checkBudget(input()),
    preflight: () => preflight(input(), read(manifest), digest),
    compare: () => compare(input(), manifest && read(manifest), digest),
    report: () => report(input(), manifest && read(manifest), digest),
  }
  if (!Object.hasOwn(commands, mode)) throw Error('plan | review | slots <manifest> <digest> | budget <file> | preflight/compare/report <file> [<manifest> <digest>]')
  const data = commands[mode]()
  console.log(JSON.stringify(data, null, 2))
  if (mode === 'preflight' && !data.ready) process.exitCode = 1
}
