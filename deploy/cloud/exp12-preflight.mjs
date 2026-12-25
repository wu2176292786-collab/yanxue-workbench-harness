// Reads resolved Compose and a private inventory. Never print either, even on validation errors.
import { createHash } from 'node:crypto'
import { readGrants } from '../../services/docker-api-proxy/src/grants.ts'
import { lstatSync, readFileSync } from 'node:fs'
import { isDeepStrictEqual as equal } from 'node:util'
import { loadConfig } from '../../services/spawner/src/config.ts'

const image = /^sha256:[a-f0-9]{64}$/
const control = 'docker-net'
const tenant = 'tenant-net'

function stable(service, reference) {
  const endpoint = service.networks[tenant]
  return !!reference?.ipv4_address && !!reference.mac_address &&
    reference.ipv4_address === endpoint.ipv4_address && reference.mac_address === endpoint.mac_address
}

function immutableBind(service, target) {
  const matches = service.volumes.filter(v => v.target === target)
  return !!target && matches.length === 1 && matches[0].type === 'bind' && matches[0].read_only === true
}

function sameMounts(service, volumes, expected, root) {
  if (!expected?.some(v => v.target === root && !v.read_only)) return false
  const actual = service.volumes.filter(v => v.target === root || v.target.startsWith(root + '/'))
  if (actual.length !== expected.length) return false
  return expected.every(({type, source, target, read_only}) => {
    const matches = actual.filter(v => v.target === target)
    if (matches.length !== 1) return false
    const [v] = matches
    const name = type === 'volume' ? volumes?.[v.source]?.name : v.source
    return !!source && name === source && v.type === type && !v.volume?.subpath &&
      (v.read_only ?? false) === read_only
  })
}

