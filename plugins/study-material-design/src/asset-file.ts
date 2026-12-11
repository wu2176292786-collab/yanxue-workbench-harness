/**
 * 读取 Agent 生成物并按字节校验类型。与宿主/后端无关，可独立单测：
 * `study_register_asset` 只相信这里验证过的文件。
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { basename, dirname, extname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
export const MAX_ASSET_BYTES = 32 * 1024 * 1024

export interface GeneratedFile {
  data: Buffer
  filename: string
  contentType: string
}

/** 按文件内容的魔数判断类型；与文件名无关。 */
function typeByMagic(data: Buffer): string | null {
  if (data.length >= 8 && data[0] === 0x89 && data.subarray(1, 4).toString('latin1') === 'PNG') return 'image/png'
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg'
  if (data.length >= 5 && data.toString('latin1', 0, 5) === '%PDF-') return 'application/pdf'
  if (data.length >= 2 && data.toString('latin1', 0, 2) === 'PK') return DOCX_MIME
  return null
}

const EXT_TYPE: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.pdf': 'application/pdf',
  '.docx': DOCX_MIME,
}

/**
 * 生成工具报告的 savedTo 与磁盘真实文件名可能不一致：
 * 已实测到报告全哈希 image-<64hex>.png 而磁盘上是短哈希 image-<8hex>.png。
 * 文件不存在时，在同目录按「报告名的哈希前缀」找唯一匹配项。
 */
export function resolveExistingFile(filePath: string): string | null {
  if (existsSync(filePath) && statSync(filePath).isFile()) return filePath
  const dir = dirname(filePath)
  const name = basename(filePath)
  // image-<hash>.png 形态：哈希前缀互相包含时视为同一文件。
  const match = /^(image-[0-9a-f]{8})(?:[0-9a-f]*)(\.(?:png|jpe?g|pdf|docx))?$/i.exec(name)
  if (!match) return null
  const prefix = match[1]!.toLowerCase()
  let entries: string[] = []
  try { entries = readdirSync(dir) } catch { return null }
  const candidates = entries.filter((entry) => entry.toLowerCase().startsWith(prefix))
  // 短哈希是长哈希的前缀：readdir 命中报告名自身已被 existsSync 排除，
  // 这里只接受唯一候选，避免把别张图错登记进来。
  const files = candidates.filter((entry) => {
    try { return statSync(join(dir, entry)).isFile() } catch { return false }
  })
  return files.length === 1 ? join(dir, files[0]!) : null
}

/** Read a generated file and verify its bytes match the claimed type. */
export function readGeneratedFile(filePath: string): GeneratedFile {
  if (!isAbsolute(filePath)) {
    throw new Error(`文件路径必须是绝对路径（收到「${filePath}」）。请原样使用生成工具返回的 savedTo 或文件路径。`)
  }
  const actual = resolveExistingFile(filePath)
  if (!actual) throw new Error(`找不到这个文件：${filePath}。请确认它来自本次会话的生成结果。`)
  const stat = statSync(actual)
  if (stat.size > MAX_ASSET_BYTES) throw new Error('文件超过 32MB，素材中心暂不接收。')
  const data = readFileSync(actual)
  const ext = extname(actual).toLowerCase()
  const magicType = typeByMagic(data)
  const extType = EXT_TYPE[ext] ?? null
  // 附件仓库的存档经常没有扩展名：这时按文件内容判定，不再误报「只接收 PNG/JPEG…」。
  if (!magicType && !extType) {
    throw new Error('素材中心只接收 PNG / JPEG 图片和 PDF / DOCX 文档；这个文件的内容不属于这几类，无法登记。')
  }
  if (!magicType) {
    throw new Error(`文件内容与扩展名不一致，无法登记。请确认生成结果没有被截断或改坏（扩展名 ${ext}）。`)
  }
  if (extType && magicType !== extType) {
    throw new Error(`文件内容与扩展名不一致，无法登记。内容实际是 ${magicType}，扩展名是 ${ext}；请确认生成结果没有被截断或改坏。`)
  }
  const contentType = magicType
  // 无扩展名的存档登记时补回正确扩展名，素材中心与下载方都按扩展名识别。
  let filename = basename(actual)
  if (!extType && magicType) {
    const suffix = { 'image/png': '.png', 'image/jpeg': '.jpg', 'application/pdf': '.pdf', [DOCX_MIME]: '.docx' }[magicType]
    filename += suffix
  }
  return { data, filename, contentType: contentType! }
}

/**
 * 手册工具只把 `/study-manual/files/<id>/<文件名>` 链接交给模型，模型不持有
 * 绝对路径。按 study-manual 的产物目录约定把链接还原成本机文件：
 * 优先 YX_MANUAL_OUTPUT_DIR（部署覆盖），再试镜像固定目录 /data/manual，
 * 最后是仓库同级的 manual-demo（本地开发）。
 */
export function resolveManualFileUrl(fileUrl: string): string {
  const match = /^\/study-manual\/files\/([^/]+)\/(.+)$/.exec(fileUrl)
  if (!match) throw new Error(`fileUrl 必须是 study_generate_manual 或 study_generate_document 返回的 /study-manual/files/… 链接，收到：${fileUrl}`)
  let id = ''
  let rest = ''
  try {
    id = decodeURIComponent(match[1]!)
    rest = decodeURIComponent(match[2]!)
  } catch {
    throw new Error('fileUrl 编码不正确，无法定位手册文件')
  }
  if (!id || !rest || id.includes('..') || rest.includes('..')) throw new Error('fileUrl 路径不合法')
  const roots = [
    process.env.YX_MANUAL_OUTPUT_DIR,
    '/data/manual',
    resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'manual-demo'),
    join(process.cwd(), 'manual-demo'),
  ].filter((root): root is string => Boolean(root))
  for (const root of roots) {
    const candidate = resolve(root, id, rest)
    if (candidate.startsWith(resolve(root) + '/') && existsSync(candidate)) return candidate
  }
  throw new Error('找不到这份手册在磁盘上的位置。请把生成目录里的绝对路径直接传给 filePath，或确认 YX_MANUAL_OUTPUT_DIR 配置正确。')
}
