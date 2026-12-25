import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { loadConfig } from '../../services/spawner/src/config.ts'

const key = () => randomBytes(32).toString('hex')
const pin = () => 'sha256:' + key()
const pilot = 'u_123456789012'
const held = 'inst_1234567890abcdef'
const cwd = new URL('.',import.meta.url)
function render(overrides = {}) {
  const env = { PATH:process.env.PATH, HOME:process.env.HOME }
  for (const name of readFileSync(new URL('required-vars.txt',cwd),'utf8').split(/\n/).filter(k => /^[A-Z_0-9]+$/.test(k))) {
    env[name] = name.endsWith('_IMAGE') ? 'test:release' : key()
  }
  Object.assign(env,{
    YX_A5_KEYDIR_BIND_SOURCE:'/tmp/unused',
    YX_EXP12_LEARNING_BETA_OPT_IN:'off',
    YX_EXP12_LEARNING_REVIEW_LABELS_JSON:JSON.stringify({review:'原有标记',sample:'alpha beta'}),
    YX_EXP12_SPAWNER_IMAGE:pin(), YX_EXP12_BACKEND_IMAGE:pin(), YX_EXP12_PROXY_IMAGE:pin(),
    YX_EXP12_DEFAULT_IMAGE:pin(), YX_EXP12_CANARY_IMAGE:pin(),
    YX_EXP12_RADAR_FILE:'/tmp/radar/new.txt', YX_EXP12_GRANTS_FILE:'/tmp/private/verified.json',
    YX_EXP12_PLATFORM_TOKEN:key(), YX_INSTANCE_CATALOG_TOKEN:key(),
    YX_EXP12_SPAWNER_MAC:'02:aa:00:00:00:01', YX_EXP12_BACKEND_MAC:'02:aa:00:00:00:02',
    YX_EXP12_PILOT_USER:pilot, YX_EXP12_HOLD_IDS:held, YX_DESK_PILOT_VERSION:'0.4.17',
    YX_DESK_PILOT_TENANT:'t_0111111111111111', YX_DESK_PILOT_INSTANCE:'inst_2111111111111111',
    YX_DESK_PILOT_TOKEN:key(), YX_DESK_PILOT_SHA256:key(), YX_STUDENT_A5_BROWSER_PROOF_KEY:key(),
  })
  Object.assign(env,overrides)
  const paid = {YX_DESK_WORKER_TOKEN:key(), YX_DESK_REVIEW_TOKEN:key(), YX_DESK_BILLING_TOKEN:key(),
    YX_DESK_ROTATING:'on'}
  const old = { services: { 'study-backend': {environment:{ ...paid, YX_DESK_PAID:'on',
    YX_DESK_PRESS:'on', YX_DESK_BILLING_URL:'http://spawner:8080', YX_DESK_SPEND_LIMIT:'25'}}, spawner: {
    environment:{ ...paid, YX_DESK_REVIEW_URL:'http://172.32.40.11:8896', YX_INSTANCE_SECCOMP_PROFILE:'/etc/yx/seccomp-bwrap.json' },
    volumes:['/var/run/docker.sock:/var/run/docker.sock','/etc/yx:/etc/yx:ro'],
  }}}
  const stack = JSON.parse(execFileSync('docker',['compose','--env-file','/dev/null','-f','docker-compose.yml',
    '-f','-','-f','docker-compose.exp12.yml','config','--no-env-resolution','--format','json'],
    {cwd,env,input:JSON.stringify(old),stdio:'pipe'}))
  return {stack,env}
}

test('preserves backend learning settings even when supplied only by the old image', () => {
  const {stack,env} = render()
  for (const name of ['LEARNING_BETA_OPT_IN','LEARNING_REVIEW_LABELS_JSON']) {
    const input = 'YX_EXP12_' + name
    assert.equal(stack.services['study-backend'].environment['YX_' + name],env[input])
    assert.throws(() => render({[input]:''}), error => error.stderr.toString().includes(input))
  }
})

