#!/usr/bin/env node
/**
 * 水墨工作台 Caddy 路由合同：Caddyfile 必须能 adapt，且默认上游是
 * ink59:42858；INK59_UPSTREAM 覆盖后适配结果必须跟着变。
 *
 *   node scripts/check-caddyfile.mjs
 */
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const CADDYFILE = join(root, 'deploy/cloud/caddy/Caddyfile')

export class CaddyInkRoute {
  static HOST = 'ink56.i.anxinban.art'
  static DEFAULT_UPSTREAM = 'ink59:42858'
  static PATH = '/ink'

  static adapt(upstream) {
    const env = { ...process.env }
    if (upstream) env.INK59_UPSTREAM = upstream
    else delete env.INK59_UPSTREAM
    const local = spawnSync('caddy', ['adapt', '--config', CADDYFILE, '--adapter', 'caddyfile'], {
      encoding: 'utf8',
      env,
    })
    if (local.error?.code !== 'ENOENT') return local
    const dockerArgs = [
      'run', '--rm',
      '-v', `${CADDYFILE}:/etc/caddy/Caddyfile:ro`,
    ]
    if (upstream) dockerArgs.push('-e', `INK59_UPSTREAM=${upstream}`)
    dockerArgs.push('caddy:2-alpine', 'caddy', 'adapt', '--config', '/etc/caddy/Caddyfile', '--adapter', 'caddyfile')
    return spawnSync('docker', dockerArgs, { encoding: 'utf8' })
  }

  static assertAdapted(text, upstream) {
    const problems = []
    if (!text.includes(CaddyInkRoute.HOST)) problems.push(`适配结果缺少主机 ${CaddyInkRoute.HOST}`)
    if (!text.includes(upstream)) problems.push(`适配结果缺少上游 ${upstream}`)
    if (!text.includes(CaddyInkRoute.PATH)) problems.push(`适配结果缺少路径 ${CaddyInkRoute.PATH}`)
    if (problems.length) throw new Error(problems.join('\n'))
  }
}

function run() {
  const adapted = CaddyInkRoute.adapt()
  if (adapted.status !== 0) {
    console.error(adapted.stderr || adapted.stdout || 'caddy adapt 失败')
    process.exit(adapted.status ?? 1)
  }
  CaddyInkRoute.assertAdapted(adapted.stdout, CaddyInkRoute.DEFAULT_UPSTREAM)

  const override = 'ink59-canary:42858'
  const overridden = CaddyInkRoute.adapt(override)
  if (overridden.status !== 0) {
    console.error(overridden.stderr || overridden.stdout || 'caddy adapt 覆盖失败')
    process.exit(overridden.status ?? 1)
  }
  CaddyInkRoute.assertAdapted(overridden.stdout, override)
  if (overridden.stdout.includes(CaddyInkRoute.DEFAULT_UPSTREAM)) {
    throw new Error(`INK59_UPSTREAM 覆盖后仍出现默认上游 ${CaddyInkRoute.DEFAULT_UPSTREAM}`)
  }
  console.log(`caddy ink59 route ok (${CaddyInkRoute.DEFAULT_UPSTREAM}, override ${override})`)
}

try {
  run()
} catch (error) {
  console.error(error.message)
  process.exit(1)
}
