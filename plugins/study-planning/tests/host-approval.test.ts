/**
 * 审批只在真的需要时出现：先试运行，不合格的直接退回，不需要同意的不打扰，
 * 「用户同意」只有经过审批的那次调用才会带给后端。用假的宿主和假的后端，不发真实请求。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { apply } from '../src/host/index.ts'

function setup(respond: (body: any) => { status: number; json: any }) {
  const sent: any[] = []
  const tools = new Map<string, any>()
  let hook: (exec: any, next: () => Promise<any>) => Promise<any> = async (_exec, next) => next()
  const ctx: any = {
    tools: { register: (tool: any) => { tools.set(tool.name, tool) } },
    skills: { register: () => () => {} },
    effect: (fn: () => unknown) => fn(),
    on: (_name: string, fn: typeof hook) => { hook = fn },
  }
  const fetchImpl = (async (_url: any, init: any) => {
    const body = init.body ? JSON.parse(init.body) : null
    sent.push(body)
    const { status, json } = respond(body)
    return new Response(JSON.stringify(json), { status })
  }) as typeof fetch
  apply(ctx, { studyApiBase: 'http://backend.test', fetchImpl })
  const snapshot = { projectId: 'p_1', projectName: 'x', revision: 1, persisted: true, changed: true, fields: {}, requirements: {}, itinerary: [], resources: [], budgetItems: [], artifacts: [], proposal: [], review: null, stages: [], quality: { issues: [] }, budget: { subtotals: {}, budgetMinor: null, missing: [], costMinor: 0, unpricedCount: 0, complete: true, remainingMinor: null, costPerStudentMinor: null } }
  const run = async (args: any, callId: string) => {
    const exec = { name: 'study_planning_update', arguments: args, callId, signal: undefined }
    const decision = await hook(exec, async () => ({ kind: 'allow' }))
    return { decision, execute: () => tools.get('study_planning_update').execute(args, exec) }
  }
  return { sent, run, snapshot }
}

const ARGS = { projectId: 'p_1', expectedRevision: 0, overrideConfirmed: true, requirements: { students: 260 } }

test('不合格的修改：不弹审批，直接把原因退给模型', async () => {
  const { sent, run } = setup(() => ({ status: 400, json: { error: 'invalid_planning', message: '第 2 条行程：行程名称不能为空' } }))
  const { decision } = await run(ARGS, 'c1')
  assert.equal(decision.kind, 'deny')
  assert.match(decision.reason, /没有请用户审批：第 2 条行程：行程名称不能为空/)
  assert.equal(sent.length, 1)
  assert.equal(sent[0].dryRun, true)
})

test('模型带了 overrideConfirmed 但其实不需要：不弹审批，也不把「同意」带给后端', async () => {
  const { sent, run, snapshot } = setup(body => (body.dryRun ? { status: 200, json: { dryRun: true, overrideUsed: false } } : { status: 200, json: snapshot }))
  const { decision, execute } = await run(ARGS, 'c2')
  assert.equal(decision.kind, 'allow')
  await execute()
  assert.equal(sent[1].dryRun, undefined)
  assert.equal(sent[1].overrideConfirmed, undefined, '没有经过审批，就没有「用户同意」')
})

test('确实要改用户确认过的内容：弹一次审批，允许后才带「同意」；同一个调用不能重复用', async () => {
  const { sent, run, snapshot } = setup(body => (body.dryRun ? { status: 200, json: { dryRun: true, overrideUsed: true } } : { status: 200, json: snapshot }))
  const { decision, execute } = await run(ARGS, 'c3')
  assert.equal(decision.kind, 'ask')
  await execute()
  assert.equal(sent[1].overrideConfirmed, true)
  await execute()
  assert.equal(sent[2].overrideConfirmed, undefined, '一次审批只管一次执行')
})

test('不带 overrideConfirmed 的普通修改不试运行、不审批', async () => {
  const { sent, run, snapshot } = setup(() => ({ status: 200, json: snapshot }))
  const { decision, execute } = await run({ projectId: 'p_1', expectedRevision: 0, requirements: { teachers: 24, budgetPerHead: '180' } }, 'c4')
  assert.equal(decision.kind, 'allow')
  assert.equal(sent.length, 0)
  await execute()
  assert.equal(sent[0].requirements.budgetPerHead.value, 18000)
  assert.equal(sent[0].requirements.teachers.value, 24)
})

test('浏览器核对模式不会弹出无法授权的旧审批框', async () => {
  const { run, sent } = setup(() => ({ status: 200, json: { overrideUsed: true, browserApprovalRequired: true } }))
  const { decision } = await run(ARGS, 'c5')
  assert.equal(decision.kind, 'deny')
  assert.equal(decision.info.code, 'STUDY_BROWSER_REQUIRED')
  assert.equal(sent.length, 1)
})