test('resolved scheduler keeps the pilot and default images with an isolated control path', () => {
  const {stack:{services,networks},env} = render()
  const scheduler = services.spawner, backend = services['study-backend'], proxy = services['docker-api-proxy']
  const s = scheduler.environment, b = backend.environment, p = proxy.environment
  const config = loadConfig(s)
  assert.equal(config.instances.production, undefined)
  assert.equal(config.instances.deskPilot.user,pilot)
  assert.equal(s.YX_STUDENT_A5_PILOT_USER_ID,pilot)
  assert.equal(s.YX_INSTANCE_IMAGE,env.YX_EXP12_DEFAULT_IMAGE)
  assert.equal(s.YX_INSTANCE_CANARY_IMAGE_ID,env.YX_EXP12_CANARY_IMAGE)
  assert.equal(s.YX_PLATFORM_CONFIG_TOKEN,env.YX_EXP12_PLATFORM_TOKEN)
  assert.equal(s.YX_INSTANCE_CATALOG_TOKEN,env.YX_INSTANCE_CATALOG_TOKEN)
  assert.equal(s.YX_INSTANCE_WEB_PROXY_TOKEN,services['web-proxy'].environment.YX_WEB_PROXY_TOKEN)
  assert.equal(s.YX_INSTANCE_WEB_PROXY_TOKEN,b.YX_WEB_PROXY_TOKEN)
  assert.equal(config.instances.prewarmHoldIds[0],held)
  assert.equal(b.YX_DESK_TENANT_MODE,'pilot')
  assert.equal(b.YX_DESK_PILOT_INSTANCE,config.instances.deskPilot.instance)
  assert.equal(backend.networks['tenant-net'].mac_address,env.YX_EXP12_BACKEND_MAC)
  assert.equal(scheduler.networks['tenant-net'].mac_address,env.YX_EXP12_SPAWNER_MAC)
  assert.ok(!scheduler.volumes.some(v => v.source.endsWith('docker.sock') || v.source==='/etc/yx'))
  assert.equal(p.YX_PROXY_ALLOWED_IMAGES, s.YX_INSTANCE_IMAGE+' '+s.YX_INSTANCE_CANARY_IMAGE_ID)
  assert.equal(networks['docker-net'].driver_opts['com.docker.network.bridge.gateway_mode_ipv4'],'isolated')
  assert.ok(proxy.volumes.some(v=>v.target===p.YX_PROXY_VOLUME_GRANTS_FILE && v.read_only))
})

test('control gate rejects a changed pin, socket, stale pool list, extra member or changed pilot', async () => {
  const { verify } = await import('./exp12-preflight.mjs')
  const {stack,env} = render()
  const ref = {
    defaultImage:env.YX_EXP12_DEFAULT_IMAGE, canaryImage:env.YX_EXP12_CANARY_IMAGE,
    pilotUser:pilot, pilotInstance:env.YX_DESK_PILOT_INSTANCE, pilotTenant:env.YX_DESK_PILOT_TENANT,
    pilotVersion:env.YX_DESK_PILOT_VERSION, pilotDigest:env.YX_DESK_PILOT_SHA256,
    spawner:{ipv4_address:'172.32.40.2',mac_address:env.YX_EXP12_SPAWNER_MAC},
    backend:{ipv4_address:'172.32.40.11',mac_address:env.YX_EXP12_BACKEND_MAC},
    heldPool:[held], deskPaid:'on',
    mounts:{
      spawner:[{type:'bind',source:'/etc/yx/agent-config',target:'/etc/yx/agent-config',read_only:false}],
      backend:[
        {type:'volume',source:'yx-cloud_study-data',target:'/data',read_only:false},
        {type:'volume',source:'yx-cloud_handbook-registry',target:'/data/registry',read_only:true},
        {type:'volume',source:'yx-cloud_handbook-store',target:'/data/handbook-store',read_only:false},
      ],
    },
  }
  assert.deepEqual(verify(stack,ref),[])
  const next = structuredClone(stack)
  const pilot18 = {...ref, pilotVersion:'0.4.18'}
  next.services.spawner.environment.YX_DESK_PILOT_VERSION = pilot18.pilotVersion
  assert.deepEqual(verify(next,pilot18),[])
  assert.ok(verify(next,ref).includes('pilot'))
  for (const key of ['WORKER_TOKEN','REVIEW_TOKEN','BILLING_TOKEN','ROTATING','PAID','BILLING_URL','SPEND_LIMIT']) {
    const bad = structuredClone(next)
    delete bad.services['study-backend'].environment['YX_DESK_'+key]
    assert.ok(verify(bad,pilot18).includes('desk-accounting'),key)
  }
  next.services.spawner.environment.YX_DESK_PILOT_VERSION = '0.4.19'
  assert.ok(verify(next,{...ref,pilotVersion:'0.4.19'}).includes('scheduler-config'))
  for (const [service,target] of [['spawner','/etc/yx/agent-config'],['study-backend','/data']]) {
    for (const mutate of [
      v => v.source='/tmp/empty',
      v => v.target+='/wrong',
      v => v.read_only=true,
      v => v.type='tmpfs',
      v => v.volume={subpath:'empty'},
    ]) {
      const changed=structuredClone(stack)
      mutate(changed.services[service].volumes.find(v=>v.target===target))
      assert.ok(verify(changed,ref).includes('data-mounts'), service+' '+mutate)
    }
  }
  const alias=structuredClone(stack)
  alias.volumes['study-data'].name='yx-cloud_empty'
  assert.ok(verify(alias,ref).includes('data-mounts'))
  for (const mutate of [
    x => x['study-backend'].volumes.push({type:'bind',source:'/tmp',target:'/data/projects'}),
    x => x.spawner.volumes.push({type:'bind',source:'/tmp',target:'/etc/yx/agent-config/plugins'}),
    x => x.spawner.environment.YX_INSTANCE_CANARY_IMAGE_ID=pin(),
    x => x.spawner.environment.YX_PREWARM_HOLD_IDS='inst_0000000000000000',
    x => x.spawner.environment.YX_INSTANCE_CATALOG_TOKEN=x.spawner.environment.YX_PLATFORM_CONFIG_TOKEN,
    x => x.spawner.environment.YX_STUDENT_A5_PILOT_USER_ID='u_abcdef123456',
    x => x.spawner.volumes.push({source:'/var/run/docker.sock',target:'/other'}),
    x => x.spawner.volumes.push({source:'/etc/yx',target:'/secrets'}),
    x => x.spawner.environment.DOCKER_CONTEXT='unsafe',
    x => x.spawner.environment.YX_INSTANCE_PRODUCTION_IMAGE_ID=pin(),
    x => x['web-proxy'].networks['docker-net']={},
    x => x['docker-api-proxy'].environment.YX_PROXY_LITELLM_CONTAINER='litellm',
    x => x['docker-api-proxy'].networks['tenant-net']={},
    x => x['docker-api-proxy'].ports=[{target:2375}],
    x => x['docker-api-proxy'].environment.YX_PROXY_LEGACY_OWNER='yx-cloud',
    x => x['docker-api-proxy'].volumes.find(v=>v.target.includes('grants')).read_only=false,
    x => x['study-backend'].networks['tenant-net'].mac_address='02:cc:00:00:00:07',
    x => x['study-backend'].environment.YX_DESK_TENANT_MODE='on',
    x => x['study-backend'].environment.TENANT_TOKEN_AUDIENCE='other',
    x => x['study-backend'].environment.YX_DESK_WORKER_TOKEN=key(),
    x => x['study-backend'].environment.YX_DESK_PAID='off',
    x => x['study-backend'].environment.YX_DESK_BILLING_URL='http://other:8080',
  ]) {
    const changed=structuredClone(stack)
    mutate(changed.services)
    assert.ok(verify(changed,ref).length, String(mutate))
  }
})

