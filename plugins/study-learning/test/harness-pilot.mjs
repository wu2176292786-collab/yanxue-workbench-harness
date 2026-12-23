/** 可选跨包回归。插件构建后 DSH_BIN="$(command -v dsh)" node --test test/harness-pilot.mjs
 * 使用本机 Harness 的 AgentLoop、会话存储、工具与技能注册表；Fastify 仅进程内 inject。
 * 不启动实例、不加载用户配置，模型只返回下方合成数据。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { apply } from '../lib/index.js'

process.env.NODE_ENV = 'test'
process.env.YX_LOCAL_TRUST_BROWSER = '1'
for (const k of ['YX_TENANT_TOKEN_FILE','YX_TENANT_TOKEN','YX_TENANT_ID','YX_TENANT_REQUIRED']) delete process.env[k]
const server = createRequire(new URL('../../../study-mock/server/package.json', import.meta.url))
const load = createRequire(realpathSync(process.env.DSH_BIN))
const mod = name => import(load.resolve('@deepseek-ai/' + name))
const { Context } = await mod('cordis')
const { LlmAdapter, createUserMessage } = await mod('dsh-llm')
const { JsonlContextStore } = await import('../../../study-mock/server/src/context/store.ts')
const { registerLearningRoutes } = await import('../../../study-mock/server/src/learning/routes.ts')
const { manageLearning } = await import('../../../study-mock/server/src/learning/admin-routes.ts')
const { learningConfig } = await import('../../../study-mock/server/src/learning/model.ts')
const { runDueReviews } = await import('../../../study-mock/server/src/learning/review.ts')
const { enrollFixture } = await import('../../../study-mock/server/evals/pilot-fixture.mjs')

async function harness(t) {
  const ctx = new Context()
  t.after(()=>ctx.fiber.dispose())
  for (const name of ['session-store','session-data-persisted','session-projection','llm','system-prompt','agent','tools','tool-registry-native','skill','agent-loop']) {
    const service = await mod('dsh-'+name)
    const fiber = ctx.plugin(service.default ?? service, {})
    await fiber.inertia
  }
  return ctx
}

function* answer(text) {
  yield {type:'block-start',index:0,blockType:'text'}
  yield {type:'text-delta',index:0,text}
  yield {type:'block-end',index:0,block:{type:'text',text}}
  yield {type:'finish',reason:{kind:'stop'}}
}

async function waitFor(predicate) {
  for (let step = 0; step < 150; step++) {
    if (await predicate()) return
    await delay(10)
  }
  assert.fail('未收到预期的异步结果')
}

test('真实 Harness 和学习路由：授权切换、观察通知、人工采纳刷新、跨企业拦截', async t => {
  const root = mkdtempSync(join(import.meta.dirname, '.pilot-'))
  t.after(() => rmSync(root,{recursive:true,force:true}))
  const store = new JsonlContextStore(join(root, 'context.jsonl'))
  const now = Date.now
  const review = {now, config:{...learningConfig(),autoReview:true}, llm:async () => ({
    content:JSON.stringify({memory:[{target:'user',action:'add',content:'封面只放标题'}],methods:[],note:''}),
    model:'local',durationMs:1,usage:{promptTokens:10,completionTokens:1},
  })}
  const app = server('fastify')()
  t.after(()=>app.close())
  let scope = 'tenant:alpha'
  registerLearningRoutes(app,{contextStore:store,scopeOf:()=>scope,review,startWorker:false})
  const requests = [], jobs = [], errors = []
  let notified = false
  const fetchImpl = async (url,init) => {
    const r = await app.inject({method:init.method,url:url.pathname+url.search,headers:init.headers,payload:init.body})
    if (r.statusCode >= 400) errors.push([url.pathname,r.statusCode,r.json().error])
    if (url.pathname.endsWith('/reviews')) jobs.push({body:JSON.parse(init.body),result:r.json()})
    if (url.pathname.endsWith('/notices') && r.json().notices.length) notified=true
    return new Response(r.body,{status:r.statusCode})
  }
  const ctx = await harness(t)
  let nextCall
  class Local extends LlmAdapter {
    async *stream(options) {
      requests.push(options.messages)
      if (nextCall) {
        const block = nextCall
        nextCall = undefined
        yield {type:'block-start',index:0,blockType:'tool-call'}
        yield {type:'tool-call-delta',index:0,id:block.id,name:block.name,argumentsDelta:block.arguments}
        yield {type:'block-end',index:0,block}
        yield {type:'finish',reason:{kind:'tool-calls'}}
        return
      }
      yield* answer('助手又提到橙色旗帜。')
    }
  }
  ctx.llm.registerAdapter(['learning-test'],new Local())
  ctx.on('agent/error',({error})=>errors.push(error))
  apply(ctx,{studyApiBase:'http://learning.test',fetchImpl,refreshMs:0,userTurnInterval:1,noticePollMs:[10,40,120,500,1200]})
  const agentOptions = {provider:'learning-test',model:'local'}
  const open = async (sessionId, seed) => {
    const handle = await ctx.agents.create({sessionId,agentOptions,seed})
    t.after(()=>handle.dispose())
    return handle.agent
  }
  const send = async (agent,text) => {
    agent.followup(createUserMessage({source:{kind:'user'},content:[{type:'text',text}]}))
    await agent.whenIdle()
    assert.deepEqual(errors,[])
  }
  const agent = await open('harness-first')
  await send(agent,'之前聊了橙色旗帜')
  assert.equal(requests.length,1)
  await enrollFixture({store,scope,now},review,'shadow')
  await send(agent,'以后请在封面只放标题')
  await waitFor(()=>jobs.length)
  assert.equal(jobs.length,1)
  assert.equal(jobs[0].body.digest,'【用户】以后请在封面只放标题')
  assert.equal(jobs[0].result.queued,true)
  await runDueReviews({store,...review})
  await waitFor(()=>notified)
  await send(agent,'继续')
  const notice = requests.at(-1).find(m=>m.source.kind==='study-learning')
  assert.match(notice.content[0].text,/有待核实建议/)
  assert.doesNotMatch(notice.content[0].text,/记住|已生效/)
  await waitFor(()=>jobs.length===2)
  const browser = async (path,payload,status=200) => {
    const res=await app.inject({method:payload?'POST':'GET',url:'/api/learning/'+path,payload})
    assert.equal(res.statusCode,status,res.body)
    return res.json()
  }
  assert.equal((await browser('snapshot')).prompt,'')
  const [row]=(await browser('candidates')).candidates
  await browser('candidates/'+row.id+'/decision',{decision:'accept',version:row.version,baseVersion:row.baseVersion,requestId:randomUUID()})
  const fresh = await open('harness-new')
  await send(fresh,'新会话')
  assert.ok(requests.at(-1).some(m=>m.source.kind==='runtime-context' && m.content[0].text.includes('封面只放标题')))
  await waitFor(()=>jobs.length===3)
  // 由合成模型在 AgentLoop 派发工具，检查回执和人工采纳前后的可见性。
  nextCall = {type:'tool-call',id:'propose',name:'study_method_manage',arguments:JSON.stringify({
    action:'create',name:'rain',title:'雨天',description:'下雨时的安排',body:'确认室内教室，再通知家长。',
  })}
  await send(fresh,'把刚才的做法存下来')
  const feedback = requests.at(-1).find(m=>m.role==='tool' && m.toolCallId==='propose')
  assert.match(feedback.content[0].text,/待核实/)
  assert.doesNotMatch(feedback.content[0].text,/记住|已生效/)
  assert.equal((await ctx.skills.get('rain',{scope:fresh})),undefined)
  const adopt = async scope => {
    const {candidates}=await browser('candidates?status=pending&scope='+scope)
    const item=candidates.find(r=>r.type==='method')
    assert.ok(item)
    await browser('candidates/'+item.id+'/decision',{decision:'accept',version:item.version,baseVersion:item.baseVersion,requestId:randomUUID()})
  }
  await adopt('personal')
  const { reviewToken } = await browser('settings')
  const { method } = await browser('methods/rain?full=1')
  assert.ok(reviewToken && method.fingerprint)
  await browser('share', {
    target: 'method', name: 'rain', version: method.version, confirm: true, requestId: randomUUID(),
    reviewToken, fingerprint: method.fingerprint,
  })
  await adopt('shared')
  const after = await open('harness-adopted')
  await send(after,'读方法')
  const list = await ctx.skills.list({scope:after})
  const shared = list.find(m=>m.description.includes('shared.rain'))
  assert.ok(list.some(m=>m.name==='rain') && shared)
  assert.match((await ctx.skills.get(shared.name,{scope:after})).content,/室内教室/)
  await waitFor(()=>jobs.length===5)
  assert.doesNotMatch(jobs[3].body.digest,/study_method_manage|室内教室|待核实/)
  const prior = requests.length
  const replay = structuredClone(await agent.session.readEvents())
  scope = 'tenant:beta'
  await send(agent,'继续旧话题')
  assert.equal(requests.length,prior)
  assert.equal((await agent.session.readEvents()).at(-1).data.reason.kind,'blocked')
  const resumed = await open('harness-restored',replay)
  await send(resumed,'继续另一个企业的对话')
  assert.equal((await resumed.session.readEvents()).at(-1).data.reason.kind,'blocked')
  assert.equal(requests.length,prior)
  assert.equal(jobs.length,5)
  assert.equal(await ctx.skills.get(shared.name,{scope:after}),undefined)
  assert.deepEqual(errors,[])
})

// 从 Git 读取固定版本，单独构建，禁止复用工作树的插件源码或 lib。
async function baselineHost(root) {
  const tree = 'de603ce:plugins/study-learning'
  const git = (...args) => execFileSync('git', args, { cwd: import.meta.dirname })
  const paths = git('ls-tree', '--full-tree', '-r', '--name-only', tree, '--',
    'src', 'skills', 'package.json', 'tsconfig.json', 'tsdown.config.ts').toString().trim().split('\n')
  for (const path of paths) {
    const file = join(root, path)
    mkdirSync(dirname(file), {recursive:true})
    writeFileSync(file, git('show', tree + '/' + path))
  }
  execFileSync(process.execPath, [fileURLToPath(import.meta.resolve('tsdown/run'))], {cwd:root})
  return import(pathToFileURL(join(root, 'lib/index.js')).href)
}

test('de603ce 原版 Host 对新后端每种租户连续 12 回合均零上报', async t => {
  const root = mkdtempSync(join(import.meta.dirname, '.legacy-'))
  t.after(() => rmSync(root, {recursive:true, force:true}))
  const legacy = await baselineHost(root)
  const store = new JsonlContextStore(join(root, 'context.jsonl'))
  const review = { now: Date.now, config: {...learningConfig(), autoReview:true}, llm:async () => assert.fail('不应调用复盘模型') }
  await manageLearning(store, review, {actor:'fixture', action:'policy', tenantId:'invited', maxMode:'shadow',
    expectedRevision:0, reason:'未同意试点', requestId:randomUUID()})
  await enrollFixture({store, scope:'tenant:consented', now:review.now}, review, 'shadow')
  for (const [tenant, enrolled, canSubmit] of [['ordinary',false,false], ['invited',true,false], ['consented',true,true]]) {
    await t.test(tenant, async t => {
      const app = server('fastify')()
      t.after(() => app.close())
      registerLearningRoutes(app, {contextStore:store, scopeOf:()=>'tenant:' + tenant, review, startWorker:false})
      // 对照同一租户的新版视图，排除本来就停用、后端故障等假阳性。
      const modern = await app.inject({method:'GET', url:'/api/learning/settings',
        headers:{'x-yx-actor':'agent', 'x-yx-learning-client':'pilot-v1'}})
      assert.equal(modern.statusCode, 200)
      assert.equal(modern.json().enabled, true)
      assert.equal(modern.json().enrolled, enrolled)
      assert.equal(modern.json().canSubmitReview, canSubmit)
      const calls = []
      const fetchImpl = async (url, init) => {
        // 先记录发送动作，后端即使拒收也算上报。
        const call = {path:url.pathname, method:init.method, headers:init.headers}
        calls.push(call)
        const r = await app.inject({method:init.method, url:url.pathname+url.search, headers:init.headers, payload:init.body})
        call.status = r.statusCode
        call.result = r.json()
        return new Response(r.body,{status:r.statusCode})
      }
      const ctx = await harness(t)
      class Local extends LlmAdapter {
        async *stream() { yield* answer('本轮业务正常完成。') }
      }
      ctx.llm.registerAdapter(['legacy-test'], new Local())
      legacy.apply(ctx, {studyApiBase:'http://learning.test', fetchImpl, refreshMs:0, noticePollMs:[]})
      const handle = await ctx.agents.create({sessionId:'legacy-' + tenant, agentOptions:{provider:'legacy-test', model:'local'}})
      t.after(() => handle.dispose())
      const {agent} = handle
      for (let turn = 1; turn <= 12; turn++) {
        agent.followup(createUserMessage({source:{kind:'user'},content:[{type:'text',text:'第' + turn + '轮业务'}]}))
        await agent.whenIdle()
      }
      assert.equal(agent.session.deriveMessages().filter(m => m.role === 'assistant').length, 12)
      assert.equal(calls.filter(c => c.path === '/api/learning/reviews').length, 0)
      assert.equal(calls.filter(c => c.path === '/api/learning/settings').length, 12)
      const snapshots = calls.filter(c => c.path === '/api/learning/snapshot')
      assert.ok(snapshots.length > 0)
      for (const c of calls) {
        assert.equal(c.method, 'GET')
        assert.equal(c.headers['x-yx-actor'], 'agent')
        assert.equal(c.headers['x-yx-learning-client'], undefined)
        assert.equal(c.status, 200)
        assert.equal(c.result.enabled, false)
      }
      for (const {result} of snapshots) {
        assert.equal(result.prompt, '')
        assert.deepEqual(result.methods, [])
        assert.deepEqual(result.memory, [])
      }
    })
  }
})
