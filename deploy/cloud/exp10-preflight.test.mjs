import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { verify } from './exp10-preflight.mjs'

const key = () => randomBytes(32).toString('hex')
const file = path => readFileSync(new URL(path,import.meta.url),'utf8')
const image = 'sha256:' + key()
function render(canary) {
  const env = { PATH:process.env.PATH, HOME:process.env.HOME }
  for (const name of file('required-vars.txt').split(/\n/).filter(k => /^[A-Z_0-9]+$/.test(k))) {
    env[name] = name.endsWith('_IMAGE') ? 'test:release' : key()
  }
  Object.assign(env,{
    YX_EXP10_RADAR_FILE:'/tmp/radar/new.txt',
    YX_A5_KEYDIR_BIND_SOURCE:'/tmp/unused', YX_INSTANCE_WEB_PROXY_TOKEN:key(),
    YX_INSTANCE_PRODUCTION_PLUGINS:JSON.stringify(JSON.parse(file('exp10-plugins.json'))),
    YX_INSTANCE_PRODUCTION_CATALOG_TOKEN:key(), YX_INSTANCE_PRODUCTION_IMAGE_ID:image,
    YX_EXP10_DEFAULT_IMAGE_ID:canary ? 'sha256:' + key() : image,
    ...(canary && { YX_INSTANCE_CANARY_IMAGE_ID:image, YX_INSTANCE_CANARY_USER_ID:'u_1234567890ab' }),
  })
  return JSON.parse(execFileSync('docker',['compose','--env-file','/dev/null','-f','docker-compose.yml',
    '-f','docker-compose.exp10.yml','config','--no-env-resolution','--format','json'],
    {cwd:new URL('.',import.meta.url),env}))
}

test('resolved production and canary overlays, with isolation regressions', () => {
  assert.deepEqual(verify(render(true)),[])
  const stack = render(false)
  assert.deepEqual(verify(stack),[])
  for (const mutate of [
    x => x.spawner.build.target='default',
    x => x.spawner.volumes.push({source:'/var/run/docker.sock',target:'/other'}),
    x => x['docker-api-proxy'].networks['tenant-net']={},
    x => x['docker-api-proxy'].environment.YX_PROXY_RUNTIME='runc',
    x => x['study-backend'].environment.YX_BROWSER_PROOF_KEY=key(),
    x => x['study-backend'].environment.YX_DESK_PILOT_TENANT='old',
    x => x.spawner.environment.YX_INSTANCE_PRODUCTION_PLUGINS='[]',
    x => x.spawner.environment.YX_INSTANCE_WEB_PROXY_TOKEN=x.spawner.environment.YX_PLATFORM_CONFIG_TOKEN,
    x => x.spawner.environment.YX_INSTANCE_IMAGE='mutable:latest',
  ]) {
    const changed=structuredClone(stack)
    mutate(changed.services)
    assert.ok(verify(changed).length)
  }
})

test('Docker proxy accepts the exact production pin in both release modes', async () => {
  const { loadConfig } = await import('../../services/docker-api-proxy/src/config.ts')
  const { validateContainerCreate } = await import('../../services/docker-api-proxy/src/validate.ts')
  const captured = file('../../services/docker-api-proxy/test/fixtures/cli-shapes.jsonl')
    .trim().split('\n').map(line => JSON.parse(line)).find(r => r.head.includes('containers/create'))
  for (const canary of [true, false]) {
    const stack = render(canary)
    const env = stack.services.spawner.environment
    const proxy = loadConfig({
      ...stack.services['docker-api-proxy'].environment,
      YX_PROXY_SECCOMP_FILE:fileURLToPath(new URL('../security/seccomp-bwrap.json', import.meta.url)),
    })
    const instance = 'inst_0123456789abcdef'
    const tenant = 't_1234567890abcdef'
    const body = JSON.parse(captured.body)
    body.Labels = {'yx.spawner.managed':'true','yx.tenant-id':tenant,'yx.instance-id':instance}
    body.HostConfig.NetworkMode = proxy.tenantNetwork
    body.HostConfig.Runtime = proxy.runtime
    body.HostConfig.Binds = [`yx-tenant-${tenant}-data:/data`]
    body.Env = ['YX_STUDY_PRODUCTION=1', 'YX_TENANT_ID='+tenant, 'YX_INSTANCE_ID='+instance]
    const validate = () => validateContainerCreate(body, 'yx-inst-'+instance, proxy)
    body.Image = env.YX_INSTANCE_PRODUCTION_IMAGE_ID
    assert.equal(validate().ok, true)
    body.Image = 'sha256:'+key()
    assert.equal(validate().code, 'create_image_not_allowed')
    env.YX_INSTANCE_PRODUCTION_IMAGE_ID = body.Image
    assert.ok(verify(stack).includes('image-pins'))
  }
})
