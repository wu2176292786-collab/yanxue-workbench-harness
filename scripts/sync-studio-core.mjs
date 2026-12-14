#!/usr/bin/env node
/**
 * 图像工作台物料层的两份文件保持逐字相同。
 *   权威：study-mock/server/src/studio/{materials,prompts}.ts
 *   镜像：plugins/study-material-design/src/client/studio/{materials,prompts}.ts
 *
 *   node scripts/sync-studio-core.mjs          把权威版本复制到镜像
 *   node scripts/sync-studio-core.mjs --check  只检查，不一致时退出码 1
 */
import { readFileSync, writeFileSync } from 'node:fs'

const FILES = ['materials.ts', 'prompts.ts']
const source = file => new URL(`../study-mock/server/src/studio/${file}`, import.meta.url)
const mirror = file => new URL(`../plugins/study-material-design/src/client/studio/${file}`, import.meta.url)
const check = process.argv.includes('--check')

let drift = 0
for (const file of FILES) {
  const wanted = readFileSync(source(file), 'utf8')
  if (readFileSync(mirror(file), 'utf8') === wanted) continue
  drift += 1
  if (check) console.error(`[sync-studio-core] ${file} 两份不一致`)
  else { writeFileSync(mirror(file), wanted); console.log(`[sync-studio-core] 已同步 ${file}`) }
}
if (check && drift > 0) process.exit(1)
if (drift === 0) console.log('[sync-studio-core] 两份一致')
