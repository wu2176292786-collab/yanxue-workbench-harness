import { hash } from 'node:crypto'
import { constants, promises as fs } from 'node:fs'
import { join, resolve } from 'node:path'
import { createRenderer, LIMIT } from './showcase-office.ts'
import { handbookPrefix } from './deck-generate.ts'
import { DeckFileError } from './deck-file.ts'
import { fetchPlanningSnapshot, type PlanningClientConfig } from './planning-client.ts'

export const ARTIFACT_FILE_PREFIX = '/study-deck/files/'

export function artifactDeckPath(url: unknown): string | null {
  if (typeof url !== 'string' || !url.startsWith(ARTIFACT_FILE_PREFIX)) return null
  try {
    const file = decodeURIComponent(url.slice(ARTIFACT_FILE_PREFIX.length))
    return /^[^./\\?#\x00-\x1f][^/\\?#\x00-\x1f]*\.pptx$/i.test(file) ? file : null
  } catch { return null }
}

export async function getStageArtifact(projectId: string, artifactId: string, client: PlanningClientConfig) {
  if (!/^[\w-]{1,100}$/.test(artifactId)) throw new DeckFileError('preview_not_found', '没有找到这份项目文稿。')
  const planning = await fetchPlanningSnapshot(projectId, client) as { projectId?: string; revision?: number; artifacts?: { artifactId: string; url?: string; title: string; type?: string; inputRevision?: number; reviewStatus?: string; stale?: boolean }[] }
  const entry = planning.projectId === projectId && Array.isArray(planning.artifacts) ? planning.artifacts.find(a => a.artifactId === artifactId) : null
  const deckPath = artifactDeckPath(entry?.url)
  if (!entry || !deckPath) throw new DeckFileError('preview_not_found', '没有找到这份项目文稿。')
  return { entry, deckPath, revision: planning.revision }
}

export function createStagePreview(deckRoot: string, client: PlanningClientConfig) {
  const renderer = process.env.YX_PPT_SOFFICE?.trim()
  const load = createRenderer(process.env.YX_PPT_HOST_RUNTIME?.trim() || resolve(import.meta.dirname, '../../../runtime'), renderer)
  return async (project: string, artifact: string, page?: number, expected?: string) => {
    if (!renderer) throw new DeckFileError('preview_unavailable', '当前工作台还没启用展播排版，仍可下载 PPTX。')
    const { entry, deckPath } = await getStageArtifact(project, artifact, client)
    await using file = await fs.open(join(deckRoot, deckPath), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
      .catch(() => { throw new DeckFileError('preview_not_found', '文稿文件已不存在。') })
    const stat = await file.stat()
    if (!stat.isFile() || stat.size > LIMIT) throw new DeckFileError('preview_size', '这份文稿超过预览大小限制。')
    const bytes = await file.readFile(), version = hash('sha256', bytes)
    if ((page !== undefined || expected !== undefined) && version !== expected) throw new DeckFileError('preview_changed', '文稿已更新，请刷新展播。')
    const deck = await load(bytes, version)
    if (page !== undefined) return { image: await deck.image(page) }
    const editable = entry.type === 'proposal' && !entry.stale && entry.reviewStatus !== 'approved' && !handbookPrefix.test(deckPath)
    return { version, deckPath, pages: deck.pages, title: entry.title, editable }
  }
}
