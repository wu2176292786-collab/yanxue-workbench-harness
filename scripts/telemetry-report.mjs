#!/usr/bin/env node
/**
 * 把埋点文件读成一张汇总表（给人看的）。
 *
 *   node scripts/telemetry-report.mjs <telemetry.jsonl> [--days 7] [--tenant <租户编号>]
 *
 * 不带 --tenant 时把所有租户合在一起看。只有数字，没有任何内容。
 */
import { existsSync, readFileSync } from 'node:fs'

const [file, ...rest] = process.argv.slice(2)
const arg = name => { const i = rest.indexOf(`--${name}`); return i >= 0 ? rest[i + 1] : undefined }
if (!file || !existsSync(file)) { console.error('用法：node scripts/telemetry-report.mjs <telemetry.jsonl> [--days 7] [--tenant <租户编号>]'); process.exit(2) }

const { summarize } = await import(new URL('../study-mock/server/src/telemetry/index.ts', import.meta.url).href)
const days = Number(arg('days') ?? 7)
const tenant = arg('tenant')
const since = Date.now() - days * 86_400_000
const events = readFileSync(file, 'utf8').split('\n').flatMap(line => { try { return line.trim() ? [JSON.parse(line)] : [] } catch { return [] } })
  .filter(event => event.at >= since && (tenant === undefined || event.tenantId === tenant))
const s = summarize(events, days)

console.log(`最近 ${days} 天：${s.events} 个事件，${s.projects} 个项目${tenant ? `（租户 ${tenant}）` : '（所有租户）'}\n`)
console.log('操作'.padEnd(34) + '用户'.padStart(6) + 'Agent'.padStart(8) + '被拦'.padStart(6))
for (const [op, n] of Object.entries(s.ops).sort()) console.log(op.padEnd(36) + String(n.user).padStart(6) + String(n.agent).padStart(8) + String(n.rejected).padStart(8))
if (Object.keys(s.rejections).length) {
  console.log('\n被哪条规则拦下'.padEnd(35) + '用户'.padStart(6) + 'Agent'.padStart(8))
  for (const [code, n] of Object.entries(s.rejections).sort((a, b) => (b[1].user + b[1].agent) - (a[1].user + a[1].agent))) console.log(code.padEnd(36) + String(n.user).padStart(6) + String(n.agent).padStart(8))
}
console.log(`\nAgent 在物料清单里填的字段：${s.sheet.agentFieldsWritten} 个；其中被用户改掉或清空：${s.sheet.agentFieldsOverwrittenByUser} 个${s.sheet.agentOverwriteRate === null ? '' : `（${Math.round(s.sheet.agentOverwriteRate * 100)}%）`}`)
console.log(`确认物料清单：点了 ${s.confirm.clicks} 次${s.confirm.medianMs === null ? '' : `，从出现到点击的中位数 ${(s.confirm.medianMs / 1000).toFixed(1)} 秒，2 秒内就点的 ${s.confirm.under2s} 次`}`)
