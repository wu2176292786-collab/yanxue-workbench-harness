/** 一次性迁移：按提示词摘要反推 photo key → 缓存文件 的映射 */
import { createHash } from 'node:crypto'
import { existsSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { documentaryPrompt } from '../src/photo-client.ts'

const here = dirname(fileURLToPath(import.meta.url))
const cacheDir = join(here, '..', '.photo-cache')

const STYLE = 'Chinese elementary students in blue uniforms with red scarves at a space science museum in China.'
const shots: Record<string, string> = {
  cover: `${STYLE} Children looking up in awe at a towering rocket exhibit, viewed from behind.`,
  hallWide: `${STYLE} Wide view, students walking among spacecraft exhibits under a large suspended Earth model.`,
  engine: `${STYLE} Two children crouching to examine a large rocket engine nozzle display.`,
  discuss: `${STYLE} Three students discussing in front of a satellite model, one holding a worksheet.`,
  walking: `${STYLE} Students walking in line with their teacher along the museum corridor.`,
  writing: `${STYLE} A student writing notes on a worksheet in front of a space capsule exhibit.`,
  suitcase: `${STYLE} Children gathered at a glass case with a white astronaut spacesuit, one girl pointing.`,
  rocketMake: `${STYLE} Two students at a classroom table assembling a water rocket from plastic bottles.`,
  launch: `Chinese elementary students in blue uniforms on an outdoor plaza watching a small water rocket launching, blue sky.`,
  closing: `${STYLE} Students lying on the floor of a dark planetarium looking up at projected stars, dim blue light.`,
  counting: `${STYLE} A teacher with a small flag counting her line of students at the museum entrance.`,
  hallbanner: `${STYLE} Wide panoramic view of the museum hall, students scattered in small groups exploring exhibits, depth, natural light.`,
}
// hallbanner 当时用的提示词（与 demo 一致）
shots.hallbanner = '航天馆大厅全景 学生队伍分散参观 展厅纵深 自然光'

const map: Record<string, string> = {}
for (const [key, scene] of Object.entries(shots)) {
  const prompt = documentaryPrompt(scene)
  // 横版默认模型链都可能命中过，逐个试
  for (const model of ['gpt-image-2.6', 'gpt-image-2.6-flare', 'gpt-image-2.5-flare', 'gpt-image-2']) {
    const digest = createHash('sha256').update(`${model}|1536x1024|${prompt}`).digest('hex').slice(0, 16)
    const p = join(cacheDir, `${digest}.png`)
    if (existsSync(p)) { map[key] = p; break }
  }
}
console.log('映射结果:', Object.keys(map).length, '/', Object.keys(shots).length)
for (const k of Object.keys(shots)) if (!map[k]) console.log('  未命中:', k)
writeFileSync(join(cacheDir, 'key-map.json'), JSON.stringify(map, null, 2))
