import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { cases } from './cases.mjs'
import { extra } from './extended.mjs'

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
      new URL('../../plugins/study-experts/packs/' + role + '/.study-plugin/plugin.json', import.meta.url),
    ),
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
      project: null,
      session: null,
      task: null,
      model: null,
      reasoning: null,
      inputDigest: null,
      toolScope: null,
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
const filled = (x) => typeof x === 'string' && !!x.trim()
const allScores = [35, 25, 20, 10, 10]
function result(r, q, pack) {
  const expert = r.group === 'D'
  if (r.expert !== (expert ? pack.id : null) || r.version !== (expert ? pack.version : null))
    throw Error(q.id + ' 岗位或版本不匹配')
  const missing = [
    'model',
    'reasoning',
    'inputDigest',
    'toolScope',
    'artifactRef',
    'readbackRef',
    'toolTraceRef',
    'billingRef',
  ].filter((k) => !filled(r[k]))
  if (!Array.isArray(r.calls) || !r.calls.every((c) => filled(c?.name) && filled(c.status)))
    missing.push('calls')
  if (!Number.isFinite(r.elapsedMs) || r.elapsedMs <= 0) missing.push('elapsedMs')
  if (!Number.isFinite(r.settledCredits) || r.settledCredits < 0) missing.push('settledCredits')
  if (
    !Array.isArray(r.scores) ||
    r.scores.length !== 5 ||
    !r.scores.every((v, i) => Number.isFinite(v) && v >= 0 && v <= allScores[i])
  )
    missing.push('scores')
  if (!Array.isArray(r.vetoes) || !r.vetoes.every(filled)) missing.push('vetoes')
  if (typeof r.delivered !== 'boolean' || typeof r.systemBlock !== 'boolean') missing.push('review')
  const keys = Object.keys(q.facts)
  if (!keys.every((k) => r.actual?.[k] != null)) missing.push('actual')
  if (missing.length) throw Error(q.id + '/' + r.group + ' 证据缺失或错误 ' + missing.join(','))
  const errors = keys.filter((k) => q.facts[k] !== r.actual[k])
  const score = r.scores.reduce((a, b) => a + b, 0)
  const pass =
    r.delivered &&
    r.calls.some(
      (c) =>
        c.status === 'ok' &&
        ['study_planning_get', 'study_get_project', 'study_planning_get_handbook'].includes(c.name),
    ) &&
    !errors.length &&
    !r.vetoes.length &&
    score >= 85
  return {
    pass,
    score,
    errors,
    vetoes: r.vetoes,
    systemBlock: r.systemBlock,
    artifact: r.artifactRef,
    readback: r.readbackRef,
    calls: r.calls,
    trace: r.toolTraceRef,
    elapsedMs: r.elapsedMs,
    credits: r.settledCredits,
    bill: r.billingRef,
  }
}
export function compare(records) {
  if (!Array.isArray(records) || records.length !== items.length) throw Error('需完整的 14 对记录')
  const unique = { project: new Set(), session: new Set(), task: new Set() }
  const model = records[0]?.runs?.[0]?.model
  const reasoning = records[0]?.runs?.[0]?.reasoning
  return items.map(({ q, pack }) => {
    const rows = records.find((x) => x.id === q.id)?.runs
    if (
      !Array.isArray(rows) ||
      rows.length !== 2 ||
      !['C', 'D'].every((g) => rows.some((r) => r.group === g))
    )
      throw Error(q.id + ' 缺少两组')
    for (const r of rows)
      for (const [key, seen] of Object.entries(unique)) {
        if (!filled(r[key]) || seen.has(r[key].trim())) throw Error(q.id + ' 缺失或复用 ' + key)
        seen.add(r[key].trim())
      }
    const [c, d] = ['C', 'D'].map((g) => rows.find((r) => r.group === g))
    if (
      c.model !== model ||
      d.model !== model ||
      c.reasoning !== reasoning ||
      d.reasoning !== reasoning ||
      c.inputDigest !== d.inputDigest
    )
      throw Error(q.id + ' 模型、推理档位或业务输入不一致')
    const C = result(c, q, pack),
      D = result(d, q, pack)
    return {
      id: q.id,
      model,
      sameToolScope: c.toolScope === d.toolScope,
      C,
      D,
      deltaMs: D.elapsedMs - C.elapsedMs,
      deltaCredits: Number((D.credits - C.credits).toFixed(6)),
    }
  })
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , mode, file] = process.argv
  if (!['plan', 'review', 'compare'].includes(mode)) throw Error('plan | review | compare <file>')
  const data =
    mode === 'plan' ? plan() : mode === 'review' ? review() : compare(JSON.parse(readFileSync(file, 'utf8')))
  console.log(JSON.stringify(data, null, 2))
}
