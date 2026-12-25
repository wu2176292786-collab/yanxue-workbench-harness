import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { applyBuiltinPluginControls } from './plugin-controls.mjs'

function manifest() {
  return {
    dependencies: {
      'dsh-study-rag': 'link:../../../plugins/study-rag',
      'dsh-study-radar': 'link:../../../plugins/study-radar',
    },
    dsh: {
      profile: {
        bundles: ['@deepseek-ai/dsh-base', 'dsh-study-rag', 'dsh-study-radar'],
      },
    },
  }
}

describe('applyBuiltinPluginControls', () => {
  test('removes disabled builtin bundles and their dependency links', () => {
    const pkg = manifest()
    const removed = applyBuiltinPluginControls(pkg, { disabledPlugins: ['dsh-study-rag'] })
    assert.deepEqual(removed, ['dsh-study-rag'])
    assert.deepEqual(pkg.dsh.profile.bundles, ['@deepseek-ai/dsh-base', 'dsh-study-radar'])
    assert.equal(pkg.dependencies['dsh-study-rag'], undefined)
    assert.equal(pkg.dependencies['dsh-study-radar'], 'link:../../../plugins/study-radar')
  })

  test('missing catalog field is a no-op', () => {
    const pkg = manifest()
    assert.deepEqual(applyBuiltinPluginControls(pkg, {}), [])
    assert.deepEqual(pkg.dsh.profile.bundles, ['@deepseek-ai/dsh-base', 'dsh-study-rag', 'dsh-study-radar'])
    assert.equal(pkg.dependencies['dsh-study-rag'], 'link:../../../plugins/study-rag')
  })

  test('unknown disabled names do not invent bundles or crash', () => {
    const pkg = manifest()
    assert.deepEqual(applyBuiltinPluginControls(pkg, { disabledPlugins: ['dsh-not-installed'] }), [])
    assert.deepEqual(pkg.dsh.profile.bundles, ['@deepseek-ai/dsh-base', 'dsh-study-rag', 'dsh-study-radar'])
  })
})

test('灰度镜像不能带着缺失、停用或被分发包替换的专家依赖启动', async () => {
  const { assertExpertCatalog } = await import('./plugin-controls.mjs')
  const dependencies = Object.fromEntries(['experts','material-design','planning','execution-canvas','manual'].map(n => ['dsh-study-'+n,'link']))
  const pilot = {dependencies, dsh:{profile:{bundles:Object.keys(dependencies)}}}
  assert.doesNotThrow(() => assertExpertCatalog(manifest(), null))
  const env = {YX_EXPERT_PROFILE:'study-experts', YX_STUDY_API_BASE:'http://study-pilot:8896', YX_EXPERT_PILOT_TOKEN:'mock'}
  assert.throws(() => assertExpertCatalog(manifest(), {plugins:[]}, env), /未加载/)
  assert.doesNotThrow(() => assertExpertCatalog(pilot, {plugins:[], models:[{}]},env))
  for (const changed of [{YX_EXPERT_PILOT_TOKEN:''},{YX_STUDY_API_BASE:'http://study-backend:8896'},{YX_EXPERT_PROFILE:'study-lite'}])
    assert.throws(() => assertExpertCatalog(pilot,{plugins:[]},{...env,...changed}),/隔离/)
  assert.throws(() => assertExpertCatalog(pilot,null), /目录/)
  assert.throws(() => assertExpertCatalog(pilot,{plugins:[{name:'dsh-study-planning'}]}), /替换/)
  assert.throws(() => assertExpertCatalog(pilot,{plugins:[],disabledPlugins:['dsh-study-experts']}), /停用/)
})

test('试点启动用独立凭据只查隔离服务，断连、重定向、拒绝或异常响应均停止', async (t) => {
  const { checkPilotService } = await import('./plugin-controls.mjs')
  const env = { YX_EXPERT_PROFILE: 'study-experts', YX_STUDY_API_BASE: 'http://study-pilot:8896', YX_EXPERT_PILOT_TOKEN: 'test.mock.token' }
  let response
  const request = t.mock.method(globalThis, 'fetch', async () => {
    if (!response) throw Error('connection refused')
    return response
  })
  await checkPilotService({ YX_EXPERT_PROFILE: 'study-lite' })
  await assert.rejects(checkPilotService({ ...env, YX_EXPERT_PILOT_TOKEN: 'malformed' }), /隔离项目服务/)
  assert.equal(request.mock.callCount(), 0)
  for (response of [null, Response.redirect('http://study-backend:8896'), new Response(null, { status: 401 }),
    new Response(null, { status: 503 }), Response.json({}), Response.json({ active: true, jobs: [] })]) {
    await assert.rejects(checkPilotService(env), /隔离项目服务/)
  }
  response = Response.json({ active: false, jobs: [] })
  await checkPilotService(env)
  assert.equal(request.mock.callCount(), 7)
  for (const { arguments: [url, options] } of request.mock.calls) {
    assert.equal(String(url), 'http://study-pilot:8896/api/studio/background/pending')
    assert.equal(options.redirect, 'error')
    assert.equal(options.headers.authorization, 'Bearer test.mock.token')
    assert.equal(options.headers['x-yx-actor'], 'agent')
  }
})

test('试点只探测本次首签，强制使用临时目录，拒绝指向正式卷的路径', async t => {
  const { installPilotToken } = await import('./plugin-controls.mjs')
  const env = { YX_EXPERT_PROFILE: 'study-experts', YX_STUDY_API_BASE: 'http://study-pilot:8896', YX_EXPERT_PILOT_TOKEN: 'new.pilot.token' }
  const writes = []
  const request = t.mock.method(globalThis, 'fetch', async (_, options) => {
    assert.equal(options.headers.authorization, 'Bearer new.pilot.token')
    return Response.json({ active: false, jobs: [] })
  })
  const install = options => installPilotToken(options, (dir, options) => writes.push([dir, options.mode]), (file, value) => writes.push([file, value]))
  await assert.rejects(install({ ...env, YX_TENANT_TOKEN_FILE: '/data/tenant/token' }), /路径/)
  assert.equal(request.mock.callCount(), 0)
  await install(env)
  assert.equal(request.mock.callCount(), 1)
  assert.deepEqual(writes, [['/tmp/yx-pilot-tenant', 0o700], ['/tmp/yx-pilot-tenant/token', 'new.pilot.token']])
  assert.equal(env.YX_TENANT_TOKEN_FILE, '/tmp/yx-pilot-tenant/token')
  assert.equal(env.YX_EXPERT_PILOT_TOKEN, undefined)
})

test('普通镜像遇到试点首签、绑定或隔离服务时在凭据初始化前拒绝启动', async () => {
  const { assertExpertCatalog } = await import('./plugin-controls.mjs')
  const ordinary = { YX_EXPERT_PROFILE: 'study-lite', YX_TENANT_TOKEN: 'ordinary.test.value' }
  assert.doesNotThrow(() => assertExpertCatalog(manifest(), null, ordinary))
  for (const field of [{ YX_EXPERT_PILOT_TOKEN: 'new.pilot.token' }, { YX_EXPERT_PILOT_BINDINGS: '[]' },
    { YX_STUDY_API_BASE: 'http://study-pilot:8896' }]) {
    assert.throws(() => assertExpertCatalog(manifest(), null, { ...ordinary, ...field }), /隔离/)
  }
})
