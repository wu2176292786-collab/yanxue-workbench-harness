import { lstatSync, readFileSync, readdirSync } from 'node:fs'
import { join, resolve, basename } from 'node:path'
import { z } from 'zod'
import { expertId, type ExpertCard } from '../shared/catalog.ts'

const text = z.string().trim().min(1).max(240)
const names = z.array(text).max(64)
const manifestSchema = z.strictObject({
  schemaVersion: z.literal(1), expertType: z.literal('agent'),
  id: z.string().max(64).regex(expertId),
  version: z.string().max(32).regex(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/),
  order: z.number().int().nonnegative().optional(),
  displayName: text.max(40), profession: text, description: text, category: text.max(32),
  tags: z.array(text.max(32)).min(1).max(8).refine(items => new Set(items).size === items.length),
  quickPrompts: z.array(text).length(3).refine(items => new Set(items).size === 3),
  avatar: z.literal('avatars/expert.webp'), entry: text,
  skills: z.strictObject({shared:names, local:names}),
  tools: z.strictObject({read:names, write:names, generate:names}),
  context: z.strictObject({projectForWrite:z.literal(true), fields:names}),
  modelPreferences: names, outputs: names.min(1),
})

function read(root: string, folder: string, file: string, limit: number) {
  const dir = join(root, folder)
  if (!lstatSync(dir, {throwIfNoEntry:false})?.isDirectory()) throw new Error(folder + ' 目录无效')
  const path = join(dir, file)
  const stat = lstatSync(path, {throwIfNoEntry:false})
  if (!stat?.isFile() || !stat.size || stat.size > limit) throw new Error(file + ' 缺失、类型或大小无效')
  return readFileSync(path)
}

function loadPack(root: string, id: string) {
  const json = read(root, '.study-plugin', 'plugin.json', 32 * 1024)
  const parsed = manifestSchema.safeParse(JSON.parse(json.toString('utf8')))
  if (!parsed.success) throw new Error('清单字段无效 ' + (parsed.error.issues[0].path.join('.') || 'plugin.json'))
  const manifest = parsed.data
  if (manifest.id !== id || manifest.entry !== 'agents/' + id + '.md') throw new Error('目录、标识与角色入口不一致')
  const role = read(root, 'agents', id + '.md', 32 * 1024).toString('utf8').replaceAll('\r\n', '\n')
  // Narrow v1 header. Never evaluate arbitrary YAML, paths, scripts or connectors.
  const match = /^---\nname: ([a-z0-9-]+)\ndescription: ([^\n]+)\n---\n([\s\S]+)$/.exec(role)
  if (!match || match[1] !== id || !match[2].trim() || !match[3].trim() || /[\0\uFFFD]/.test(role)) {
    throw new Error('角色文件头或正文无效')
  }
  const image = read(root, 'avatars', 'expert.webp', 128 * 1024)
  if (image.length < 25 || image.toString('latin1', 0, 4) !== 'RIFF' ||
      image.readUInt32LE(4) + 8 !== image.length || image.toString('latin1', 8, 12) !== 'WEBP' ||
      !['VP8 ', 'VP8L', 'VP8X'].includes(image.toString('latin1', 12, 16)) ||
      image.readUInt32LE(16) > image.length - 20) throw new Error('头像 WebP 文件头无效')
  const {version, displayName:name, profession, description, category, tags, quickPrompts} = manifest
  const card: ExpertCard = {id, version, name, profession, description, category, tags, quickPrompts,
    avatar: 'data:image/webp;base64,' + image.toString('base64')}
  return {card, instructions: match[3].trim(), manifest}
}

type Package = ReturnType<typeof loadPack>
const bundled = resolve(import.meta.dirname, basename(import.meta.dirname) === 'lib' ? '..' : '../..', 'packs')

// One trusted official directory per instance. Each synchronous scan publishes one complete snapshot.
export function createCatalog(directory = process.env.YX_EXPERT_DIR || bundled) {
  const published = new Map<string, Package>()
  let current = new Map<string, Package>()
  let lastIssues = ''
  function refresh(warn?: (message: string) => void) {
    const next = new Map<string, Package>()
    const issues: string[] = []
    try {
      if (!lstatSync(directory).isDirectory()) throw new Error()
      for (const entry of readdirSync(directory, {withFileTypes:true})) {
        const id = entry.name
        if (id.startsWith('.') || entry.isFile()) continue
        if (!entry.isDirectory() || !expertId.test(id) || id.length > 64) {
          issues.push(JSON.stringify(id) + ' 专家目录名或类型无效')
          continue
        }
        try {
          const pack = loadPack(join(directory, id), id)
          const key = id + '/' + pack.card.version
          const existing = published.get(key)
          if (existing && JSON.stringify(existing) !== JSON.stringify(pack)) throw new Error('同版本内容冲突，请更新版本')
          published.set(key, existing ?? pack)
          next.set(id, existing ?? pack)
        } catch (error) {
          const reason = error instanceof SyntaxError ? '清单 JSON 无效'
            : error instanceof Error && !('code' in error) ? error.message : '文件读取失败'
          issues.push(id + ' ' + reason)
        }
      }
    } catch {
      issues.push('专家根目录不可读')
    }
    current = next
    const message = issues.join('；')
    if (warn && message !== lastIssues) {
      warn(message || '专家目录已恢复')
      lastIssues = message
    }
    const ordered = Array.from(current.values()).sort((a,b) =>
      (a.manifest.order ?? Infinity) - (b.manifest.order ?? Infinity) || a.card.id.localeCompare(b.card.id))
    return {cards:ordered.map(pack => pack.card), issues}
  }
  function active(id: string, version: string) {
    const pack = current.get(id)
    if (!pack) throw new Error('专家任务与当前消息不匹配，请重新发送')
    if (pack.card.version !== version) throw new Error('专家版本不可用，请刷新工作台')
    return pack
  }
  return {
    refresh,
    active,
    // The controller already admitted this message. A retry may need a retired version.
    forTask(id: string, version: string) {
      return published.get(id + '/' + version) ?? active(id, version)
    },
  }
}
