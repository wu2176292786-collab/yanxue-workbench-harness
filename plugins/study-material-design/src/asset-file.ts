/**
 * 读取 Agent 生成物并按字节校验类型。与宿主/后端无关，可独立单测：
 * `study_register_asset` 只相信这里验证过的文件。
 */
import { existsSync, readFileSync, statSync } from 'node:fs'
import { basename, dirname, extname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
export const MAX_ASSET_BYTES = 32 * 1024 * 1024

export interface GeneratedFile {
  data: Buffer
  filename: string
  contentType: string
}

/** Read a generated file and verify its bytes match the claimed type. */
export function readGeneratedFile(filePath: string): GeneratedFile {
  if (!isAbsolute(filePath)) {
    throw new Error(`文件路径必须是绝对路径（收到「${filePath}」）。请原样使用生成工具返回的 savedTo 或文件路径。`)
  }
  let stat
  try { stat = statSync(filePath) } catch { throw new Error(`找不到这个文件：${filePath}。请确认它来自本次会话的生成结果。`) }
  if (!stat.isFile()) throw new Error(`这不是一个文件：${filePath}`)
  if (stat.size > MAX_ASSET_BYTES) throw new Error('文件超过 32MB，素材中心暂不接收。')
  const data = readFileSync(filePath)
  const ext = extname(filePath).toLowerCase()
  const contentType =
    ext === '.png' ? 'image/png'
      : ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg'
        : ext === '.pdf' ? 'application/pdf'
          : ext === '.docx' ? DOCX_MIME
            : ''
  if (!contentType) throw new Error('素材中心只接收 PNG / JPEG 图片和 PDF / DOCX 文档；请传入这几类生成物。')
  const ok =
    contentType === 'image/png' ? data.length >= 8 && data.subarray(1, 4).toString('latin1') === 'PNG'
      : contentType === 'image/jpeg' ? data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff
        : contentType === 'application/pdf' ? data.toString('latin1', 0, 5) === '%PDF-'
          : data.length >= 2 && data.toString('latin1', 0, 2) === 'PK'
  if (!ok) throw new Error('文件内容与扩展名不一致，无法登记。请确认生成结果没有被截断或改名。')
  return { data, filename: basename(filePath), contentType }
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
