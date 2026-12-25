// Consume resolved Compose JSON on stdin. Do not log configuration or exceptions.
import { readFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { loadConfig } from '../../services/spawner/src/config.ts'

const pins = JSON.parse(readFileSync(new URL('./exp10-plugins.json', import.meta.url)))
const immutable = /^sha256:[0-9a-f]{64}$/
export function verify({ services, networks }) {
  const failures = []
  function check(ok, reason) { if (!ok) failures.push(reason) }
  const spawner = services.spawner
  const proxy = services['docker-api-proxy']
  const backend = services['study-backend']
  const web = services['web-proxy']
  const s = spawner.environment, p = proxy.environment, b = backend.environment
  try {
    const config = loadConfig(s)
    check(s.NODE_ENV === 'production' && config.instances.production &&
      isDeepStrictEqual(config.instances.production.plugins, pins), 'production-catalog')
  } catch { failures.push('spawner-config') }
  const fallback = s.YX_INSTANCE_IMAGE
  const canary = s.YX_INSTANCE_CANARY_IMAGE_ID
  check(immutable.test(fallback) && (!canary || immutable.test(canary)) &&
    (canary || fallback) === s.YX_INSTANCE_PRODUCTION_IMAGE_ID &&
    !!canary === !!s.YX_INSTANCE_CANARY_USER_ID &&
    isDeepStrictEqual(p.YX_PROXY_ALLOWED_IMAGES.trim().split(/\s+/), [fallback, canary].filter(Boolean)), 'image-pins')
  const dockerMembers = Object.keys(services).filter(k => Object.hasOwn(services[k].networks ?? {}, 'docker-net')).sort()
  check(networks['docker-net'].internal === true && networks['tenant-net'].internal === true &&
    isDeepStrictEqual(dockerMembers, ['docker-api-proxy','spawner']) &&
    isDeepStrictEqual(Object.keys(proxy.networks), ['docker-net']) && !proxy.ports?.length &&
    s.DOCKER_HOST === 'tcp://docker-api-proxy:2375', 'docker-network')
  const socket = '/var/run/docker.sock'
  check(proxy.volumes.some(v => v.source === socket && v.target === socket) &&
    Object.values(services).every(service => service === proxy ||
      !service.volumes?.some(v => [v.source,v.target].some(path => path?.endsWith('/docker.sock')))), 'docker-socket')
  check(s.YX_INSTANCE_RUNTIME === 'runsc' && p.YX_PROXY_RUNTIME === 'runsc' &&
    p.YX_PROXY_LEGACY_OWNER === 'exp10-unowned' && p.YX_PROXY_OWNER !== p.YX_PROXY_LEGACY_OWNER &&
    p.YX_PROXY_OWNER === s.YX_INSTANCE_OWNER && p.YX_PROXY_TENANT_NETWORK === networks['tenant-net'].name &&
    p.YX_PROXY_TENANT_NETWORK === s.YX_INSTANCE_NETWORK && s.YX_INSTANCE_ENDPOINT_MODE === 'container-ip' &&
    proxy.volumes.some(v => v.read_only && v.target === p.YX_PROXY_SECCOMP_FILE), 'runtime')
  check(spawner.build?.target === 'study-production' && spawner.volumes.some(v =>
    v.target === '/app/spawner/radar-upgrade/new.txt' && v.type === 'bind' && v.read_only), 'radar')
  check(b.NODE_ENV === 'production' && !b.YX_DESK_PILOT_INSTANCE && b.YX_LOCAL_TRUST_BROWSER !== '1' &&
    b.TENANT_AUTH_MODE === 'required' && b.YX_DESK_TENANT_MODE === 'on' &&
    b.YX_DESK_DB === '/data/tenant-desks.sqlite' && !b.YX_DESK_PILOT_TENANT &&
    !b.YX_STUDENT_A5_DRAFT_TENANT && !s.YX_STUDENT_A5_PILOT_USER_ID &&
    backend.volumes.some(v => v.target === '/data' && !v.read_only) &&
    s.YX_INSTANCE_STUDY_API_BASE === 'http://' + backend.networks['tenant-net'].ipv4_address + ':8896', 'desk')
  check(['SECRET','ISSUER','AUDIENCE'].every(k => b['TENANT_TOKEN_'+k] === s['YX_TENANT_TOKEN_'+k]) &&
    b.YX_BROWSER_PROOF_KEY === s.YX_BROWSER_PROOF_KEY &&
    web.environment.YX_WEB_PROXY_TOKEN === s.YX_INSTANCE_WEB_PROXY_TOKEN &&
    b.YX_WEB_PROXY_TOKEN === s.YX_INSTANCE_WEB_PROXY_TOKEN, 'credential-mismatch')
  return failures
}

if (import.meta.main) {
  try {
    const failures = verify(JSON.parse(readFileSync(0,'utf8')))
    console.log(JSON.stringify({ scope:'compose-only', ok: !failures.length, failures }))
    if (failures.length) process.exitCode = 1
  } catch {
    console.error('EXP-10 invalid resolved Compose input')
    process.exitCode = 1
  }
}
