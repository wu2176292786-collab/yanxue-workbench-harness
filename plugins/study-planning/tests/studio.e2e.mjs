import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createServer } from 'node:http'
import { createServer as secureServer } from 'node:https'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { InstanceProxy } from '../../../services/spawner/src/proxy/instance-proxy.ts'
import { signTenantToken } from '../../../services/spawner/src/tenant-token.ts'
import { apply } from '../../study-material-design/src/index.ts'
import { verifiedDeckWrite } from '../../study-deck-studio/src/browser.ts'
import { apply as planning } from '../src/host/index.ts'

test('HTTPS 工作台经 Spawner 和插件代理保存、冲突、切换、轮询和恢复', { timeout: 60000 }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'studio-e2e-'))
  const host = '127.0.0.1'
  const secret = () => randomBytes(32).toString('hex')
  const tenantId = 't_aaaaaaaaaaaaaaaa', instanceId = 'inst_fixture'
  const tenantTokenSecret = secret()
  const issue = () => signTenantToken({ tenantId, instanceId, config: { tenantTokenSecret,
    tenantTokenTtlSeconds: 600, tenantTokenIssuer: 'yanxue-spawner', tenantTokenAudience: 'yanxue-study-backend' } })
  const tokenFile = join(dir, 'tenant.jwt')
  let { token } = issue()
  writeFileSync(tokenFile, token, { mode: 0o400 })
  delete process.env.YX_TENANT_TOKEN
  Object.assign(process.env, { DSH_HOME: dir, YX_DATA_DIR: dir, YX_TENANT_TOKEN_FILE: tokenFile,
    TENANT_AUTH_MODE: 'required', TENANT_TOKEN_SECRET: tenantTokenSecret, AUTH_REQUIRED: 'false',
    YX_BROWSER_PROOF_KEY: secret(), YX_LOCAL_TRUST_BROWSER: '0',
    YX_STUDENT_A5_PAID_PILOT_ON: '0', YX_STUDENT_A5_DRAFT_TENANT: '' })
  const { buildApp } = await import('../../../study-mock/server/src/app.ts')
  const { JsonlProjectStore } = await import('../../../study-mock/server/src/projects/store.ts')
  const { JsonlContextStore } = await import('../../../study-mock/server/src/context/store.ts')
  const { JsonlPlanningStore } = await import('../../../study-mock/server/src/planning/store.ts')
  const { LocalStorageDriver } = await import('../../../study-mock/server/src/storage/index.ts')
  const { MemoryAuthStore } = await import('../../../study-mock/server/src/auth/store.ts')
  const { LogSmsSender } = await import('../../../study-mock/server/src/auth/sms.ts')
  const store = new JsonlPlanningStore(join(dir, 'planning.jsonl'))
  const app = buildApp({ projectStore: new JsonlProjectStore(join(dir, 'projects.jsonl')), planningStore: store,
    contextStore: new JsonlContextStore(join(dir, 'context.jsonl')),
    storage: new LocalStorageDriver(), authStore: new MemoryAuthStore(), smsSender: new LogSmsSender(),
    drivers: { storage: 'local', authStore: 'memory' } })
  // 后端只接受刚轮换的测试凭据。旧值仍在有效期内，不能靠自然过期或重启让测试通过。
  const stale = []
  app.addHook('onRequest', async (req, reply) => {
    if (req.headers.authorization !== 'Bearer ' + token) {
      stale.push(req.method)
      return reply.code(401).send({ error: 'tenant_credential_expired' })
    }
  })
  const servers = []
  let browser
  t.after(async () => {
    await browser?.close()
    for (const server of servers) { server.closeAllConnections(); server.close() }
    await app.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const studyApiBase = await app.listen({ host, port: 0 })
  async function create(name) {
    const res = await app.inject({ method: 'POST', url: '/api/projects', headers: { authorization: 'Bearer ' + token }, payload: { name } })
    assert.equal(res.statusCode, 201, res.body)
    return res.json().project.projectId
  }
  const first = await create('湿地观察'), second = await create('城市水系')
  const stateFile = join(dir, 'workspace.json')
  writeFileSync(stateFile, JSON.stringify({ projectId: first }))
  let handler
  const tools = new Map()
  const ctx = { on() {}, inject() {}, effect: f => f(), tools: { register: t => tools.set(t.name, t) },
    systemPrompt: { context() {} }, skills: { register() {} }, webServer: { register: h => { handler = h.handler } } }
  apply(ctx, { studyApiBase, stateFile })
  const expert = {}
  ctx.bail = (_, { agent }) => agent === expert ? 'course-designer' : undefined
  planning(ctx, { studyApiBase })
  const agent = (projectId, expectedRevision, requirements) => tools.get('study_planning_update').execute(
    { projectId, expectedRevision, requirements }, { callId: String(expectedRevision) })
  const bundle = await build({ bundle: true, write: false, jsx: 'automatic', platform: 'browser',
    stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
      import { createRoot } from 'react-dom/client'
      import { PlanningStudio } from './src/client/Studio.tsx'
      import { STUDIO_CSS } from './src/client/styles.ts'
      document.head.appendChild(document.createElement('style')).textContent = STUDIO_CSS
      createRoot(document.getElementById('app')).render(<PlanningStudio askAgent={() => 'failed'}/>)
    ` } })
  const listen = async server => {
    servers.push(server)
    await new Promise(resolve => server.listen(0, host, resolve))
    return server.address().port
  }
  process.env.YX_STUDY_API_BASE = studyApiBase
  const port = await listen(createServer(async (req, res) => {
    // Exercise the real Deck verification boundary only. No image worker is registered.
    if (req.url === '/study-deck/api/stage/attachment?fixture=1') {
      const checked = await verifiedDeckWrite(req)
      if (!checked) return res.writeHead(403).end()
      let text = ''
      for await (const chunk of checked) text += chunk.toString()
      return res.writeHead(text === 'fixture' ? 204 : 400).end()
    }
    return handler(req, res)
  }))
  const key = join(dir, 'key.pem'), cert = join(dir, 'cert.pem')
  execFileSync('openssl', ['req', '-x509', '-nodes', '-newkey', 'rsa:2048', '-subj', '/CN=localhost',
    '-days', '1', '-keyout', key, '-out', cert], { stdio: 'ignore' })
  const proxy = new InstanceProxy({ config: { cookieName: 'fixture' },
    auth: { currentUser: async () => ({ userId: 'owner', tenantId }) },
    repo: { findByHost: async () => ({ id: instanceId, status: 'ready', user_id: 'owner', tenant_id: tenantId }) },
    manager: { touch() {}, beginConnection() {}, endConnection() {}, getRuntimeSession: () => ({
      endpoint: { host, port }, pageCookie: 'fixture=1', publicAuthority: host + ':' + publicPort,
    }) } })
  const publicPort = await listen(secureServer({ key: readFileSync(key), cert: readFileSync(cert) }, (req, res) => {
    if (req.url === '/') return res.end('<!doctype html><meta charset="utf-8"><div id="app" style="height:100vh"></div><script src="/bundle.js"></script>')
    if (req.url === '/bundle.js') return res.end(bundle.outputFiles[0].contents)
    return proxy.handleHttp(req, res)
  }))
  const origin = 'https://' + host + ':' + publicPort
  browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH })
  const page = await browser.newPage({ ignoreHTTPSErrors: true, viewport: { width: 520, height: 860 }, serviceWorkers: 'block' })
  page.setDefaultTimeout(10000)
  const blocked = [], errors = []
  // 故障开关：为true时策划快照与版本号请求全部中断，模拟被干扰的网络（12-18 白板事故回归）。
  let fault = false
  page.on('pageerror', e => errors.push(e.message))
  await page.route('**/*', route => {
    const u = new URL(route.request().url())
    if (fault && /^\/study\/api\/projects\/[^/]+\/planning(?:\/revision)?$/.test(u.pathname)) return route.abort()
    if (u.origin !== origin || !/^\/(?:bundle\.js|study-deck\/api\/stage\/attachment|study\/api\/(?:telemetry\/ui|context\/suppliers|workspace(?:-focus)?|projects(?:\/[^/]+\/planning(?:\/(?:course-lock|course-drafts(?:\/(?:discard|suggestions|save|rebase))?|ahead|revision|metrics|restore|history|suggestions\/[^/]+\/decision))?)?))?$/.test(u.pathname)) {
      blocked.push(u.pathname)
      return route.abort()
    }
    return route.continue()
  })
  page.on('response', r => { if (r.status() >= 400) console.log(new URL(r.url()).pathname, r.status()) })
  page.on('pageerror', e => console.log('browser error', e.message))
  await page.goto(origin)
  const field = name => page.locator('#sp-req-' + name)
  await field('school').fill('实验小学')
  const save = async status => {
    const response = page.waitForResponse(r => r.request().method() === 'PATCH')
    await field('school').press('Enter')
    const result = await response
    assert.equal(result.status(), status, (await result.text()).slice(0, 130))
  }
  await save(200)
  await page.getByText('已确认', { exact: true }).first().waitFor()
  assert.equal((await store.get(first)).updatedBy, 'user')
  // 同一个浏览器、同一批插件实例，在未到期时换文件，后续代理和工具请求都必须立即生效。
  const renewed = issue()
  writeFileSync(tokenFile + '.next', renewed.token, { mode: 0o400 })
  renameSync(tokenFile + '.next', tokenFile)
  token = renewed.token
  await field('school').fill('保留的输入')
  await agent(first, 1, { teachers: 6 })
  await save(409)
  await page.getByText(/你的输入还在/).waitFor()
  assert.equal(await field('school').inputValue(), '保留的输入')
  assert.equal((await store.get(first)).requirements.school.value, '实验小学')
  await page.getByLabel('切换项目').selectOption(second)
  await page.waitForFunction(id => document.querySelector('.sp-project')?.value === id, second)
  await page.waitForFunction(() => document.querySelector('#sp-req-school')?.value === '')
  await agent(second, 0, { teachers: 8 })
  await page.waitForFunction(() => document.querySelector('#sp-req-teachers')?.value === '8')
  await field('school').fill('另一所学校')
  await save(200)
  await page.locator('.sp-activity summary').click()
  await page.getByText('查看历史版本', { exact: true }).click()
  await page.getByText('恢复', { exact: true }).click()
  const restored = page.waitForResponse(r => r.url().endsWith('/restore'))
  await page.getByText('确认恢复第 1 版').click()
  assert.equal((await restored).status(), 200)
  assert.equal((await store.get(second)).revision, 3)
  assert.equal((await store.get(first)).revision, 2)
  await tools.get('study_planning_suggest').execute({ projectId: second, expectedRevision: 3,
    suggestions: [{ kind: 'requirement', field: 'students', value: '95', sourceRef: '通知', excerpt: '学生95人' }] }, { callId: 'suggest' })
  const choice = page.waitForResponse(r => r.url().endsWith('/decision'))
  await page.getByText('采用', { exact: true }).click()
  assert.equal((await choice).status(), 200)
  assert.equal((await store.get(second)).requirements.students.status, 'confirmed')

  // 阶段闸门与「助手的节奏」开关：助手不能越过没确认的阶段，开关只有浏览器里的用户能开，开到哪就只能做到哪。
  const course = { upsert: [{ day: 1, startAt: '09:00', endAt: '11:00', title: '湿地观鸟课' }] }
  const write = async body => {
    const { revision } = await store.get(second)
    return tools.get('study_planning_update').execute({ projectId: second, expectedRevision: revision, ...body }, { callId: 'gate' }).then(() => 'saved', e => e.message)
  }
  assert.match(await write({ itinerary: course }), /还没有经用户确认，助手不能先做「课程规划」/)
  const direct = await app.inject({ method: 'POST', url: `/api/projects/${second}/planning/ahead`, headers: { authorization: 'Bearer ' + token },
    payload: { expectedRevision: (await store.get(second)).revision, through: 'handbook' } })
  assert.equal(direct.statusCode, 403, '只拿着租户令牌、没有代理签名的请求打不开开关')
  const allowed = page.waitForResponse(r => r.url().endsWith('/ahead'))
  await page.getByLabel('允许助手连续做到').selectOption('curriculum')
  assert.equal((await allowed).status(), 200)
  assert.equal((await store.get(second)).ahead.through, 'curriculum')
  assert.equal(await write({ itinerary: course }), 'saved')
  assert.match(await write({ proposalSections: [{ key: 'm01', content: '背景' }] }), /只允许助手连续做到「课程规划」/)
  assert.equal((await store.get(second)).itinerary.length, 1)

  // 独立浏览器上下文通过同一账号重新进入，未完成的修改不写回项目。
  const enter = async target => {
    await target.locator('.sp-stages button').nth(1).click()
    await target.getByText('湿地观鸟课', { exact: true }).waitFor()
  }
  await enter(page)
  await page.getByRole('button', { name: '锁定整课' }).click()
  await page.getByText('整课已锁定', { exact: true }).waitFor()
  const current = await tools.get('study_planning_get').execute({ projectId: second }, { agent: expert })
  const { itemId } = current.itinerary[0]
  const ask = patch => tools.get('study_planning_update').execute({
    projectId: second, expectedRevision: current.revision, ...patch,
  }, { agent: expert })
  await assert.rejects(ask({ itinerary: { upsert: [{ itemId, objective: '未授权目标' }] } }), /锁定/)
  await ask({ requestUnlock: itemId })
  await page.getByText('解锁申请待处理', { exact: true }).waitFor()
  await page.getByRole('button', { name: '同意解锁' }).click()
  await page.getByText('整课已解锁', { exact: true }).waitFor()
  await page.getByText('锁定记录', { exact: true }).click()
  await page.getByText(/专家.*申请解锁/).waitFor()
  await page.getByRole('button', { name: '编辑', exact: true }).first().click()
  await page.getByLabel('学习目标').fill('识别三种候鸟')
  await page.getByText('暂存私有草稿').click()
  await page.getByText(/最后编辑后保留七天/).waitFor()
  const device = await browser.newPage({ ignoreHTTPSErrors: true })
  device.setDefaultTimeout(5000)
  await device.clock.install()
  await device.goto(origin)
  await device.getByLabel('切换项目').selectOption(second)
  await enter(device)
  await device.getByText('查看差异').click()
  await device.getByText(/识别三种候鸟/).waitFor()
  await device.getByText('继续处理').click()
  assert.equal(await device.getByLabel('学习目标').inputValue(), '识别三种候鸟')
  // 仅推进第二台设备的时钟，核对挂起的编辑和差异自动失效，第一台仍可主动放弃。
  await device.clock.fastForward(7 * 86400000 + 1000)
  await device.getByText(/草稿已到期/).waitFor()
  assert.equal(await device.getByLabel('学习目标').count(), 0)
  assert.equal(await device.getByText(/识别三种候鸟|继续处理/).count(), 0)
  await device.getByText('湿地观鸟课', { exact: true }).waitFor()
  await page.getByText('放弃草稿').click()
  await page.getByText('继续处理').waitFor({ state: 'detached' })
  await device.close()
  assert.equal((await store.get(second)).itinerary[0].objective, null)

  const snap = await tools.get('study_planning_get').execute({ projectId: second }, { agent: expert })
  await assert.rejects(ask({ expectedRevision: snap.revision, courseReason: '增加观察时间',
    itinerary: { upsert: [{ itemId, endAt: '11:20', objective: '观察水鸟觅食' }] } }), /整批课程未保存/)
  await page.getByText('刷新课程建议').click()
  await page.getByText(/增加观察时间/).waitFor()
  await page.getByRole('checkbox', { name: /学习目标/ }).check()
  await page.getByText('采纳所选（1）').click()
  await page.getByText(/已采纳，课程草稿已更新/).waitFor()
  const accepted = (await store.get(second)).itinerary[0]
  assert.equal(accepted.objective, '观察水鸟觅食')
  assert.equal(accepted.endAt, '11:00')
  await page.getByText('拒绝整批').click()
  await page.getByText(/已拒绝，原内容不变/).waitFor()
  assert.equal((await store.get(second)).itinerary[0].endAt, '11:00')

  const contact = { name: '模拟基地', category: 'base', contact: { person: '测试', address: '合成地址' } }
  const tenant = { authorization: 'Bearer ' + token }
  const api = '/api/context/suppliers'
  assert.equal((await app.inject({ method: 'POST', url: api, headers: tenant, payload: contact })).statusCode, 403)
  const result = await page.evaluate(async supplier => {
    const target = '/study/api/context/suppliers'
    const created = await fetch(target, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(supplier) })
    const list = await fetch(target)
    const deck = await fetch('/study-deck/api/stage/attachment?fixture=1', { method: 'POST', body: 'fixture' })
    return [created.status, (await list.text()).includes('合成地址'), deck.status]
  }, contact)
  assert.deepEqual(result, [201, true, 204])
  assert.ok(!(await app.inject({ method: 'GET', url: api, headers: tenant })).body.includes('合成地址'))
  assert.equal((await fetch('http://' + host + ':' + port + '/study-deck/api/stage/attachment?fixture=1',
    { method: 'POST', body: 'fixture' })).status, 403)

  // 白板自愈（2026-12-18 事故回归）：快照加载被网络中断时——
  // ①不能停在无话可说的骨架屏，要给出带重试按钮的错误页；
  // ②网络恢复后轮询必须自动重试成功，全程不需要手动刷新页面。
  fault = true
  await page.getByLabel('切换项目').selectOption(first)
  await page.getByText('策划工作台暂时打不开', { exact: true }).waitFor({ timeout: 12000 })
  await page.getByText('网络连接中断，策划数据还没有读出来', { exact: false }).waitFor()
  assert.equal(await page.getByRole('button', { name: '重试' }).count(), 1)
  fault = false
  // 不点重试、不刷新页面：等轮询（5 秒一拍）自己把数据读回来。
  await page.waitForFunction(() => document.querySelector('#sp-req-school')?.value === '实验小学', null, { timeout: 12000 })
  assert.equal(await page.getByText('策划工作台暂时打不开', { exact: true }).count(), 0)

  assert.deepEqual(stale, [])
  assert.deepEqual(errors, [])
  assert.deepEqual(blocked, [])
})
