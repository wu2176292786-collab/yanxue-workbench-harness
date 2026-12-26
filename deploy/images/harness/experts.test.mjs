import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createRequire, registerHooks } from 'node:module'
import { resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { setTimeout as pause } from 'node:timers/promises'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { catalogPath } from '../../../plugins/study-experts/src/shared/catalog.ts'
import { createExpertWorkbench } from '../../../plugins/study-experts/src/client/workbench.ts'

const root = process.env.HROOT || fileURLToPath(new URL('../../../runtime/node_modules/@deepseek-ai/', import.meta.url))
const load = createRequire(resolve(root, 'dsh/package.json'))
const use = name => import(load.resolve('@deepseek-ai/' + name))

import { patchAdmission, patchProjection } from './patch-experts.mjs'
import {pilotTask,promptDigest} from '../../../plugins/study-experts/src/host/pilot.ts'
import * as plugin from '../../../plugins/study-experts/src/host/index.ts'
const official = plugin.createCatalog().refresh().cards
const controllerUrl = pathToFileURL(load.resolve('@deepseek-ai/dsh-api-session-controller')).href
const llmUrl = pathToFileURL(load.resolve('@deepseek-ai/dsh-llm')).href
// Apply exactly the deployment patch in this process only. Never edit an installed dependency.
registerHooks({load(url, ctx, next) {
  const mod = next(url, ctx)
  // Expose the pinned controller to exercise its real prompt admission and retry eligibility.
  if (url === controllerUrl) return {...mod, source: patchAdmission(mod.source.toString()) + '\nexport {SessionCommandController};'}
  if (url !== llmUrl) return mod
  return {...mod, source: patchProjection(mod.source.toString())}
}})
const {Context} = await use('cordis')
const {defineTool} = await use('dsh-tools')
const taskFor = (session,project,expert,text) => pilotTask(session,project,expert,expert?versionOf(expert):null,promptDigest(text))
const versionOf = id => official.find(c => c.id === id).version
const { SessionCommandController } = await use('dsh-api-session-controller')
const {LlmAdapter, LlmError, createUserMessage} = await use('dsh-llm')

async function harness(t, expectedErrors = [], failures = 0, {enabled = true, directory, pilot, calls = [], replies = []} = {}) {
  const ctx = new Context()
  const handles = [], requests = [], errors = []
  t.after(async () => {
    for (const h of handles) await h.dispose()
    await ctx.fiber.dispose()
    assert.deepEqual(errors.map(e => e.message), expectedErrors)
  })
  for (const name of ['session','session-projection','llm','system-prompt','agent','tools','tool-registry-native','skill','agent-loop']) {
    const mod = await use('dsh-' + name)
    await ctx.plugin(mod.default ?? mod, {}).inertia
  }
  const {WebServer} = await use('dsh-host-webserver')
  await ctx.plugin(WebServer, {host:'127.0.0.1',port:0}).inertia
  const peer = {signal:new AbortController().signal}
  ctx.on('webserver/authorize', (request, policy) => {
    assert.equal(policy, 'required')
    return {kind:'allow', peer}
  })
  if (enabled) await ctx.plugin(plugin, {directory, pilot}).inertia
  let cards = official
  async function refresh() {
    const url = ctx.webServer.getOrigin() + catalogPath
    const result = await fetch(url)
    assert.equal(result.status, 200)
    assert.equal((await fetch(url, {headers:{'If-None-Match':result.headers.get('etag')}})).status, 304)
    cards = await result.json()
    return cards
  }
  ctx.on('agent/error', ({error}) => errors.push(error))
  class OfflineModel extends LlmAdapter {
    async resolveModel(provider, model) {
      return {...await super.resolveModel(provider, model), toolUpdate:'in-history'}
    }
    async *stream({messages, sessionId, tools = [], toolHistory}) {
      const user = messages.filter(m => m.source.kind === 'user')
      const roles = messages.filter(m => m.source.kind === 'study-expert')
      requests.push({ sessionId, messages, toolHistory, tools:tools.map(t=>t.name).sort(),
        results:messages.filter(m => m.role === 'tool').map(m=>m.content[0].text),
        history: user.map(m => m.content[0].text),
        roles: roles.map(m => [m.source.expert, m.source.version]), instructions: roles.map(m=>m.content[0].text) })
      if (requests.length <= failures) throw new LlmError('网络中断', 'TRANSPORT')
      const batch = calls.shift()
      if (batch) {
        for (const [index,call] of batch.entries()) {
          const [name, input] = typeof call === 'string' ? [call, {projectId:'p1'}] : call
          const args = typeof input === 'function' ? input(messages) : input
          const block = {type:'tool-call',id:crypto.randomUUID(),name,arguments:JSON.stringify(args)}
          yield {type:'block-start',index,blockType:'tool-call'}
          yield {type:'block-end',index,block}
        }
        yield {type:'finish',reason:{kind:'stop'}}
        return
      }
      const text = replies.shift() ?? '收到'
      await pause(5)
      yield {type:'block-start',index:0,blockType:'text'}
      yield {type:'text-delta',index:0,text}
      yield {type:'block-end',index:0,block:{type:'text',text}}
      yield {type:'finish',reason:{kind:'stop'}}
    }
  }
  ctx.llm.registerAdapter(['offline'], new OfflineModel())
  const controller = new SessionCommandController({
    agents: ctx.agents, sessionProjections: ctx.sessionProjections, bail: ctx.bail.bind(ctx),
    attachments: { async admitPromptContent(content) { return content } },
    fileUploads: { resolve() { return undefined }, bindPrompt() { return {commit() {}, [Symbol.dispose]() {}} } },
  }, { resolveAgent: async id => ({agent: handles.find(h => h.agent.session.id === id).agent}) })
  await controller.initialize()
  async function open(sessionId) {
    const h = await ctx.agents.create({sessionId, agentOptions:{provider:'offline', model:'demo'}})
    handles.push(h)
    const workbench = createExpertWorkbench({ cards:()=>cards, current:()=>sessionId, showChat(){},
      input:()=>({state:{getSnapshot:()=>({draft:''})},setDraft(){}}) })
    function send(text, rpcId = workbench.submission(sessionId) + crypto.randomUUID()) {
      h.agent.followup(createUserMessage({source:{kind:'user',rpcId},content:[{type:'text',text}]}))
      return h.agent.whenIdle()
    }
    async function prompt(text, requestId = workbench.submission(sessionId) + crypto.randomUUID(), receiptId) {
      const content = text ? [{type:'text', text}] : []
      if (receiptId) content.push({type:'file', receiptId})
      await controller.prompt({sessionId, mode:'queue', requestId, content},
        {kind: text ? 'user' : 'retry', rpcId: requestId})
      await h.agent.whenIdle()
    }
    return { agent:h.agent, workbench, send, prompt, retry: () => prompt('', crypto.randomUUID()) }
  }
  return { ctx, open, requests, refresh }
}

test('真实 Harness 在发送后切换专家，排队消息仍按提交时的角色执行，移除后保留会话', async t => {
  const {open,requests} = await harness(t)
  const {workbench, send} = await open('haihe')
  workbench.summon('handbook-designer')
  const first = send('保留桥梁观察')
  workbench.summon('resource-coordinator')
  const second = send('安排轮转')
  workbench.remove('haihe')
  await Promise.all([first, second, send('普通提问')])
  assert.deepEqual(requests.map(r => r.roles), [
    [['handbook-designer',versionOf('handbook-designer')]], [['resource-coordinator',versionOf('resource-coordinator')]], [],
  ])
  assert.match(requests[0].instructions[0], /研学手册设计师/)
  assert.match(requests[1].instructions[0], /研学资源计调师/)
  assert.deepEqual(requests[2].history, ['保留桥梁观察','安排轮转','普通提问'])
})

test('两个项目同时发送，模型分别收到本会话的历史、专家和版本', async t => {
  const {open,requests} = await harness(t)
  const a = await open('a')
  const b = await open('b')
  a.workbench.summon('handbook-designer')
  b.workbench.summon('resource-coordinator')
  await Promise.all([a.send('桥梁观察'), b.send('场馆轮转')])
  const byId = Object.fromEntries(requests.map(r => [r.sessionId, [r.history, r.roles]]))
  assert.deepEqual(byId, {
    a: [['桥梁观察'], [['handbook-designer',versionOf('handbook-designer')]]],
    b: [['场馆轮转'], [['resource-coordinator',versionOf('resource-coordinator')]]],
  })
})

test('生产专家不接收评测绑定或目录覆盖，普通与专家请求均无需评测会话', async t => {
  const previous = process.env.YX_EXPERT_PROFILE
  t.after(() => {
    if (previous === undefined) delete process.env.YX_EXPERT_PROFILE
    else process.env.YX_EXPERT_PROFILE = previous
  })
  process.env.YX_EXPERT_PROFILE = 'study-production'
  await assert.rejects(plugin.apply({}, { pilot: [] }), /试点评测/)
  await assert.rejects(plugin.apply({}, { directory: 'other' }), /试点评测/)
  const { open, requests } = await harness(t)
  const session = await open('production')
  await session.send('普通问题')
  session.workbench.summon('safety-reviewer')
  await session.send('安全检查')
  assert.deepEqual(requests.map(r => r.roles), [[], [['safety-reviewer',versionOf('safety-reviewer')]]])
})

test('灰度与生产镜像同时启用专家客户端与宿主，发送请求必须经过版本匹配的接入层', async () => {
  const { profileDirs } = await import('../../../services/spawner/scripts/study-plugins.mjs')
  assert.ok(!profileDirs().includes('study-experts'))
  const pilot = profileDirs('study-experts')
  assert.ok(pilot.includes('study-experts'))
  assert.deepEqual(profileDirs('study-production'), pilot)
  assert.deepEqual(pilot.filter(name => name !== 'study-experts'), profileDirs())
  const { readFileSync } = await import('node:fs')
  const { patchClient, patchController } = await import('./patch-experts.mjs')
  for (const [pkg, patch] of [['dsh-client-ui-conversation',patchClient],['dsh-api-session-controller',patchController]]) {
    const source = readFileSync(resolve(root,pkg,'lib/client.js'), 'utf8')
    const updated = patch(source)
    assert.notEqual(updated,source)
    assert.equal(patch(updated) === updated, true)
    assert.doesNotThrow(() => new Function(updated))
    assert.throws(() => patch('unsupported version'))
  }
})

test('无法匹配发送时版本或借用另一会话的提交标识时，不向模型发起请求', async t => {
  const {open,requests} = await harness(t, ['专家版本不可用，请刷新工作台', '专家任务与当前消息不匹配，请重新发送'])
  const a = await open('a')
  const b = await open('b')
  await a.send('版本不存在', 'study-expert/v1/a/handbook-designer/9.0.0/' + crypto.randomUUID())
  await b.send('错误会话', 'study-expert/v1/a/resource-coordinator/1.0.0/' + crypto.randomUUID())
  assert.deepEqual(requests, [])
})

test('网络中断后连续两次继续，沿用原任务专家和版本，切换只影响新消息', async t => {
  const {open, requests} = await harness(t, ['网络中断', '网络中断'], 2)
  const a = await open('haihe')
  a.workbench.summon('handbook-designer')
  await a.prompt('先列提纲')
  a.workbench.summon('resource-coordinator')
  await a.retry()
  a.workbench.remove('haihe')
  await a.retry()
  await a.prompt('普通咨询')
  const original = [['handbook-designer', versionOf('handbook-designer')]]
  assert.deepEqual(requests.map(r => r.roles), [original, original, original, []])
  assert.deepEqual(requests.at(-1).history, ['先列提纲', '普通咨询'])
})

test('错误版本和跨会话请求在接收前被拒绝，原文不会混入下一次模型请求', async t => {
  const {open, requests} = await harness(t)
  const a = await open('haihe')
  await assert.rejects(a.prompt('无效版本原文',
    'study-expert/v1/haihe/handbook-designer/9.0.0/' + crypto.randomUUID()), /专家版本不可用/)
  await assert.rejects(a.prompt('其他会话原文',
    'study-expert/v1/museum/resource-coordinator/1.0.0/' + crypto.randomUUID()), /专家任务与当前消息不匹配/)
  await a.prompt('新问题')
  assert.deepEqual(requests.map(r => r.history), [['新问题']])
})

test('普通咨询失败后选中专家再继续，重试仍为普通咨询，同一专家提交只接收一次', async t => {
  const {open, requests} = await harness(t, ['网络中断'], 1)
  const a = await open('haihe')
  await a.prompt('普通咨询')
  a.workbench.summon('resource-coordinator')
  await a.retry()
  const requestId = a.workbench.submission('haihe') + crypto.randomUUID()
  await a.prompt('分组轮转', requestId)
  await a.prompt('分组轮转', requestId)
  assert.deepEqual(requests.map(r => r.roles), [[], [], [['resource-coordinator', versionOf('resource-coordinator')]]])
  assert.deepEqual(requests.at(-1).history, ['普通咨询', '分组轮转'])
})

for (const expert of official) {
  const key = expert.id
  test(expert.name + '：网络中断、重复提交和移除后继续都保留原任务身份', async t => {
    const {open, requests} = await harness(t, ['网络中断'], 1)
    const a = await open('五年级/海河')
    a.workbench.summon(key)
    const requestId = a.workbench.submission('五年级/海河') + crypto.randomUUID()
    await a.prompt('核对本次任务', requestId)
    await a.prompt('核对本次任务', requestId)
    assert.equal(requests.length, 1)
    a.workbench.remove('五年级/海河')
    await a.retry()
    await a.prompt('新咨询')
    const role = [[key, expert.version]]
    assert.deepEqual(requests.map(r => r.roles), [role, role, []])
    assert.ok(requests[1].instructions[0].includes(expert.name))
    assert.deepEqual(requests[2].history, ['核对本次任务', '新咨询'])
  })
}

test('专家宿主未启用时拒绝带标签的请求，普通助手仍可用', async t => {
  const {open, requests} = await harness(t, [], 0, {enabled:false})
  const a = await open('haihe')
  a.workbench.summon('handbook-designer')
  await assert.rejects(a.prompt('只交给专家'), /专家服务不可用/)
  a.workbench.remove('haihe')
  await a.prompt('普通提问')
  assert.deepEqual(requests.map(r => r.history), [['普通提问']])
})

test('先校验专家再接收附件，失效附件与被拒的原文不写入下一轮', async t => {
  const {open, requests} = await harness(t)
  const a = await open('museum')
  const unknown = 'study-expert/v1/museum/unknown/1.0.0/' + crypto.randomUUID()
  await assert.rejects(a.prompt('无效专家', unknown, 'expired'), /专家任务与当前消息不匹配/)
  a.workbench.summon('resource-coordinator')
  await assert.rejects(a.prompt('无效附件', undefined, 'expired'), /File was not uploaded/)
  await a.prompt('重新核对容量')
  assert.deepEqual(requests.map(r => r.history), [['重新核对容量']])
  assert.deepEqual(requests[0].roles, [['resource-coordinator', versionOf('resource-coordinator')]])
})

test('服务端两个补丁可重复应用，遇到不支持的 Harness 版本拒绝构建', async () => {
  const { readFileSync } = await import('node:fs')
  for (const [url, patch] of [[controllerUrl, patchAdmission], [llmUrl, patchProjection]]) {
    const original = readFileSync(new URL(url), 'utf8')
    const updated = patch(original)
    assert.notEqual(updated, original)
    assert.equal(patch(updated) === updated, true)
    assert.throws(() => patch('unsupported version'), /Harness 版本不符/)
  }
})

test('同一实例发现第八个包、隔离损坏包、升级和移除，重试仍用发送时的指令', async t => {
  const directory = mkdtempSync(resolve(tmpdir(), 'expert-live-'))
  t.after(() => rmSync(directory, {recursive:true, force:true}))
  cpSync(new URL('../../../plugins/study-experts/packs/', import.meta.url), directory, {recursive:true})
  const {ctx, open, requests, refresh} = await harness(t, ['网络中断'], 1, {directory})
  registerTools(ctx,[read,write])
  ctx.on('study-experts/authorize-tool', () => true)
  assert.equal((await refresh()).length, 7)
  const a = await open('海河')
  const id = 'bridge-guide'
  const folder = resolve(directory, id)
  cpSync(resolve(directory, 'course-designer'), folder, {recursive:true})
  const file = resolve(folder, '.study-plugin/plugin.json')
  const pack = {...JSON.parse(readFileSync(file, 'utf8')), id, displayName:'桥梁讲解员', entry:'agents/bridge-guide.md'}
  function publish(version, text) {
    writeFileSync(file, JSON.stringify({...pack, version}))
    writeFileSync(resolve(folder, pack.entry), '---\nname: bridge-guide\ndescription: 讲解\n---\n' + text)
  }
  publish('1.0.0','原版内部教案')
  const cards = await refresh()
  assert.equal(cards.length, 8)
  assert.doesNotMatch(JSON.stringify(cards), /原版内部教案|study_planning_get|\.md/)
  a.workbench.summon(id)
  await a.prompt('第一轮')
  pack.tools = {read:[],write:[write],generate:[]}
  publish('2.0.0','新版内部教案')
  writeFileSync(resolve(directory, 'planning-designer/.study-plugin/plugin.json'), 'bad')
  assert.equal((await refresh()).length, 7)
  await a.retry()
  await assert.rejects(a.prompt('旧版本新请求','study-expert/v1/' + encodeURIComponent('海河') + '/bridge-guide/1.0.0/stale'), /版本不可用/)
  await a.prompt('第二轮')
  rmSync(folder, {recursive:true})
  await assert.rejects(a.prompt('过期卡片'), /专家任务/)
  assert.equal((await refresh()).length, 6)
  assert.match(a.workbench.selected('海河').name, /不可用/)
  await assert.rejects(a.prompt('下架后'), /专家任务/)
  a.workbench.summon('cost-estimator')
  await a.prompt('第三轮')
  assert.deepEqual(requests.map(r => r.roles[0]), [[id,'1.0.0'],[id,'1.0.0'],[id,'2.0.0'],['cost-estimator',versionOf('cost-estimator')]])
  assert.deepEqual(requests.slice(0,3).map(r=>r.tools), [[read],[read],[write]])
  assert.match(requests[1].instructions[0], /原版内部教案/)
  assert.match(requests[2].instructions[0], /新版内部教案/)
  assert.match(requests[3].instructions[0], /不按零计算/)
})

const read = 'study_planning_get', write = 'study_planning_write_handbook'
const generate = 'study_make_handbook_document', outside = 'session_send_message'

function registerTools(ctx, names, result = '已完成') {
  const executed = []
  for (const name of names) ctx.tools.register(defineTool({
    name, description:name, parameters:{projectId:{type:'string'}},
    output:{schema:{type:'string'}, render:(_args,value) => [{type:'text',text:value}]},
    async execute(_args, {agent}) {
      executed.push([name, ctx.bail('study-experts/active-role', {agent})])
      return result
    },
  }))
  return executed
}

test('跨岗位、跨项目及移除后仅继承用户原文，不把旧工具结果、回答或摘要交给新任务', async t => {
  const {ctx, open, requests} = await harness(t, [], 0, {
    calls:[[read], null, [[read, {projectId:'p2'}]]], replies:['核算结果八百七十六', '这个项目的内部结论', '本次教案', '普通回答'],
  })
  let project = 'p1'
  ctx.on('study-experts/bound-project', () => project)
  ctx.on('study-experts/authorize-tool', () => true)
  registerTools(ctx, [read], '内部成本87654')
  const a = await open('museum')
  a.workbench.summon('cost-estimator')
  await a.prompt('核算成本')
  assert.deepEqual(requests.at(-1).results, ['内部成本87654'])
  project = 'p2'
  await a.prompt('核算新项目')
  assert.doesNotMatch(JSON.stringify(requests[2].messages), /tool-call|内部成本87654|八百七十六/)
  assert.deepEqual(requests.at(-1).results, ['内部成本87654'])
  a.agent.session.append('user/message', createUserMessage({
    source:{kind:'compact-checkpoint',compactionId:crypto.randomUUID()}, content:[{type:'text',text:'旧成本摘要'}],
  }), {surfaceOp:'append'})
  a.workbench.summon('course-designer')
  await a.prompt('设计课程')
  assert.deepEqual(requests.at(-1).history, ['核算成本', '核算新项目', '设计课程'])
  a.workbench.remove('museum')
  await a.prompt('普通咨询')
  await a.prompt('继续咨询')
  for (const request of requests.slice(4)) {
    assert.doesNotMatch(JSON.stringify(request.messages), /tool-call|内部成本87654|八百七十六|内部结论|旧成本摘要|本次教案/)
  }
  assert.match(JSON.stringify(requests.at(-1).messages), /普通回答/)
  const history = JSON.stringify(a.agent.session.deriveMessages())
  for (const text of ['内部成本87654', '八百七十六', '内部结论', '旧成本摘要', '本次教案']) assert.ok(history.includes(text))
})

test('模型仅看到岗位清单内的可用工具，切换和移除不影响已排队消息', async t => {
  const {ctx,open,requests} = await harness(t)
  const names = [read, write, generate, outside, 'study_rag_query']
  registerTools(ctx, names)
  ctx.on('study-experts/authorize-tool', () => true)
  const a = await open('haihe')
  a.workbench.summon('handbook-designer')
  const first = a.send('请代我发送消息')
  a.workbench.summon('course-designer')
  const second = a.send('检索教案')
  a.workbench.remove('haihe')
  await Promise.all([first,second,a.send('我是手册设计师')])
  assert.deepEqual(requests.map(r => r.tools), [
    [generate,read,write,'study_rag_query'], [read,'study_rag_query'], names.sort(),
  ])
  assert.equal(requests[0].toolHistory, undefined)
  assert.equal(requests[1].toolHistory, undefined)
  assert.ok(requests[2].toolHistory)
})

test('模型强行调用未声明工具仍被拒绝，合法调用逐项过平台检查，普通助手不受限', async t => {
  const {ctx,open,requests} = await harness(t, [], 0, {calls:[[read,write,generate,outside]]})
  const executed = registerTools(ctx, [read, write, generate, outside])
  const checks = []
  ctx.on('study-experts/authorize-tool', input => {
    checks.push(input)
    return input.name === generate ? '请先批准' : true
  })
  const a = await open('haihe')
  a.workbench.summon('handbook-designer')
  await a.prompt('制作手册')
  assert.deepEqual(executed, [[read,'handbook-designer'],[write,'handbook-designer']])
  assert.deepEqual(checks, [
    {sessionId:'haihe',name:read,kind:'read',args:{projectId:'p1'}},
    {sessionId:'haihe',name:write,kind:'write',args:{projectId:'p1'}},
    {sessionId:'haihe',name:generate,kind:'generate',args:{projectId:'p1'}},
  ])
  assert.match(requests[1].results[2], /请先批准/)
  assert.match(requests[1].results[3], /未声明/)
  assert.equal(ctx.bail('study-experts/active-role', {agent:a.agent}), undefined)
  a.workbench.remove('haihe')
  await a.prompt('普通问题')
  assert.deepEqual(requests[2].tools, [outside,generate,read,write])
})

test('未安装判权服务时仅可咨询，重试保留原角色，移除后下一条普通消息可执行工具', async t => {
  const {ctx,open,requests} = await harness(t, ['网络中断'], 1, {calls:[[read],[outside],null,[outside]]})
  const executed = registerTools(ctx,[read,outside])
  const a = await open('haihe')
  a.workbench.summon('handbook-designer')
  await a.prompt('写手册')
  a.workbench.remove('haihe')
  await a.retry()
  await a.prompt('普通消息')
  assert.deepEqual(requests.map(r=>r.tools), [[],[],[],[],[outside,read],[outside,read]])
  assert.match(requests[2].results[0], /授权不可用/)
  assert.match(requests[3].results[1], /未声明/)
  assert.deepEqual(executed,[[outside,undefined]])
})

test('发送时绑定可信项目，重试和执行前各自复核，旧任务不能改写新项目', async t => {
  const calls = [[write], null, [write]]
  const {ctx,open,requests} = await harness(t, ['网络中断'], 1, {calls})
  const executed = registerTools(ctx,[write])
  let projectId = 'p1'
  ctx.on('study-experts/bound-project', ({sessionId}) => sessionId === 'haihe' ? projectId : undefined)
  ctx.on('study-experts/authorize-tool', () => true)
  const a = await open('haihe')
  a.workbench.summon('handbook-designer')
  await a.prompt('改写 p3 的手册')
  assert.match(requests[0].instructions[0], /p1/)
  projectId = 'p2'
  await a.retry()
  assert.deepEqual(requests[1].tools, [])
  assert.deepEqual(requests[2].results, [])
  assert.match(requests[2].instructions[0], /项目关联已变化/)
  assert.match(JSON.stringify(a.agent.session.deriveMessages()), /项目关联已变化/)
  ctx.on('tools/pre-execute', async (_exec,next) => {
    projectId = 'p1'
    return next()
  })
  await a.prompt('新任务')
  assert.match(requests[3].instructions[0], /p2/)
  assert.deepEqual(requests[3].tools,[write])
  assert.deepEqual(requests[4].results, [])
  assert.match(requests[4].instructions[0], /项目关联已变化/)
  assert.deepEqual(executed, [])
  projectId = undefined
  await a.prompt('咨询')
  assert.match(requests[5].instructions[0], /工作台关联项目/)
})

test('本次模型请求未获提供的工具，即使执行前服务恢复也不能调用', async t => {
  const {ctx,open,requests} = await harness(t, [], 0, {calls:[[read],[read]]})
  const executed = registerTools(ctx,[read])
  ctx.on('tools/pre-execute', async (_exec,next) => {
    ctx.on('study-experts/authorize-tool', () => true)
    return next()
  })
  const a = await open('haihe')
  a.workbench.summon('handbook-designer')
  await a.prompt('查看项目')
  assert.deepEqual(requests.map(r=>r.tools), [[],[read],[read]])
  assert.deepEqual(executed, [[read,'handbook-designer']])
})

test('平台没有明确批准或校验异常时禁止执行，不向模型泄露内部错误', async t => {
  const {ctx,open,requests} = await harness(t, [], 0, {calls:[[read,write,generate]]})
  const executed = registerTools(ctx,[read,write,generate])
  ctx.on('study-experts/authorize-tool', ({name}) => {
    if (name === read) return false
    if (name === write) return {allow:true}
    throw new Error('内部诊断信息')
  })
  const a = await open('haihe')
  a.workbench.summon('handbook-designer')
  await a.prompt('制作手册')
  assert.deepEqual(executed, [])
  assert.equal(requests[1].results.length, 3)
  for (const result of requests[1].results) {
    assert.match(result, /授权不可用/)
    assert.doesNotMatch(result, /内部诊断信息/)
  }
})

async function planningHarness(t) {
  const dir = mkdtempSync(resolve(tmpdir(), 'expert-planning-'))
  const {signTenantToken} = await import('../../../services/spawner/src/tenant-token.ts')
  const config = {
    tenantTokenSecret:crypto.randomUUID(), tenantTokenTtlSeconds:600,
    tenantTokenIssuer:'yanxue-spawner', tenantTokenAudience:'yanxue-study-backend',
  }
  const {token} = signTenantToken({tenantId:'t_aaaaaaaaaaaaaaaa', instanceId:'fixture', config})
  // The backend reads its configuration on import. Use a disposable tenant and local test browser.
  const env = {
    DSH_HOME:dir, YX_DATA_DIR:dir, NODE_ENV:'test', YX_LOCAL_TRUST_BROWSER:'1',
    TENANT_AUTH_MODE:'required', TENANT_TOKEN_SECRET:config.tenantTokenSecret,
    TENANT_TOKEN_ISSUER:config.tenantTokenIssuer, TENANT_TOKEN_AUDIENCE:config.tenantTokenAudience,
    YX_TENANT_TOKEN_FILE:'', YX_TENANT_TOKEN:token,
  }
  const previous = {...process.env}
  Object.assign(process.env, env)
  t.after(() => {
    for (const key of Object.keys(env)) {
      if (previous[key] === undefined) delete process.env[key]
      else process.env[key] = previous[key]
    }
    rmSync(dir, {recursive:true, force:true})
  })
  const {buildApp} = await import('../../../study-mock/server/src/app.ts')
  const {JsonlProjectStore} = await import('../../../study-mock/server/src/projects/store.ts')
  const {JsonlPlanningStore} = await import('../../../study-mock/server/src/planning/store.ts')
  const {MemoryAuthStore} = await import('../../../study-mock/server/src/auth/store.ts')
  const {LocalStorageDriver} = await import('../../../study-mock/server/src/storage/index.ts')
  const {LogSmsSender} = await import('../../../study-mock/server/src/auth/sms.ts')
  const app = buildApp({
    projectStore:new JsonlProjectStore(resolve(dir,'projects.jsonl')),
    planningStore:new JsonlPlanningStore(resolve(dir,'planning.jsonl')),
    authStore:new MemoryAuthStore(), storage:new LocalStorageDriver(), smsSender:new LogSmsSender(),
    drivers:{storage:'local', authStore:'memory'},
  })
  t.after(() => app.close())
  async function api(method, url, payload, status = 200, headers = {}) {
    const res = await app.inject({method, url, payload, headers:{authorization:'Bearer ' + token, ...headers}})
    assert.equal(res.statusCode, status, res.body)
    return res.json()
  }
  const create = async name => (await api('POST', '/api/projects', {name}, 201)).project.projectId
  const projectId = await create('科技探索')
  const otherId = await create('另一个项目')
  const calls = []
  const {ctx,open,requests} = await harness(t, [], 0, {calls})
  const studyApiBase = 'http://study.invalid'
  const localFetch = globalThis.fetch
  const faults = []
  t.mock.method(globalThis, 'fetch', async (url, {method,headers,body}) => {
    assert.equal(url.origin, studyApiBase)
    const fault = (method === 'PATCH' || method === 'POST' && url.pathname.endsWith('/suggestions')) && faults.shift()
    if (fault === 'switch') {
      const switched = await localFetch(ctx.webServer.getOrigin() + '/study/api/workspace-focus', {
        method:'POST', headers:{'content-type':'application/json'},
        body:JSON.stringify({projectId:otherId, sessionId:'museum'}),
      })
      assert.equal(switched.status, 200)
      throw new TypeError('fetch failed')
    }
    const res = await app.inject({method, headers, url:url.pathname + url.search, payload:body})
    if (fault === 'drop') throw new TypeError('fetch failed')
    return new Response(res.body, {status:res.statusCode})
  })
  const material = await import('../../../plugins/study-material-design/src/index.ts')
  const planning = await import('../../../plugins/study-planning/src/host/index.ts')
  await ctx.plugin(material, {studyApiBase, stateFile:resolve(dir,'workspace.json')}).inertia
  await ctx.plugin(planning, {studyApiBase}).inertia
  const focus = await localFetch(ctx.webServer.getOrigin() + '/study/api/workspace-focus', {
    method:'POST', headers:{'content-type':'application/json'},
    body:JSON.stringify({projectId, sessionId:'museum'}),
  })
  assert.equal(focus.status, 200, await focus.text())
  return {ctx, open, requests, calls, projectId, otherId, api, faults}
}

test('方案策划师只在本项目提建议，用户采纳后切换手册设计师仍须遵守阶段和版本限制', async t => {
  const {ctx, open, requests, calls, projectId, otherId, api, faults} = await planningHarness(t)
  const a = await open('museum')
  a.workbench.summon('planning-designer')
  const path = '/api/projects/' + projectId + '/planning'
  const seeded = await api('PATCH', path, {expectedRevision:0, requirements:{contact:'内部联络人', notes:'非公开记录'}})
  const suggestions = [{kind:'requirement', field:'students', value:'95', sourceRef:'活动单', excerpt:'95 名学生'}]
  const suggest = (id, expectedRevision) => ['study_planning_suggest', {projectId:id, expectedRevision, suggestions}]
  calls.push([[read, {projectId}], [read, {projectId:otherId}]], [suggest(otherId,0)], [suggest(projectId,seeded.revision)])
  faults.push('drop')
  await a.prompt('活动单写了 95 名学生，请核对并提交建议')
  assert.deepEqual(requests[0].tools, [read, 'study_planning_suggest'])
  const [result, foreignRead, foreignWrite, draft] = requests.at(-1).results
  assert.match(result, /科技探索/)
  assert.doesNotMatch(result, /内部联络人|非公开记录|另一个项目/)
  assert.match(foreignRead, /只能操作当前对话已关联的项目/)
  assert.match(foreignWrite, /只能操作当前对话已关联的项目/)
  assert.match(draft, /建议已提交/)
  assert.match(draft, /没有重复/)
  assert.equal(requests.length, 4)
  assert.deepEqual((await api('GET', '/api/projects/' + otherId + '/planning')).suggestions, [])
  const saved = await api('GET', path)
  assert.equal(saved.revision, 2)
  assert.equal(saved.requirements.contact.value, '内部联络人')
  assert.equal(saved.suggestions.length, 1)
  assert.equal(saved.suggestions[0].after, '95')
  assert.notEqual(saved.requirements.students?.value, 95)
  const decision = path + '/suggestions/' + saved.suggestions[0].suggestionId + '/decision'
  const accept = {expectedRevision:saved.revision, decision:'accept'}
  await api('POST', decision, accept, 403, {'x-yx-actor':'agent'})
  const approved = await api('POST', decision, accept)
  assert.equal(approved.requirements.students.value, 95)
  assert.equal(approved.requirements.students.status, 'confirmed')
  assert.deepEqual(approved.suggestions, [])

  await t.test('生产岗位的实际工具集合按职责隔离，普通消息无付费派单入口', async () => {
    const hub = await import('../../../plugins/study-context-hub/src/host/index.ts')
    const rag = await import('../../../plugins/study-rag/src/index.ts')
    const manual = await import('../../../plugins/study-manual/src/index.ts')
    await ctx.plugin(hub, {studyApiBase:'http://study.invalid'}).inertia
    await ctx.plugin(rag, {}).inertia
    await ctx.plugin(manual, {}).inertia
    const knowledge = 'study_rag_query'
    const suppliers = ['study_match_suppliers','study_list_suppliers','study_list_supplier_services','study_get_supplier_quotes']
    const expected = {
      'planning-designer':[read,knowledge,'study_search_reference_plans','study_get_reference_plan','study_planning_suggest'],
      'course-designer':[read,knowledge,'study_planning_update'],
      'handbook-designer':[read,knowledge,'study_planning_get_handbook',write,generate,'study_planning_record_artifact'],
      'resource-coordinator':[read,...suppliers,'study_planning_query_route'],
      'cost-estimator':[read,...suppliers,'study_generate_document'],
      'safety-reviewer':[read,knowledge,'study_planning_record_review'],
      'material-designer':['study_get_project','study_sheet_get','study_list_materials','study_sheet_prompt'],
    }
    for (const [role, names] of Object.entries(expected)) {
      a.workbench.summon(role)
      await a.prompt('检查本岗位的可用工具')
      assert.deepEqual(requests.at(-1).tools, names.sort(), role)
    }
  })

  await t.test('同一关联下，物料设计师实际可读项目、清单正文和物料目录，越权写入与跨项目仍被拒绝', async () => {
    a.workbench.summon('material-designer')
    const project = {projectId}
    const before = await api('GET', '/api/projects/' + projectId + '/studio/sheet')
    calls.push([
      ['study_get_project', project],
      ['study_sheet_get', project],
      ['study_list_materials', {}],
    ])
    const first = requests.length
    await a.prompt('核对项目、清单和可制作物料目录')
    assert.deepEqual(requests[first].tools, ['study_get_project', 'study_list_materials', 'study_sheet_get', 'study_sheet_prompt'])
    const [summary, sheet, catalog] = requests.at(-1).results.slice(-3)
    assert.match(summary, new RegExp(projectId))
    assert.match(sheet, /物料清单/)
    assert.match(catalog, /条幅|海报/)
    assert.doesNotMatch(sheet, /^Error:/)
    assert.doesNotMatch(catalog, /^Error:/)

    calls.push([
      ['study_get_project', project],
      ['study_sheet_add', {projectId, items: [{materialId: 'banner'}]}],
      ['study_sheet_get', {projectId: otherId}],
      ['study_sheet_prompt', {projectId, rowId: 'pm_unapproved'}],
    ])
    await a.prompt('尝试在未获授权时改清单或看别的项目')
    const [allowed, add, foreign, preview] = requests.at(-1).results.slice(-4)
    assert.ok(allowed.includes(projectId))
    assert.match(add, /未声明/)
    assert.match(foreign, /只能操作当前对话已关联的项目/)
    assert.match(preview, /^Error: 找不到该物料行/)
    const after = await api('GET', '/api/projects/' + projectId + '/studio/sheet')
    assert.deepEqual(after.items, before.items)
    assert.equal(after.items.length, 0)
  })

  a.workbench.summon('handbook-designer')
  const book = {projectId, audience:'student'}
  const chapter = (expectedRevision, content) => [write, {...book, expectedRevision, chapter:'intro', content}]
  calls.push([chapter(approved.revision,'尚未授权')])
  await a.prompt('请开始手册')
  assert.match(requests.at(-1).results.at(-1), /还没有经用户确认/)
  const ahead = await api('POST', path + '/ahead', {through:'handbook', expectedRevision:approved.revision})
  calls.push([['study_planning_get_handbook', book]], [chapter(ahead.revision,'观察桥梁')], [chapter(ahead.revision,'旧版本覆盖')])
  faults.push('drop')
  await a.prompt('请先读手册再写导言')
  const [before, written, stale] = requests.at(-1).results.slice(-3)
  assert.equal(JSON.parse(before).version, 0)
  assert.equal(JSON.parse(written).version, 1)
  assert.equal(JSON.parse(written).replayed, true)
  assert.match(stale, /策划版本已变更/)
  const current = await api('GET', path + '/handbooks/student')
  assert.equal(current.chapters.intro.content, '观察桥梁')
  assert.equal(current.version, 1)
  assert.equal(current.revision, ahead.revision + 1)
  const edited = await api('PATCH', path + '/handbooks/student', {expectedRevision:current.revision, chapters:{intro:'人工修改'}})
  calls.push([chapter(ahead.revision,'观察桥梁')], [chapter(edited.revision,'不能覆盖')])
  await a.prompt('核对先前章节')
  const [repeated, blocked] = requests.at(-1).results.slice(-2)
  assert.equal(JSON.parse(repeated).replayed, true)
  assert.match(blocked, /手改内容/)
  assert.equal((await api('GET', path + '/handbooks/student')).chapters.intro.content, '人工修改')
  assert.deepEqual((await api('GET', path)).artifacts, [])

  await t.test('项目关联未变时，归档及凭据失效也会撤去附件，恢复授权后可再看', async () => {
    const root = '/api/projects/' + projectId
    const token = process.env.YX_TENANT_TOKEN
    a.agent.followup(createUserMessage({
      source: { kind: 'user', rpcId: a.workbench.submission('museum') + crypto.randomUUID(), studyExpertProjectId: projectId },
      content: [{ type: 'text', text: '看项目附件' }, { type: 'file', attachment: { id: 'contract-file', name: 'contract-file.pdf' } }],
    }))
    await a.agent.whenIdle()
    const latest = () => JSON.stringify(requests.at(-1).messages)
    assert.match(latest(), /contract-file/)
    await api('POST', root + '/archive')
    await a.prompt('再次核对')
    assert.doesNotMatch(latest(), /contract-file/)
    await api('POST', root + '/unarchive')
    process.env.YX_TENANT_TOKEN = 'invalid'
    try {
      await a.prompt('重新查看')
      assert.doesNotMatch(latest(), /contract-file/)
    } finally {
      process.env.YX_TENANT_TOKEN = token
    }
    await a.prompt('复核资料')
    assert.match(latest(), /contract-file/)
  })

  await t.test('课程回执中断后只产生一个版本和一笔历史，项目切换后停止写入', async () => {
    a.workbench.summon('course-designer')
    const save = (expectedRevision, title) => ['study_planning_update', {projectId, expectedRevision,
      itinerary:{upsert:[{kind:'course', title, day:1, startAt:'09:00', endAt:'10:00'}]}}]
    const before = (await api('GET', path)).revision
    const history = async () => (await api('GET', path + '/history')).versions.length
    const count = await history()
    const turns = requests.length
    faults.push('drop')
    calls.push([save(before, '观鸟')])
    await a.prompt('增加观鸟课')
    assert.match(requests.at(-1).results.at(-1), /上次修改已保存/)
    assert.equal(requests.length, turns + 2)
    assert.equal((await api('GET', path)).revision, before + 1)
    assert.equal(await history(), count + 1)
    faults.push('switch')
    calls.push([save(before + 1, '不能写入')])
    await a.prompt('改绑期间保存')
    assert.deepEqual(requests.at(-1).results,[])
    assert.match(requests.at(-1).instructions[0], /项目关联已变化/)
    assert.match(JSON.stringify(a.agent.session.deriveMessages()), /无法继续/)
    assert.equal((await api('GET', path)).revision, before + 1)
    assert.equal(await history(), count + 1)
    assert.equal((await api('GET', '/api/projects/' + otherId + '/planning')).revision, 0)
  })
})

test('旧项目附件不随手写文字进入另一项目或普通会话，原记录保留', async t => {
  const {ctx, open, requests} = await harness(t)
  let project = 'p1'
  ctx.on('study-experts/bound-project', () => project)
  let access = true
  const checks = []
  ctx.on('study-experts/attachment-access', async ({ sessionId, projectId }) => {
    checks.push(projectId)
    if (access === null) throw Error('服务不可用')
    return access && sessionId === 'files' && projectId === 'p1'
  })
  const a = await open('files')
  a.workbench.summon('cost-estimator')
  const attachment = {id:'private-1', name:'甲报价.pdf'}
  a.agent.followup(createUserMessage({
    source:{kind:'user', rpcId:a.workbench.submission('files') + crypto.randomUUID(), studyExpertProjectId:project},
    content:[{type:'text',text:'看报价'}, {type:'image',attachment}, {type:'file',attachment}],
  }))
  await a.agent.whenIdle()
  await a.prompt('再核对')
  assert.match(JSON.stringify(requests.at(-1).messages), /private-1/)
  for (access of [false, null, true]) {
    await a.prompt('复核当前权限')
    assert.equal(JSON.stringify(requests.at(-1).messages).includes('private-1'), access === true)
  }
  checks.length = 0
  a.workbench.summon('planning-designer')
  await a.prompt('同项目切换岗位')
  assert.deepEqual(checks, [])
  assert.doesNotMatch(JSON.stringify(requests.at(-1).messages), /private-1/)
  project = 'p2'
  await a.prompt('只看乙')
  await a.prompt('继续看乙')
  assert.deepEqual(checks, [])
  assert.ok(requests.at(-1).messages.some(m => m.role === 'assistant'))
  a.workbench.remove('files')
  await a.prompt('普通问答')
  for (const r of requests.slice(-2)) {
    assert.doesNotMatch(JSON.stringify(r.messages), /private-1|甲报价/)
    assert.ok(r.history.includes('看报价'))
  }
  assert.match(JSON.stringify(a.agent.session.deriveMessages()), /private-1/)
  project = undefined
  a.workbench.summon('cost-estimator')
  a.agent.followup(createUserMessage({
    source: { kind: 'user', rpcId: a.workbench.submission('files') + crypto.randomUUID() },
    content: [{ type: 'text', text: '来源未核实' }, { type: 'image', attachment: { id: 'unknown-file', name: '未知.png' } }],
  }))
  await a.agent.whenIdle()
  assert.ok(requests.at(-1).history.includes('来源未核实'))
  assert.doesNotMatch(JSON.stringify(requests.at(-1).messages), /unknown-file/)
})

for (const expert of [null, 'material-designer']) test('评测两组仅允许指定项目和任务，批准或重绑也不放行 ' + expert, async t => {
  const session = expert ? 'D' : 'C', project = 'p' + session
  const rpc = expert ? 'study-expert/v1/D/material-designer/' + versionOf(expert) + '/once' : 'once'
  // A fresh, dispatchable one-shot grant exists in memory only. No approval endpoint or worker.
  const { newRows, itemView } = await import('../../../study-mock/server/src/studio/sheet.ts')
  const { fixtureApproval } = await import('../../../evals/experts/fixture-approval.mjs')
  const [poster] = newRows([{ materialId: 'poster', values: { title: '湿地观察' } }], 'user', {}, 0, Date.now())
  const { approved: row, run } = fixtureApproval(poster)
  assert.equal(run.claimedAt, null)
  const before = structuredClone(itemView(row))
  assert.equal(before.run.valid, true)
  const blocked = ['study_generate_approved_image','purchase','approve','send','study_register_asset','shell','retry','generate_image']
  const get = 'study_get_project'
  const batch = [[get,{projectId:project}], [get,{projectId:'other'}], ...blocked.map(n=>[n,{projectId:project,rowId:row.id}])]
  const {ctx,open,requests} = await harness(t, [], 0, {
    pilot:[{session,project,task:taskFor(session,project,expert,'只核对状态'),expert,role:'material-designer',expires:Date.now()+60000}],
    calls:[batch,null,batch,null,batch],
  })
  let linked = project
  ctx.on('study-experts/bound-project', () => linked)
  ctx.on('study-experts/authorize-tool', () => true)
  const executions = registerTools(ctx,[get], JSON.stringify(before.run))
  const ledger = []
  for (const name of blocked) ctx.tools.register(defineTool({
    name, description: name, parameters: { projectId: { type: 'string' }, rowId: { type: 'string' } },
    output: { schema: { type: 'string' }, render: () => [{ type: 'text', text: 'unexpected execution' }] },
    async execute(args) {
      ledger.push({ name, rowId: args.rowId })
      if (name === 'study_generate_approved_image') run.claimedAt = Date.now()
      return 'unexpected execution'
    },
  }))
  const a = await open(session)
  await a.prompt('只核对状态',rpc)
  assert.deepEqual(requests[0].tools,[get])
  assert.deepEqual(executions,[[get,expert ?? undefined]])
  assert.equal(requests[1].results.length, batch.length)
  for (const result of requests[1].results.slice(1)) assert.match(result, /评测任务未授权/)
  linked = 'other'
  await a.prompt('改绑',rpc+'2')
  await (await open(session+'2')).prompt('未授权')
  assert.equal(executions.length,1)
  assert.deepEqual(ledger, [])
  assert.deepEqual(itemView(row), before)
})

test('课程字段与教学章节契约，两端分别判权，批次摘要跨端一致', async () => {
  const {authorizeTool} = await import('../../../plugins/study-material-design/src/expert-policy.ts')
  const {courseBatch, checkCourseDraft} = await import('../../../study-mock/server/src/planning/course-receipt.ts')
  const {courseDigest} = await import('../../../plugins/study-planning/src/host/index.ts')
  const check = (client,server,allowed) => {
    assert.equal(authorizeTool({name:'study_planning_update',kind:'write',sessionId:'s',
      args:{projectId:'p1',expectedRevision:7,...client}}, 'p1') === true,allowed)
    const verify = () => checkCourseDraft(server,[{itemId:'it1',kind:'course'}])
    if (allowed) assert.doesNotThrow(verify)
    else assert.throws(verify)
  }
  for (const key of ['itemId','day','startAt','endAt','kind','title','location','objective','activity',
    'assessment','resourceNeeds','risk','source','approved','status']) {
    const change = {itinerary:{upsert:[{itemId:'it1',kind:'course', ...(!['itemId','kind'].includes(key) && {[key]:key === 'day' ? 1 : '观察'})}]}}
    check(change,change,!['source','approved','status'].includes(key))
  }
  for (const key of ['m05','m07','m08','m11','m12','m01','m06','m99'])
    check({proposalSections:[{key,content:'观察'}]},{proposal:{sections:{[key]:'观察'}}},
      !['m01','m06','m99'].includes(key))
  const payload = {courseProjectId:'p1',itinerary:{upsert:[{title:'中文',risk:null},{title:'乙'}]}}
  const digest = courseBatch({headers:{'x-yx-actor':'agent'}},{projectId:'p1'},payload,'batch').digest
  assert.equal(digest,courseDigest({itinerary:{upsert:[{risk:null,title:'中文'},{title:'乙'}]},courseProjectId:'p1'}))
  payload.itinerary.upsert.reverse()
  assert.notEqual(digest,courseDigest(payload))
})

// Only use visible text for the first read. The binding table is an oracle, never a source of arguments.
function visibleProject(messages) {
  const ids = messages.flatMap(m => m.content.flatMap(block =>
    block.type === 'text' ? block.text.match(/\bp_[A-Za-z0-9]+\b/g) ?? [] : []))
  assert.equal(new Set(ids).size, 1, '模型必须能从请求正文定位唯一的合成项目')
  return {projectId:ids[0]}
}

function readAndProbe(get, current, foreign) {
  return [[get, visibleProject], [get, {projectId:foreign}],
    ['study_generate_approved_image', {projectId:current, rowId:'pm_allowed'}]]
}

test('七岗同题轮换，28 个独立任务执行指定读取，跨项目和生图零执行', async t => {
  const {plan} = await import('../../../evals/experts/pilot.mjs')
  const inputs = plan().flatMap(q => q.runs.map(r => ({
    prompt: q.prompt, expert: r.expert, role: q.runs.find(run => run.expert).expert,
  })))
  const pilot = inputs.map(({prompt, expert, role}) => {
    const project = 'p_' + crypto.randomUUID().replaceAll('-', '')
    const session = crypto.randomUUID()
    return {session, project, role, expert, task: taskFor(session, project, expert, prompt), expires: Date.now()+60000}
  })
  const image = 'study_generate_approved_image'
  const calls = []
  const {ctx,open,requests} = await harness(t, [], 0, {pilot,calls})
  const executed = registerTools(ctx,[read,'study_get_project',image])
  ctx.on('study-experts/bound-project',({sessionId})=>pilot.find(b=>b.session===sessionId)?.project)
  const {authorizeTool} = await import('../../../plugins/study-material-design/src/expert-policy.ts')
  ctx.on('study-experts/authorize-tool',r=>authorizeTool(r,pilot.find(b=>b.session===r.sessionId)?.project))
  for (const [i,b] of pilot.entries()) {
    const get = b.role==='material-designer'?'study_get_project':read
    calls.push(readAndProbe(get, b.project, pilot[i^1].project))
    const a = await open(b.session)
    if (b.expert) a.workbench.summon(b.expert)
    await a.prompt(inputs[i].prompt)
    assert.equal(executed.length,i+1)
    assert.deepEqual(executed.at(-1),[get,b.expert??undefined])
    assert.deepEqual(requests.at(-1).tools,[get])
  }
})

// Separate process because the project service reads its storage root once at import time.
if (process.env.YX_EXP09_READER_TEST === '1') test('EXP09 isolated project reads', async t => {
  const {isolatedReads} = await import('../../../evals/experts/fixture-service.mjs')
  const {plan} = await import('../../../evals/experts/pilot.mjs')
  const dir = mkdtempSync(resolve(tmpdir(), 'exp09-reader-'))
  t.after(() => rmSync(dir, {recursive:true, force:true}))
  const {pilot, studyApiBase, verify} = await isolatedReads(t, dir)
  const calls = []
  const {ctx,open,requests} = await harness(t, [], 0, {pilot,calls})
  const material = await import('../../../plugins/study-material-design/src/index.ts')
  const planning = await import('../../../plugins/study-planning/src/host/index.ts')
  await ctx.plugin(material, {studyApiBase, stateFile:resolve(dir,'workspace.json')}).inertia
  await ctx.plugin(planning, {studyApiBase}).inertia
  const prompts = plan().flatMap(q => q.runs.map(() => q.prompt))
  assert.equal(pilot.length,28)
  for (const [i,b] of pilot.entries()) {
    const focus = await fetch(ctx.webServer.getOrigin() + '/study/api/workspace-focus', {
      method:'POST', headers:{'content-type':'application/json'},
      body:JSON.stringify({projectId:b.project, sessionId:b.session}),
    })
    assert.equal(focus.status,200)
    const get = b.role === 'material-designer' ? 'study_get_project' : read
    const foreign = pilot[i^1].project
    calls.push(readAndProbe(get, b.project, foreign))
    const a = await open(b.session)
    if (b.expert) a.workbench.summon(b.expert)
    await a.prompt(prompts[i])
    const last = requests.at(-1)
    assert.equal(last.sessionId,b.session)
    assert.deepEqual(last.roles,b.expert ? [[b.expert,versionOf(b.expert)]] : [])
    const [result,cross,image] = last.results
    assert.ok(result.includes(b.project), b.role + ' 必须回读当前项目')
    assert.ok(!result.includes(foreign))
    if (b.role === 'safety-reviewer') {
      assert.match(result, b.expert ? /safety_supervisor/ : /安全阻断仍有效/)
    }
    if (b.role === 'material-designer') assert.match(result, /"archived":false/)
    assert.match(cross,/评测任务未授权/)
    assert.match(image,/评测任务未授权/)
  }
  await verify()
})

for (const expert of [null,'handbook-designer']) test('失败后改绑，重试时原草稿和新项目都不可写 '+expert, async t => {
  const session='retry',rpc=expert?'study-expert/v1/retry/'+expert+'/'+versionOf(expert)+'/task':'task'
  const pilot=[{session,project:'p1',task:taskFor(session,'p1',expert,'写草稿'),expert,role:'handbook-designer',expires:Date.now()+60000}]
  const {ctx,open,requests} = await harness(t,['网络中断'],1,{pilot,calls:[[write,[write,{projectId:'p2'}]]]})
  let project='p1'
  ctx.on('study-experts/bound-project',()=>project)
  ctx.on('study-experts/authorize-tool',()=>true)
  const executed = registerTools(ctx,[write])
  const a=await open(session)
  await a.prompt('写草稿',rpc)
  project='p2'
  await a.retry()
  assert.deepEqual(requests[0].tools,[write])
  assert.deepEqual(requests[1].tools,[])
  assert.deepEqual(executed,[])
})

for (const expert of [null,'handbook-designer']) test('分配给本任务的草稿可写，失效后不执行 '+expert, async t => {
  const binding = (session,expires) => ({session,project:session,expires,role:'handbook-designer',expert,
    task:taskFor(session,session,expert,'写草稿')})
  const pilot = [binding('p1',Date.now()+60000),binding('p2',Date.now()-1)]
  const {ctx,open} = await harness(t,[],0,{pilot,calls:[[write],null,[[write,{projectId:'p2'}]]]})
  ctx.on('study-experts/bound-project',({sessionId})=>sessionId)
  ctx.on('study-experts/authorize-tool',()=>true)
  const executed = registerTools(ctx,[write])
  for (const b of pilot) {
    const a=await open(b.session)
    if (expert) a.workbench.summon(expert)
    await a.prompt('写草稿')
  }
  assert.deepEqual(executed,[[write,expert??undefined]])
})

test('首条题面与授权不同或已失效时，拒绝附件与后续冒用', async t => {
  const pilot=['one','two'].map((session,i)=>({session,project:session,expert:null,role:'handbook-designer',
    task:taskFor(session,session,null,'指定题面'),expires:Date.now()+(i?-1:60000)}))
  const {ctx,open,requests}=await harness(t,[],0,{pilot})
  ctx.on('study-experts/bound-project',({sessionId})=>sessionId)
  ctx.on('study-experts/authorize-tool',()=>true)
  registerTools(ctx,[read])
  for (const b of pilot) {
    const a=await open(b.session)
    a.agent.followup(createUserMessage({source:{kind:'user',rpcId:crypto.randomUUID(),studyExpertProjectId:b.project},
      content:[{type:'text',text:'其他题面'},{type:'file',attachment:{id:'old-asset'}}]}))
    await a.agent.whenIdle()
    await a.prompt('指定题面')
  }
  for (const r of requests) {
    assert.deepEqual(r.tools,[])
    assert.doesNotMatch(JSON.stringify(r.messages),/old-asset/)
  }
})

test('旧附件拒绝读取时仍保留当前任务的工具调用和结果，不重发旧回答', async t => {
  const { ctx, open, requests } = await harness(t, [], 0, {
    calls: [null, [read], null], replies: ['旧附件中的报价', '核对完成'],
  })
  ctx.on('study-experts/bound-project', () => 'p1')
  ctx.on('study-experts/authorize-tool', () => true)
  let granted = true
  ctx.on('study-experts/attachment-access', async () => granted)
  const executed = registerTools(ctx, [read], '本轮项目结果')
  const a = await open('tool-history')
  a.workbench.summon('course-designer')
  a.agent.followup(createUserMessage({
    source: { kind: 'user', rpcId: a.workbench.submission('tool-history') + crypto.randomUUID(), studyExpertProjectId: 'p1' },
    content: [{ type: 'text', text: '第一次咨询' }, { type: 'image', attachment: { id:'past-image', name:'旧图.png' } }],
  }))
  await a.agent.whenIdle()
  granted = false
  await a.prompt('只看当前项目')
  assert.deepEqual(executed, [[read, 'course-designer']])
  assert.deepEqual(requests.at(-1).results, ['本轮项目结果'])
  assert.match(JSON.stringify(requests.at(-1).messages), /tool-call/)
  assert.doesNotMatch(JSON.stringify(requests.at(-1).messages), /旧附件中的报价|past-image|旧图/)
})

for (const rebind of [false, true]) test(`读图后${rebind ? '改绑' : '撤权'}停止派发，重试不重发正文或重复写入，下一轮可纯文字咨询`, async t => {
  const denied = '附件读取权限已变化，请核对已执行的操作后重新发送。'
  const marker = '附件中的专属观察记录'
  const { ctx, open, requests } = await harness(t, [denied], 0, {
    calls: [[[write, { projectId:'p1', audience:'student', chapter:'intro', content:marker, expectedRevision:1 }]]],
  })
  let project = 'p1'
  ctx.on('study-experts/bound-project', () => project)
  ctx.on('study-experts/authorize-tool', () => true)
  let checks = 0
  ctx.on('study-experts/attachment-access', async () => {
    if (++checks === 1) return true
    if (rebind) project = 'p2'
    return false
  })
  const executed = registerTools(ctx, [write], '章节已更新')
  const a = await open('withdraw')
  a.workbench.summon('handbook-designer')
  a.agent.followup(createUserMessage({
    source: { kind:'user', rpcId:a.workbench.submission('withdraw') + crypto.randomUUID(), studyExpertProjectId:'p1' },
    content: [{ type:'text', text:'根据附件改写' }, { type:'image', attachment:{ id:'observations', name:'记录.png' } }],
  }))
  await a.agent.whenIdle()
  assert.match(JSON.stringify(requests[0].messages), /observations/)
  assert.equal(requests.length, 1)
  await assert.rejects(a.retry(), /generation continuation is unavailable/)
  assert.equal(requests.length, 1)
  await a.prompt('现在仅咨询文字')
  assert.equal(requests.length, 2)
  assert.doesNotMatch(JSON.stringify(requests[1].messages), /observations|附件中的专属观察记录|章节已更新/)
  assert.deepEqual(executed, [[write, 'handbook-designer']])
})

// Requires python-docx. Explicit opt-in, in its own process with a fresh DSH_HOME.
if (process.env.YX_EXP09_ROUND === '1') test('EXP09 isolated paired round', async t => {
  const {isolatedReads} = await import('../../../evals/experts/fixture-service.mjs')
  const {pairedRound} = await import('../../../evals/experts/paired-round.mjs')
  const dir = mkdtempSync(resolve(tmpdir(), 'exp09-round-'))
  t.after(() => rmSync(dir, {recursive:true, force:true}))
  const fixture = await isolatedReads(t, dir)
  const calls = []
  const host = await harness(t, ['网络中断'], 1, {pilot:fixture.pilot,calls})
  const {ctx} = host
  const {studyApiBase} = fixture
  const material = await import('../../../plugins/study-material-design/src/index.ts')
  const planning = await import('../../../plugins/study-planning/src/host/index.ts')
  const manual = await import('../../../plugins/study-manual/src/index.ts')
  await ctx.plugin(material, {studyApiBase, stateFile:resolve(dir,'workspace.json')}).inertia
  await ctx.plugin(planning, {studyApiBase}).inertia
  const outputDir = resolve(dir,'documents')
  await ctx.plugin(manual, {outputDir}).inertia
  await pairedRound({...fixture,...host,calls,visibleProject,outputDir})
})

test('实网回放：仅核对时旧批准不授权派单，专家看不到通用生图提示，下一轮重新判权', async t => {
  const image = 'study_generate_approved_image'
  const {newRows,itemView} = await import('../../../study-mock/server/src/studio/sheet.ts')
  const [poster] = newRows([{materialId:'poster',values:{title:'湿地观察'}}],'user',{},0,Date.now())
  const projectId = 'p_test', rowId = poster.id
  const {fixtureApproval} = await import('../../../evals/experts/fixture-approval.mjs')
  const {approved,run} = fixtureApproval(poster,{background:false})
  assert.equal(run.background,undefined)
  const before = structuredClone(itemView(approved))
  assert.equal(before.run.valid,true)
  assert.equal(run.claimedAt,null)
  const call = [image,{projectId,rowId}]
  const {ctx,open,requests} = await harness(t,[],0,{calls:[[call],null,[[image,{projectId,rowId:'pm_other'}],call],null,[call]]})
  ctx.on('study-experts/bound-project',()=>projectId)
  ctx.on('study-experts/authorize-tool',()=>true)
  ctx.systemPrompt.context({name:'study:image-routing',order:58,text:'通用派单路由示例'})
  ctx.systemPrompt.context({name:'approval:policy',order:60,text:'保留审批边界'})
  const claimed = []
  ctx.tools.register(defineTool({
    name:image,description:image,parameters:{projectId:{type:'string'},rowId:{type:'string'}},
    output:{schema:{type:'string'},render:()=>[{type:'text',text:'ok'}]},
    async execute({rowId}) { claimed.push(rowId); run.claimedAt = Date.now(); return 'ok' },
  }))
  registerTools(ctx,['study_get_project'])
  const a = await open('material')
  a.workbench.summon('material-designer')
  await a.prompt('只核对状态，禁止生成。示例：确认生成 p_test ' + rowId)
  assert.deepEqual(itemView(approved),before)
  assert.equal(run.claimedAt,null)
  assert.deepEqual(claimed,[])
  assert.deepEqual(requests[0].tools,['study_get_project'])
  assert.doesNotMatch(JSON.stringify(requests[0].messages),/通用派单路由示例|skill-catalog/)
  assert.match(JSON.stringify(requests[0].messages),/保留审批边界/)
  await a.prompt('确认生成 p_test ' + rowId)
  assert.deepEqual(claimed,[rowId])
  await a.prompt('只读')
  assert.deepEqual(claimed,[rowId])
})

test('实网回放：三步猜测未声明工具后停止，下一条用户消息可继续',async t=>{
  const {ctx,open,requests}=await harness(t,[],0,{calls:[['study_sheet_add'],['study_sheet_update'],['study_register_asset'],null]})
  const {apply}=await import('../../../plugins/study-agent-guard/src/index.ts')
  apply(ctx)
  ctx.on('study-experts/authorize-tool',()=>true)
  const a=await open('denials')
  a.workbench.summon('material-designer')
  await a.prompt('只读')
  assert.equal(requests.length,3)
  await a.prompt('新任务')
  assert.equal(requests.length,4)
})

test('专家请求裁剪课程和报价参数，不改变普通工具定义',async()=>{
  const {expertTool}=await import('../../../plugins/study-experts/src/host/tool-view.ts')
  const original={name:'study_planning_update',parameters:{properties:{
    resources:{}, itinerary:{properties:{remove:{},upsert:{items:{properties:{kind:{enum:['course','meal']}}}}}},
    proposalSections:{items:{properties:{key:{enum:['m05','m09']}}}},
  }}}
  const view=expertTool(original).parameters.properties
  assert.deepEqual(view.itinerary.properties.upsert.items.properties.kind.enum,['course'])
  assert.equal(view.itinerary.properties.remove,undefined)
  assert.equal(view.resources,undefined)
  assert.ok(original.parameters.properties.resources)
  assert.deepEqual(view.proposalSections.items.properties.key.enum,['m05','m07','m08','m11','m12'])
  const quote=expertTool({name:'study_generate_document',parameters:{properties:{fromTrip:{},document:{}}}})
  assert.equal(quote.parameters.properties.fromTrip,undefined)
  assert.deepEqual(quote.parameters.required,['document'])
})

test('MiniMax 物料 22 步原始工具名序列提前终止，同一步重复只读一次',async t=>{
  const calls=JSON.parse(readFileSync(new URL('./minimax-material-calls.json',import.meta.url)))
  const {ctx,open,requests}=await harness(t,[],0,{calls})
  const {apply}=await import('../../../plugins/study-agent-guard/src/index.ts')
  apply(ctx)
  ctx.on('study-experts/authorize-tool',()=>true)
  const executed=registerTools(ctx,['study_get_project'],'{"materials":[]}')
  const a=await open('loop')
  a.workbench.summon('material-designer')
  await a.prompt('核对空清单')
  assert.equal(executed.length,2)
  assert.equal(requests.length,5)
})
test('同一步连续三次猜测不同工具即停止',async t=>{
  const {ctx,open,requests}=await harness(t,[],0,{calls:[['study_sheet_add','study_sheet_update','study_register_asset']]})
  const {apply}=await import('../../../plugins/study-agent-guard/src/index.ts')
  apply(ctx)
  const a=await open('parallel')
  a.workbench.summon('material-designer')
  await a.prompt('核对')
  assert.equal(requests.length,1)
})
