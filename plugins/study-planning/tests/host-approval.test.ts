/**
 * 策划工具不替用户做主：没有任何参数能让助手改用户已确认的内容或越过未确认的阶段，
 * 后端的拒绝原样退给模型。用假的宿主和假的后端，不发真实请求。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { apply } from '../src/host/index.ts'

function setup(respond: (body: any) => { status: number; json: any }, config: Record<string, unknown> = {}) {
  const sent: any[] = []
  const tools = new Map<string, any>()
  const hooks: string[] = []
  const ctx: any = {
    tools: { register: (tool: any) => { tools.set(tool.name, tool) } },
    skills: { register: () => () => {} },
    effect: (fn: () => unknown) => fn(),
    on: (name: string) => { hooks.push(name) },
  }
  const fetchImpl = (async (_url: any, init: any) => {
    const body = init.body ? JSON.parse(init.body) : null
    sent.push({ body, actor: init.headers['x-yx-actor'] })
    const { status, json } = respond(body)
    return new Response(JSON.stringify(json), { status })
  }) as typeof fetch
  apply(ctx, { studyApiBase: 'http://backend.test', fetchImpl, ...config })
  return { sent, tools, hooks }
}
const exec = { callId: 'c1', signal: undefined }

test('工具没有「用户同意」这类参数，也不注册审批钩子', () => {
  for (const config of [{}, { confirmMode: 'ask' }, { confirmMode: 'none' }]) {
    const { tools, hooks } = setup(() => ({ status: 200, json: {} }), config)
    assert.deepEqual(hooks, [])
    for (const name of ['study_planning_update', 'study_planning_write_handbook']) {
      const params = Object.keys(tools.get(name).parameters)
      assert.ok(!params.includes('overrideConfirmed') && !params.includes('proceedUnconfirmed'), name)
    }
  }
})

test('模型硬塞同意标记：不会被带给后端', async () => {
  const { sent, tools } = setup(() => ({ status: 409, json: { error: 'confirmed_field', message: '助手不能改' } }))
  for (const flag of ['overrideConfirmed', 'proceedUnconfirmed']) {
    await assert.rejects(tools.get('study_planning_update').execute({ projectId: 'p_1', expectedRevision: 0, [flag]: true, requirements: { students: 260 } }, exec))
  }
  for (const { body } of sent) assert.deepEqual(Object.keys(body).sort(), ['expectedRevision', 'idempotencyKey', 'requirements'])
})

test('后端拒绝改已确认的内容、拒绝越过未确认的阶段：原因原样退给模型', async () => {
  for (const message of ['「学生人数」已由用户确认为「120」，助手不能改，也没有任何参数能绕过。', '「需求采集」还没有经用户确认，助手不能先做「课程规划」的内容。']) {
    const { sent, tools } = setup(() => ({ status: 409, json: { error: 'x', message } }))
    await assert.rejects(tools.get('study_planning_update').execute({ projectId: 'p_1', expectedRevision: 0, requirements: { students: 260 } }, exec), new RegExp(message))
    assert.equal(sent.length, 1)
    assert.equal(sent[0].actor, 'agent')
  }
})

test('普通修改照常提交，金额从元换成分', async () => {
  const snapshot = { projectId: 'p_1', projectName: 'x', revision: 1, persisted: true, changed: true, fields: {}, requirements: {}, itinerary: [], resources: [], budgetItems: [], artifacts: [], proposal: [], review: null, tripDays: null, budget: { rows: [], totalMinor: 0, unpricedCount: 0, complete: true, byCategory: [] }, quality: { issues: [], blockers: 0, warnings: 0 }, stages: [], events: [], ahead: null }
  const { sent, tools } = setup(() => ({ status: 200, json: snapshot }))
  const value = await tools.get('study_planning_update').execute({ projectId: 'p_1', expectedRevision: 0, requirements: { teachers: 24, budgetPerHead: '180' } }, exec)
  assert.equal(sent[0].body.requirements.budgetPerHead.value, 18000)
  assert.equal(sent[0].body.requirements.teachers.value, 24)
  assert.match(value.text, /【工作节奏】一次只做一个阶段/)
})