export function verify({services, networks, volumes}, ref) {
  const failures = []
  function check(ok, reason) { if (!ok) failures.push(reason) }
  const scheduler = services.spawner, proxy = services['docker-api-proxy'], backend = services['study-backend']
  const s = scheduler.environment, b = backend.environment, p = proxy.environment
  try {
    const config = loadConfig(s)
    check(config.env === 'production' && !config.instances.production && !config.instances.canary?.pilot &&
      config.instances.deskPilot && s.YX_INSTANCE_CATALOG_TOKEN, 'pilot-only')
    check(equal(config.instances.prewarmHoldIds.slice().sort(),ref.heldPool.slice().sort()), 'held-pool')
  } catch { failures.push('scheduler-config') }
  check(s.YX_PLATFORM_DIR === '/etc/yx/agent-config' && b.YX_DATA_DIR === '/data' &&
    sameMounts(scheduler, volumes, ref.mounts?.spawner, s.YX_PLATFORM_DIR) &&
    sameMounts(backend, volumes, ref.mounts?.backend, '/data'), 'data-mounts')
  const pins = [ref.defaultImage, ref.canaryImage]
  check([...pins,scheduler.image,proxy.image,backend.image].every(value => image.test(value)) &&
    pins[0] === s.YX_INSTANCE_IMAGE && pins[1] === s.YX_INSTANCE_CANARY_IMAGE_ID &&
    equal(pins,p.YX_PROXY_ALLOWED_IMAGES.split(/\s+/)), 'image-pins')
  check(ref.pilotUser === s.YX_INSTANCE_CANARY_USER_ID && ref.pilotUser === s.YX_STUDENT_A5_PILOT_USER_ID &&
    s.YX_STUDENT_A5_BROWSER_PROOF_KEY && ref.pilotVersion === s.YX_DESK_PILOT_VERSION &&
    ref.pilotDigest === s.YX_DESK_PILOT_SHA256 && [s,b].every(e =>
      e.YX_DESK_PILOT_INSTANCE === ref.pilotInstance && e.YX_DESK_PILOT_TENANT === ref.pilotTenant) &&
    b.YX_DESK_TENANT_MODE === 'pilot' && b.YX_DESK_DB === '/data/tenant-desks.sqlite' &&
    b.NODE_ENV === 'production' && b.YX_LOCAL_TRUST_BROWSER !== '1' && b.TENANT_AUTH_MODE === 'required', 'pilot')
  if (ref.pilotVersion === '0.4.17' || ref.pilotVersion === '0.4.18') {
    check(['WORKER_TOKEN','BILLING_TOKEN','REVIEW_TOKEN','ROTATING'].every(k=>
      s['YX_DESK_'+k] && s['YX_DESK_'+k]===b['YX_DESK_'+k]) &&
      b.YX_DESK_PAID===ref.deskPaid && b.YX_DESK_BILLING_URL==='http://spawner:8080' &&
      Number.isSafeInteger(+b.YX_DESK_SPEND_LIMIT) && +b.YX_DESK_SPEND_LIMIT>0 &&
      +b.YX_DESK_SPEND_LIMIT<=500, 'desk-accounting')
  }
  check(stable(scheduler,ref.spawner) && stable(backend,ref.backend) &&
    s.YX_INSTANCE_STUDY_API_BASE === 'http://' + ref.backend.ipv4_address + ':8896' &&
    s.YX_PLATFORM_INTERNAL_BASE_URL === 'http://' + ref.spawner.ipv4_address + ':8080', 'endpoints')
  check(['ISSUER','AUDIENCE','SECRET'].every(k => b['TENANT_TOKEN_'+k] && b['TENANT_TOKEN_'+k] === s['YX_TENANT_TOKEN_'+k]) &&
    s.YX_BROWSER_PROOF_KEY === b.YX_BROWSER_PROOF_KEY &&
    services['web-proxy'].environment.YX_WEB_PROXY_TOKEN === s.YX_INSTANCE_WEB_PROXY_TOKEN &&
    b.YX_WEB_PROXY_TOKEN === s.YX_INSTANCE_WEB_PROXY_TOKEN, 'credentials')
  const members = Object.keys(services).filter(k => Object.hasOwn(services[k].networks ?? {},control)).sort()
  check(networks[tenant].internal && networks[control].internal && networks[control].name === 'yx-docker-net' &&
    networks[control].driver_opts?.['com.docker.network.bridge.gateway_mode_ipv4'] === 'isolated' &&
    equal(members,['docker-api-proxy','spawner']) && equal(Object.keys(proxy.networks),[control]) &&
    !proxy.ports?.length && s.DOCKER_HOST === 'tcp://docker-api-proxy:2375' &&
    s.YX_DOCKER_PROXY_URL === 'http://docker-api-proxy:2375', 'control-network')
  const socket = '/var/run/docker.sock'
  check(proxy.volumes.some(v => v.target === socket && v.source === socket) && !scheduler.privileged &&
    Object.values(services).every(svc => svc === proxy || !svc.volumes?.some(v =>
      [v.target,v.source].some(path => path?.endsWith('/docker.sock')))) &&
    !scheduler.volumes.some(v => ['/','/etc','/etc/yx','/var','/var/run','/run'].includes(v.source)), 'host-access')
  check(s.YX_INSTANCE_OWNER === 'yx-cloud' && p.YX_PROXY_OWNER === s.YX_INSTANCE_OWNER &&
    p.YX_PROXY_LEGACY_OWNER === 'exp10-unowned' && !p.YX_PROXY_LITELLM_CONTAINER &&
    p.YX_PROXY_RUNTIME === 'runsc' && s.YX_INSTANCE_RUNTIME === 'runsc' &&
    s.YX_INSTANCE_NETWORK === networks[tenant].name && p.YX_PROXY_TENANT_NETWORK === s.YX_INSTANCE_NETWORK &&
    s.YX_INSTANCE_ENDPOINT_MODE === 'container-ip' && !s.YX_INSTANCE_SECCOMP_PROFILE &&
    !proxy.privileged && proxy.read_only && proxy.cap_drop.includes('ALL') && !proxy.cap_add?.length &&
    proxy.security_opt.includes('no-new-privileges:true') &&
    immutableBind(proxy,p.YX_PROXY_SECCOMP_FILE) && immutableBind(proxy,p.YX_PROXY_VOLUME_GRANTS_FILE),'proxy-policy')
  check(immutableBind(scheduler,'/app/spawner/radar-upgrade/new.txt') && s.YX_RADAR_PUBLIC_DAILY === 'on','radar')
  return failures
}

export function verifyInventory({services}, ref) {
  const failures = []
  const hash = data => createHash('sha256').update(data).digest('hex')
  const unchanged = ['spawner','study-backend','web-proxy'].every(name => {
    const [keys,expected] = ref.retained[name]
    return keys.length && hash(JSON.stringify(keys.map(k=>services[name].environment[k]))) === expected
  })
  if (!unchanged) failures.push('retained-settings')
  try {
    const p = services['docker-api-proxy']
    const grant = p.volumes.find(v=>v.target===p.environment.YX_PROXY_VOLUME_GRANTS_FILE)
    const info = lstatSync(grant.source)
    if (!info.isFile() || info.size>1_048_576 || (info.mode & 0o777)!==0o400 ||
        hash(readFileSync(grant.source))!==ref.grantsDigest) throw Error()
    const grants = readGrants(grant.source,p.environment.YX_PROXY_OWNER)
    if (grants.some(g => g.image !== (g.instance === ref.pilotInstance ? ref.canaryImage : ref.defaultImage))) {
      throw Error()
    }
  } catch { failures.push('grants') }
  return failures
}

if (import.meta.main) {
  try {
    const stack = JSON.parse(readFileSync(0,'utf8'))
    const ref = JSON.parse(readFileSync(process.argv[2],'utf8'))
    const failures = verify(stack,ref)
    if (!failures.length) failures.push(...verifyInventory(stack,ref))
    console.log(JSON.stringify({scope:'resolved-compose-only',failures}))
    if (failures.length) process.exitCode = 1
  } catch {
    console.error('EXP-12 invalid input, do not switch')
    process.exitCode = 1
  }
}
