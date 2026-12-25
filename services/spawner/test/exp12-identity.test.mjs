import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHmac, randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { createApp } from '../src/http/app.ts'
import { loadConfig } from '../src/config.ts'
import { signTenantToken } from '../src/tenant-token.ts'

const key = () => randomBytes(32).toString('hex')
const settings = {
  YX_DATABASE_URL: 'postgres://localhost/test', YX_PUBLIC_BASE_URL: 'http://localhost',
  YX_SESSION_SECRET: key(), YX_TENANT_TOKEN_SECRET: key(), YX_BROWSER_PROOF_KEY: key(),
  YX_INSTANCE_WEB_PROXY_TOKEN: key(), YX_PLATFORM_CONFIG_TOKEN: key(), YX_INSTANCE_CATALOG_TOKEN: key(),
}
async function listen(server) {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  return 'http://127.0.0.1:' + server.address().port
}

test('scheduler relay checks read/write scopes before forwarding tenant requests', async t => {
  const forwarded = []
  const relay = createServer((req, res) => { forwarded.push(req.method); res.end() })
  const upstream = await listen(relay)
  t.after(() => relay.close())
  const config = loadConfig({ ...settings, YX_PHOTO_DECK_UPSTREAM: upstream })
  const app = createApp({ config, pool: {}, logger() {} })
  const url = await listen(app.server) + '/internal/photo-deck/boards'
  t.after(() => app.close())
  const { token, claims } = signTenantToken({tenantId: 't_a', instanceId: 'inst_a', config: config.instances})
  function signed(patch) {
    const body = token.split('.')[0] + '.' + Buffer.from(JSON.stringify({...claims, ...patch})).toString('base64url')
    return body + '.' + createHmac('sha256', settings.YX_TENANT_TOKEN_SECRET).update(body).digest('base64url')
  }
  const request = async (method, credential) =>
    (await fetch(url, {method, headers: { authorization: 'Bearer ' + credential }})).status
  assert.equal(await request('GET', signed({scope: 'study:read'})), 200)
  assert.equal(await request('POST', signed({scope: 'study:read'})), 403)
  for (const scope of [null, [], 'study:read-all', undefined, 'study:write']) {
    assert.equal(await request('GET', signed({scope})), 403)
  }
  for (const invalid of [token + 'x', signed({iss: 'other'}), signed({aud: 'other'}), signed({exp: 1})])
    assert.equal(await request('GET', invalid), 401)
  assert.equal(await request('POST', token), 200)
  assert.deepEqual(forwarded, ['GET', 'POST'])
})

test('default workbench uses a separate read-only catalog with only published packages', async t => {
  const config = loadConfig(settings)
  const catalog = { plugins: [], revision: 1 }
  const app = createApp({config, pool: {}, logger() {}, platform: {readCatalog: () => catalog}})
  const origin = await listen(app.server)
  t.after(() => app.close())
  const get = (credential, path = '/internal/instance-config', method = 'GET') =>
    fetch(origin + path, {method, headers: {authorization: 'Bearer ' + credential}})
  const token = settings.YX_INSTANCE_CATALOG_TOKEN
  assert.deepEqual(await (await get(token)).json(), catalog)
  assert.equal((await get(token, undefined, 'POST')).status, 404)
  assert.equal((await get(token, '/internal/plugins/pp_1111111111111111.tgz')).status, 404)
  assert.equal((await get(settings.YX_INSTANCE_WEB_PROXY_TOKEN)).status, 404)
  assert.equal(config.instances.platformConfigToken, token)
  for (const name of ['YX_SESSION_SECRET','YX_TENANT_TOKEN_SECRET','YX_BROWSER_PROOF_KEY',
    'YX_INSTANCE_WEB_PROXY_TOKEN','YX_PLATFORM_CONFIG_TOKEN'])
    assert.throws(() => loadConfig({...settings, [name]:token}))
  assert.throws(() => loadConfig({...settings, YX_INSTANCE_WEB_PROXY_TOKEN: ''}))
})

test('cutover requires Docker CLI and the proxy owner check to target the same endpoint and pins the default image', () => {
  const production = {...settings, NODE_ENV:'production', YX_GATEWAY_MODE:'real', YX_PUBLIC_BASE_URL:'https://app.invalid',
    YX_INSTANCE_NETWORK:'tenant-test', YX_REDIS_URL:'redis://redis:6379',
    YX_LITELLM_DATABASE_URL:'postgres://llm@pg:5432/llm', YX_INSTANCE_IMAGE:'sha256:'+key(),
    YX_DOCKER_PROXY_URL:'http://docker-api-proxy:2375', DOCKER_HOST:'tcp://docker-api-proxy:2375'}
  assert.equal(loadConfig(production).instances.runtime, 'runsc')
  for (const patch of [{DOCKER_HOST:''}, {DOCKER_HOST:'unix:///var/run/docker.sock'},
    {DOCKER_HOST:'tcp://other:2375'}, {DOCKER_CONTEXT:'another-daemon'}, {YX_INSTANCE_IMAGE:'yx-harness:latest'},
    {YX_BROWSER_PROOF_KEY:'weak'}]) {
    assert.throws(() => loadConfig({...production,...patch}))
  }
})

