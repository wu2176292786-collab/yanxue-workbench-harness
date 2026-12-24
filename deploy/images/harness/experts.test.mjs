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
const { SessionCommandController } = await use('dsh-api-session-controller')
const {LlmAdapter, LlmError, createUserMessage} = await use('dsh-llm')

async function harness(t, expectedErrors = [], failures = 0, {enabled = true, directory} = {}) {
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
  if (enabled) await ctx.plugin(plugin, {directory}).inertia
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
    async *stream({messages, sessionId}) {
      const user = messages.filter(m => m.source.kind === 'user')
      const roles = messages.filter(m => m.source.kind === 'study-expert')
      requests.push({ sessionId, history: user.map(m => m.content[0].text),
        roles: roles.map(m => [m.source.expert, m.source.version]), instructions: roles.map(m=>m.content[0].text) })
      if (requests.length <= failures) throw new LlmError('网络中断', 'TRANSPORT')
      await pause(5)
      yield {type:'block-start',index:0,blockType:'text'}
      yield {type:'text-delta',index:0,text:'收到'}
      yield {type:'block-end',index:0,block:{type:'text',text:'收到'}}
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
    return { workbench, send, prompt, retry: () => prompt('', crypto.randomUUID()) }
  }
  return { open, requests, refresh }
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
    [['handbook-designer','1.0.0']], [['resource-coordinator','1.0.0']], [],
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
    a: [['桥梁观察'], [['handbook-designer','1.0.0']]],
    b: [['场馆轮转'], [['resource-coordinator','1.0.0']]],
  })
})

test('study-lite 同时启用专家客户端与宿主，发送请求必须经过版本匹配的接入层', async () => {
  const { profileDirs } = await import('../../../services/spawner/scripts/study-plugins.mjs')
  assert.ok(profileDirs().includes('study-experts'))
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
  const original = [['handbook-designer', '1.0.0']]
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
  assert.deepEqual(requests.map(r => r.roles), [[], [], [['resource-coordinator', '1.0.0']]])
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
  assert.deepEqual(requests[0].roles, [['resource-coordinator', '1.0.0']])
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
  const {open, requests, refresh} = await harness(t, ['网络中断'], 1, {directory})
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
  assert.deepEqual(requests.map(r => r.roles[0]), [[id,'1.0.0'],[id,'1.0.0'],[id,'2.0.0'],['cost-estimator','1.0.0']])
  assert.match(requests[1].instructions[0], /原版内部教案/)
  assert.match(requests[2].instructions[0], /新版内部教案/)
  assert.match(requests[3].instructions[0], /不按零计算/)
})
