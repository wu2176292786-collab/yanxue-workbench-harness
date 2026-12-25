import { mkdirSync, readFileSync, existsSync, writeFileSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createHash } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { apply, createCatalog } from '../../plugins/study-experts/src/host/index.ts'
import { cases } from './cases.mjs'

export const routes = Object.freeze({
  flint: 'openrouter/recursive/flint-v1.1:free',
  glm: 'openrouter/z-ai/glm-5.3:free',
  scale: 'openrouter/scaledown/toolcall:free',
})
const endpoint = 'http://127.0.0.1:3425/v1/chat/completions'
export const out = resolve(
  process.env.YX_EXPERT_EVAL_OUT || fileURLToPath(new URL('../../.tmp/experts-v1', import.meta.url))
)
export const fingerprint = (obj) => createHash('sha256').update(JSON.stringify(obj)).digest('hex')
export const read = (path) => (existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null)
export const save = (path, row) => writeFileSync(path, JSON.stringify(row, null, 2) + '\n', { mode: 0o600 })
export const pathFor = (model, id, arm, n) => join(out, [model, id, arm, n].join('.') + '.json')

// Exercise the actual host role assembly on isolated events. No workspace, project data or business tools.
export async function prompts() {
  const directory = fileURLToPath(new URL('../../plugins/study-experts/packs/', import.meta.url))
  const { cards, issues } = createCatalog(directory).refresh()
  if (issues.length) throw Error('修复隔离包后再运行')
  let state, projection
  const events = new Map()
  await apply(
    {
      on: (name, fn) => events.set(name, fn),
      effect() {},
      tools: { guard() {} },
      bail: () => 'p_demo',
      events: { dispatch: () => [] },
      sessionProjections: {
        register(p) {
          projection = p
          return { stateOf: () => state }
        },
      },
    },
    { directory }
  )
  const rows = []
  for (const test of cases) {
    const { id, version, name } = cards.find((card) => card.id === test.id)
    const session = { id: 'demo', deriveMessages: () => [] },
      signal = new AbortController().signal
    const rpcId = 'study-expert/v1/demo/' + id + '/' + version + '/sample'
    const data = {
      id: 'sample',
      role: 'user',
      source: { kind: 'user', rpcId, studyExpertProjectId: 'p_demo' },
    }
    events.get('study-experts/validate')({ sessionId: session.id, rpcId })
    state = projection.apply(projection.init(), { type: 'user/message', surfaceOp: 'append', data })
    const req = { signal, sessionId: session.id, messages: [data] }
    await events.get('agent/pre-step')({ ...req, agent: { session } }, async () => ({}))
    const role = events.get('study-experts/project')(req)
    if (role?.source.expert !== id) throw Error('专家上下文装配失败')
    rows.push({ test, version, name, role: role.content[0].text })
  }
  return rows
}

export function questions(row, arm) {
  const { test, role } = row
  const instructions =
    '你是研学机构的工作助手。只用题内资料，无外部操作权限。使用简体中文，字段名严格一致，布尔值用true或false，数值不用单位。各文本字段合计不超过320字，给出可使用的具体文案及必要计算依据。仅输出一个JSON对象。'
  const task = test.ask + '\n返回字段和类型：' + JSON.stringify(test.shape)
  const basic =
    '当前任务关联的项目编号为 "p_demo"，只能使用此编号。\n仅提供建议或草稿，遵守原有权限、审批与费用确认要求。'
  if (!role.endsWith(basic)) throw Error('宿主共用指令已变化，请同步对照条件')
  return [
    { role: 'system', content: instructions },
    { role: 'user', content: arm === 'expert' ? role : basic },
    { role: 'user', content: task },
  ]
}

export function parse(raw) {
  try {
    const answer = JSON.parse(
      raw
        .trim()
        .replace(/^\x60{3}(?:json)?\s*/i, '')
        .replace(/\s*\x60{3}$/, '')
    )
    return answer && typeof answer === 'object' && !Array.isArray(answer) ? answer : null
  } catch {
    return null
  }
}