test('private preflight binds the grants file and retained service settings to the inventory', async t => {
  const { verifyInventory } = await import('./exp12-preflight.mjs')
  const { chmodSync, mkdtempSync, rmSync, writeFileSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { createHash } = await import('node:crypto')
  const { stack } = render()
  const dir = mkdtempSync(tmpdir() + '/exp12-')
  t.after(() => rmSync(dir,{recursive:true,force:true}))
  const path = dir + '/grants.json'
  const proxy = stack.services['docker-api-proxy']
  proxy.volumes.find(v=>v.target.includes('grants')).source = path
  const grant = { owner:'yx-cloud',volumes:[{volume:'yx-prewarm-'+held+'-data', instance:held, original:key(),
    image:stack.services.spawner.environment.YX_INSTANCE_IMAGE, tenant:null, mode:'hold', created:'2026-12-25T00:00:00Z'}] }
  writeFileSync(path, JSON.stringify(grant), { mode:0o400 })
  const hash = data => createHash('sha256').update(JSON.stringify(data)).digest('hex')
  const ref = {grantsDigest:hash(grant),retained:{},defaultImage:grant.volumes[0].image,
    pilotInstance:stack.services.spawner.environment.YX_DESK_PILOT_INSTANCE,
    canaryImage:stack.services.spawner.environment.YX_INSTANCE_CANARY_IMAGE_ID}
  for (const name of ['spawner','web-proxy','study-backend']) {
    const env = stack.services[name].environment
    const names = Object.keys(env).sort()
    ref.retained[name] = [names,hash(names.map(k=>env[k]))]
  }
  assert.deepEqual(verifyInventory(stack,ref),[])
  assert.ok(verifyInventory(stack,{...ref,defaultImage:ref.canaryImage}).includes('grants'))
  stack.services.spawner.environment.YX_SESSION_SECRET=key()
  assert.ok(verifyInventory(stack,ref).includes('retained-settings'))
  chmodSync(path,0o600)
  assert.ok(verifyInventory(stack,ref).includes('grants'))
  writeFileSync(path,'{}')
  chmodSync(path,0o400)
  assert.ok(verifyInventory(stack,ref).includes('grants'))
})