test('cutover rejects a missing or unsupported desktop pilot version and reused pilot credentials', () => {
  const pilot = { ...settings,
    YX_INSTANCE_CANARY_USER_ID: 'u_123456789012', YX_INSTANCE_CANARY_IMAGE_ID: 'sha256:' + key(),
    YX_DESK_PILOT_TENANT: 't_0123456789abcdef', YX_DESK_PILOT_INSTANCE: 'inst_0123456789abcdef',
    YX_DESK_PILOT_TOKEN: key(), YX_DESK_PILOT_SHA256: key(),
    YX_STUDENT_A5_PILOT_USER_ID: 'u_123456789012', YX_STUDENT_A5_BROWSER_PROOF_KEY: key(),
  }
  assert.throws(() => loadConfig(pilot), /YX_DESK_PILOT_VERSION/)
  pilot.YX_DESK_PILOT_VERSION = '0.4.12'
  assert.equal(loadConfig(pilot).instances.deskPilot.instance, pilot.YX_DESK_PILOT_INSTANCE)
  for (const field of ['YX_STUDENT_A5_BROWSER_PROOF_KEY','YX_DESK_WORKER_TOKEN','YX_DESK_BILLING_TOKEN','YX_DESK_REVIEW_TOKEN']) {
    assert.throws(() => loadConfig({ ...pilot, [field]: settings.YX_INSTANCE_CATALOG_TOKEN }))
    assert.throws(() => loadConfig({ ...pilot, [field]: pilot.YX_DESK_PILOT_TOKEN }))
  }
  pilot.YX_DESK_PILOT_VERSION = '0.4.17'
  assert.throws(() => loadConfig(pilot), /YX_DESK_PILOT_VERSION/)
  pilot.YX_DESK_PILOT_VERSION = '0.4.99'
  assert.throws(() => loadConfig(pilot), /YX_DESK_PILOT_VERSION/)
})

test('partial desktop credentials and malformed prewarm hold manifests cannot start a cutover', () => {
  for (const name of ['YX_DESK_WORKER_TOKEN','YX_DESK_BILLING_TOKEN','YX_DESK_REVIEW_TOKEN']) {
    assert.throws(() => loadConfig({...settings, [name]:key()}), /YX_DESK_PILOT/)
  }
  for (const ids of ['', 'invalid','inst_0123456789abcdef,inst_0123456789abcdef']) {
    assert.throws(() => loadConfig({...settings, YX_PREWARM_HOLD_IDS:ids}), /YX_PREWARM_HOLD_IDS/)
  }
})

test('the 0.4.17 worker and accounting secrets stay separate even before control migration', () => {
  const pilot = {
    ...settings, YX_INSTANCE_CATALOG_TOKEN:undefined,
    YX_INSTANCE_CANARY_USER_ID:'u_123456789012', YX_INSTANCE_CANARY_IMAGE_ID:'sha256:' + key(),
    YX_DESK_PILOT_TENANT:'t_0123456789abcdef', YX_DESK_PILOT_INSTANCE:'inst_0123456789abcdef',
    YX_DESK_PILOT_TOKEN:key(), YX_DESK_PILOT_SHA256:key(), YX_STUDENT_A5_BROWSER_PROOF_KEY:key(),
    YX_DESK_WORKER_TOKEN:key(), YX_DESK_BILLING_TOKEN:key(), YX_DESK_REVIEW_TOKEN:key(),
    YX_DESK_REVIEW_URL:'http://study-backend:8896', YX_DESK_ROTATING:'on', YX_BUDGET_TOKEN:key(),
  }
  assert.equal(loadConfig(pilot).instances.deskPilot.version, '0.4.17')
  for (const secret of ['YX_SESSION_SECRET','YX_TENANT_TOKEN_SECRET','YX_BROWSER_PROOF_KEY',
    'YX_STUDENT_A5_BROWSER_PROOF_KEY','YX_INSTANCE_WEB_PROXY_TOKEN','YX_BUDGET_TOKEN']) {
    for (const field of ['YX_DESK_WORKER_TOKEN','YX_DESK_BILLING_TOKEN','YX_DESK_REVIEW_TOKEN']) {
      assert.throws(() => loadConfig({...pilot, [field]:pilot[secret]}))
    }
  }
  for (const field of ['YX_DESK_REVIEW_URL','YX_DESK_ROTATING','YX_DESK_GATEWAY_KEY_HASH']) {
    assert.throws(() => loadConfig({...settings,[field]:key()}))
  }
})
