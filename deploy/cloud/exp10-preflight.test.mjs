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
