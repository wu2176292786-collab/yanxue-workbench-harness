#!/usr/bin/env node
/**
 * 容器健康检查（TASK-1.2 / 契约 1 §7）。
 *
 * 上游没有 /health 端点，这里按契约做三层探测，且不调用任何模型：
 *   Liveness  GET /connect（不带 token）          期望 401 —— 证明端口在监听、认证插件已挂载
 *   Readiness GET /?token=<launch token>          期望 303 + Set-Cookie（页面 Cookie）
 *             GET / 携带页面 Cookie               期望 200 text/html
 *
 * token 从 entrypoint 写下的 /data/dsh-home/run/launch-token 读取（0400）。
 * 成功退出 0，失败退出 1 并打印原因（不打印 token）。
 */

import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'

const RUN_DIR = (process.env.DSH_HOME || '/data/dsh-home') + '/run'
const PORT = '3180'

function read(path) {
  try { return readFileSync(path, 'utf8').trim() } catch { return '' }
}

function resolveHost() {
  const fromFile = read(`${RUN_DIR}/bind-host`)
  if (fromFile) return fromFile
  try {
    const first = execFileSync('hostname', ['-i'], { encoding: 'utf8' }).trim().split(/\s+/)[0]
    if (first) return first
  } catch { /* fall through */ }
  return '127.0.0.1'
}

const base = `http://${resolveHost()}:${PORT}`
const token = read(`${RUN_DIR}/launch-token`)
const timeout = AbortSignal.timeout(4000)

try {
  const liveness = await fetch(`${base}/connect`, { redirect: 'manual', signal: timeout })
  if (liveness.status !== 401) {
    console.error(`liveness failed: GET /connect -> ${liveness.status} (expected 401)`)
    process.exit(1)
  }

  if (!token) {
    console.error('readiness failed: launch token file missing (instance still booting?)')
    process.exit(1)
  }

  const exchanged = await fetch(`${base}/?token=${encodeURIComponent(token)}`, { redirect: 'manual', signal: timeout })
  if (exchanged.status !== 303) {
    console.error(`readiness failed: token exchange -> ${exchanged.status} (expected 303)`)
    process.exit(1)
  }
  const cookie = exchanged.headers.getSetCookie().map((value) => value.split(';')[0]).join('; ')
  if (!cookie) {
    console.error('readiness failed: token exchange returned no Set-Cookie')
    process.exit(1)
  }

  const page = await fetch(`${base}/`, { redirect: 'manual', headers: { cookie }, signal: timeout })
  const type = page.headers.get('content-type') ?? ''
  if (page.status !== 200 || !type.includes('text/html')) {
    console.error(`readiness failed: GET / -> ${page.status} ${type} (expected 200 text/html)`)
    process.exit(1)
  }

  if (['study-experts', 'study-production'].includes(process.env.YX_EXPERT_PROFILE)) {
    const response = await fetch(`${base}/study-experts/catalog`, {redirect:'error', headers:{cookie}, signal:timeout})
    const cards = response.ok && await response.json()
    const expected = ['resource-coordinator','cost-estimator','planning-designer','course-designer',
      'handbook-designer','safety-reviewer','material-designer']
    if (!Array.isArray(cards) || cards.length !== expected.length ||
        !expected.every(id => cards.some(card => card.id === id && card.version))) throw Error('工作台专家目录不完整')
  }
  process.stdout.write('ok\n')
} catch (error) {
  console.error(`healthcheck error: ${String(error)}`)
  process.exit(1)
}