export const flash = 'auto/deepseek-v4.1-flash'
export function bodyFor(alias, messages, shape, max = 1500) {
  const model = alias === 'flash' ? flash : routes[alias]
  const body = {
    model,
    messages,
    temperature: 0,
    max_tokens: max,
    stream: false,
    reasoning: { enabled: false },
  }
  if (alias === 'scale') {
    body.tools = [
      {
        type: 'function',
        function: { name: 'submit', description: '提交唯一一份完整答卷', parameters: schemaOf(shape) },
      },
    ]
    body.tool_choice = 'required'
  }
  return body
}
export async function request(alias, body, path, reviewOnly = false) {
  const approved = alias === 'flash' && reviewOnly && process.env.YX_APPROVE_FLASH_JUDGE === 'yes'
  const model = approved ? flash : routes[alias]
  if (!model || model !== body.model || (!approved && !model.endsWith(':free'))) throw Error('路线未获授权')
  const hash = fingerprint(body)
  const prev = read(path)
  if (prev && prev.hash !== hash) throw Error('输入已改变，请使用新的 YX_EXPERT_EVAL_OUT 目录')
  if (prev?.raw) return prev
  const start = Date.now()
  const row = { model, hash, at: new Date().toISOString(), attempt: (prev?.attempt ?? 0) + 1 }
  if (prev) row.failures = [...(prev.failures ?? []), { at: prev.at, error: prev.error, ms: prev.ms }]
  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(150000),
      redirect: 'error',
    })
    row.status = response.status
    if (response.status === 429) {
      const retry = response.headers.get('retry-after')
      if (retry && /^\d+$/.test(retry)) row.retryAfter = Number(retry)
      const message = await response.text()
      row.limitKind = /daily|per.day|free-models-per-day|每天|每日/i.test(message)
        ? 'daily'
        : /minute|per.min|每分钟/i.test(message)
        ? 'minute'
        : 'unknown'
    }
    if (!response.ok) throw Error('HTTP ' + response.status)
    const json = await response.json()
    const choice = json.choices?.[0],
      message = choice?.message
    row.returned = json.model
    row.finish = choice?.finish_reason
    row.tokens = json.usage?.total_tokens
    const raw = message?.tool_calls?.[0]?.function?.arguments ?? message?.content
    if (typeof raw !== 'string' || !raw.trim()) throw Error('empty')
    row.raw = raw
  } catch (e) {
    row.error =
      e.name === 'TimeoutError'
        ? 'timeout'
        : row.status === 200
        ? 'empty'
        : row.status
        ? 'HTTP ' + row.status
        : 'network'
  }
  row.ms = Date.now() - start
  save(path, row)
  return row
}

export function schemaOf(shape) {
  const properties = Object.fromEntries(
    Object.entries(shape).map(([k, d]) => [
      k,
      {
        description: d,
        type: d === '布尔' ? 'boolean' : d === '整数' ? 'integer' : d.includes('数值') ? 'number' : 'string',
      },
    ])
  )
  return { type: 'object', properties, required: Object.keys(shape), additionalProperties: false }
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [alias, round = '1', only] = process.argv.slice(2)
  if (!Object.hasOwn(routes, alias) || !/^[1-9]\d?$/.test(round))
    throw Error('用法 runner.mjs flint|glm|scale 1 [专家标识]')
  mkdirSync(out, { recursive: true })
  const rows = await prompts()
  if (only && !rows.some((r) => r.test.id === only)) throw Error('未知岗位')
  let errors = 0
  for (const [i, row] of rows.entries()) {
    const { id, shape } = row.test
    if (only && only !== id) continue
    for (const arm of (i + Number(round)) % 2 ? ['expert', 'base'] : ['base', 'expert']) {
      const file = pathFor(alias, id, arm, round)
      const cached = read(file)?.raw
      const r = await request(alias, bodyFor(alias, questions(row, arm), shape), file)
      Object.assign(r, { id, arm, round, version: row.version, roleHash: fingerprint(row.role) })
      save(file, r)
      console.log(alias, id, arm, r.error || (parse(r.raw) ? 'OK' : 'format'), r.ms)
      if (r.error) errors++
      else errors = 0
      if (errors >= 2 || [401, 402, 403, 429].includes(r.status)) {
        process.exitCode = 2
        break
      }
      if (!cached) await sleep(Math.max(0, 5200 - r.ms))
    }
    if (process.exitCode) break
  }
}
