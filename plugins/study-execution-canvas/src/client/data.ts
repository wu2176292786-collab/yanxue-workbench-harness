/** Business data the canvas reads from the study Host routes. */
import { useEffect, useRef, useState } from 'react'
import { fileUrl, promptExpectsCrop, promptRatios, TERMINAL, taskDetailOf, type Artifact, type QualityResult, type TaskDetail } from './model.ts'
import type { ArtifactRecord } from '../shared/types.ts'
import type { MaterialInfo } from '../shared/catalog.ts'

async function getJson<T>(url: string): Promise<T> {
  const response = await fetch(url, { credentials: 'same-origin' })
  const body = await response.json().catch(() => ({})) as Record<string, any>
  if (!response.ok) throw new Error(String(body.message ?? `请求失败（${response.status}）`))
  return body as T
}

export async function postJson<T>(url: string, body: unknown): Promise<T> {
  const response = await fetch(url, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const json = await response.json().catch(() => ({})) as Record<string, any>
  if (!response.ok) throw new Error(String(json.message ?? `请求失败（${response.status}）`))
  return json as T
}

/**
 * Task records for the given ids. Finished tasks are read once; unfinished ones are re-read
 * from the study backend every 2 s until they reach a terminal state.
 */
export function useTasks(taskIds: readonly string[]): { tasks: Record<string, TaskDetail>; error: string } {
  const [tasks, setTasks] = useState<Record<string, TaskDetail>>({})
  const [error, setError] = useState('')
  const known = useRef(tasks)
  known.current = tasks
  const key = taskIds.join(',')
  useEffect(() => {
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let failures = 0
    const load = async () => {
      const todo = key ? key.split(',').filter(id => !known.current[id] || !TERMINAL.has(known.current[id]!.state)) : []
      if (todo.length) {
        try {
          const rows = await Promise.all(todo.map(id => fetch(`/study/api/tasks/${encodeURIComponent(id)}`, { credentials: 'same-origin' }).then(async r => {
            if (r.status === 404) return { ...taskDetailOf({ taskId: id }), taskId: id, state: 'unavailable' }
            if (!r.ok) throw new Error(`研学后端返回 ${r.status}`)
            return taskDetailOf(await r.json())
          })))
          if (stopped) return
          setTasks(prev => ({ ...prev, ...Object.fromEntries(rows.map(r => [r.taskId, r])) }))
          setError(''); failures = 0
        } catch (e) {
          if (stopped) return
          setError((e as Error).message); failures++
        }
      }
      const pending = key ? key.split(',').some(id => !known.current[id] || !TERMINAL.has(known.current[id]!.state)) : false
      if (!stopped && pending) timer = setTimeout(load, failures > 0 ? Math.min(30000, 2000 * 2 ** failures) : 2000)
    }
    void load()
    return () => { stopped = true; if (timer) clearTimeout(timer) }
  }, [key])
  return { tasks, error }
}

export function useMaterialCatalog(): Record<string, MaterialInfo> {
  const [catalog, setCatalog] = useState<Record<string, MaterialInfo>>({})
  useEffect(() => {
    getJson<{ materials: { id: string; name: string; aspectLabel?: string; physicalMm?: { width: number; height: number } }[] }>('/study/api/materials')
      .then(r => setCatalog(Object.fromEntries((r.materials ?? []).map(m => [m.id, {
        id: m.id, name: m.name, aspectLabel: m.aspectLabel ?? null, widthMm: m.physicalMm?.width ?? null, heightMm: m.physicalMm?.height ?? null,
      }]))), () => {}) // Without the catalog, materials show their ids.
  }, [])
  return catalog
}

export interface ProjectMaterialStatus { materialId: string; quantity: number; status?: string; assetId?: string | null }
export interface ProjectAsset { id: string; contentType: string; url: string; filename: string }
export interface ProjectInfo { facts: Record<string, unknown>; materials: ProjectMaterialStatus[]; assets: ProjectAsset[] }

export function useProject(projectId: string | null, refreshKey: unknown): ProjectInfo | null {
  const [project, setProject] = useState<ProjectInfo | null>(null)
  useEffect(() => {
    if (!projectId) { setProject(null); return }
    let stopped = false
    Promise.all([
      getJson<{ project?: Record<string, unknown>; materials?: ProjectInfo['materials'] }>(`/study/api/projects/${encodeURIComponent(projectId)}`),
      getJson<{ assets?: ProjectAsset[] }>('/study/api/assets?limit=200'),
    ]).then(([r, assets]) => { if (!stopped) setProject({ facts: r.project ?? {}, materials: r.materials ?? [], assets: (assets.assets ?? []).filter(a => (a as any).projectId === projectId) }) }, () => { if (!stopped) setProject(null) })
    return () => { stopped = true }
  }, [projectId, refreshKey])
  return project
}

export function useRegisteredTools(sessionId: string | undefined): { names: string[] | null; descriptions: Record<string, string> } {
  const [state, setState] = useState<{ names: string[] | null; descriptions: Record<string, string> }>({ names: null, descriptions: {} })
  useEffect(() => {
    if (!sessionId) return
    getJson<{ tools: { name: string; description: string }[] }>(`/study-canvas/tools?sessionId=${encodeURIComponent(sessionId)}`)
      .then(r => setState({ names: r.tools.map(t => t.name), descriptions: Object.fromEntries(r.tools.map(t => [t.name, t.description])) }),
        () => setState({ names: null, descriptions: {} })) // An inactive Session lists only the tools its log recorded.
  }, [sessionId])
  return state
}

function probeImage(url: string): Promise<{ width: number; height: number } | null> {
  return new Promise(resolve => {
    const img = new Image()
    img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight })
    img.onerror = () => resolve(null)
    img.src = url
  })
}

async function probeFile(url: string): Promise<boolean> {
  try {
    const r = await fetch(url, { method: 'GET', credentials: 'same-origin', headers: { range: 'bytes=0-1023' } })
    return r.ok
  } catch { return false } // A network failure counts as an unreadable file.
}

/** Template id → material id, from the study template center. */
export function useTemplateMaterials(): Record<string, string> {
  const [map, setMap] = useState<Record<string, string>>({})
  useEffect(() => {
    getJson<{ templates?: { id: string; materialId: string }[] }>('/study/api/templates?limit=200')
      .then(r => setMap(Object.fromEntries((r.templates ?? []).map(t => [t.id, t.materialId]))), () => {}) // Without templates, attached images stay unclassified.
  }, [])
  return map
}

export type ReadAttachment = (sessionId: string, ref: ArtifactRecord) => Promise<string>

/**
 * Displayable URLs for artifacts: study task previews are served by the study Host route;
 * images attached by image tools resolve through the conversation service's image loader.
 */
export function useArtifactImages(artifacts: Artifact[], sessionId: string | undefined, readAttachment: ReadAttachment): Record<string, string> {
  const [urls, setUrls] = useState<Record<string, string>>({})
  const owned = useRef(new Map<string, string>())
  const pending = useRef(new Set<string>())
  useEffect(() => {
    const next: Record<string, string> = {}
    for (const a of artifacts) if (a.task?.state === 'succeeded' && a.task.previewUrl) next[a.id] = fileUrl(a.task.previewUrl)!
    for (const [id, url] of owned.current) next[id] = url
    setUrls(prev => Object.keys(next).length === Object.keys(prev).length && Object.entries(next).every(([k, v]) => prev[k] === v) ? prev : next)
    if (!sessionId) return
    for (const a of artifacts) {
      if (!a.attachment || owned.current.has(a.id) || pending.current.has(a.id)) continue
      pending.current.add(a.id)
      const image = a.attachment.svg
        ? Promise.resolve('data:image/svg+xml;charset=utf-8,' + encodeURIComponent(a.attachment.svg))
        : readAttachment(sessionId, a.attachment)
      void image.then(url => {
        owned.current.set(a.id, url)
        setUrls(prev => ({ ...prev, [a.id]: url }))
      }, error => { pending.current.delete(a.id); console.warn('study-canvas: image read failed', a.id, error) }) // Retries on the next artifact change.
    }
  }, [artifacts, sessionId, readAttachment])
  return urls
}

/**
 * Checks the browser actually performs on each finished design: the image decodes, the
 * print PDF (study tasks) is downloadable, and the decoded ratio matches the requested one.
 */
export function useQuality(artifacts: Artifact[], urls: Record<string, string>, expectedRatio: (a: Artifact) => number | null): Record<string, QualityResult> {
  const [results, setResults] = useState<Record<string, QualityResult>>({})
  const started = useRef(new Set<string>())
  useEffect(() => {
    for (const a of artifacts) {
      const url = urls[a.id]
      if (a.state !== 'succeeded' || !url || started.current.has(a.id)) continue
      started.current.add(a.id)
      setResults(prev => ({ ...prev, [a.id]: { id: a.id, fileOk: null, pdfOk: null, width: null, height: null, ratioOk: null } }))
      void (async () => {
        const image = await probeImage(url)
        const pdfOk = a.task ? (a.task.printPdfUrl ? await probeFile(fileUrl(a.task.printPdfUrl)!) : false) : null
        setResults(prev => ({ ...prev, [a.id]: { id: a.id, fileOk: Boolean(image), pdfOk, width: image?.width ?? null, height: image?.height ?? null, ratioOk: null } }))
      })()
    }
  }, [artifacts, urls, expectedRatio])
  return Object.fromEntries(artifacts.flatMap(a => {
    const result = results[a.id]
    if (!result) return []
    const expected = expectedRatio(a)
    let ratioOk: boolean | null
    if (!result.fileOk) ratioOk = result.fileOk
    else if (!result.width || !result.height) ratioOk = null
    else if (promptExpectsCrop(a.prompt)) {
      // 提示词本身要求「生成后按物料比例裁切/重排」：位图不是成品比例，
      // 比例检查不适用，不视为缺陷（feature-test 问题 7：批量生图误报）。
      ratioOk = null
    } else {
      const actual = result.width / result.height
      const mentioned = promptRatios(a.prompt)
      if (mentioned.length && mentioned.some(r => Math.abs(actual - r) / r < 0.03)) {
        // 批量生图共用一组 refs：提示词为这张图明确写了别的比例且成品命中，
        // 就不能拿批级 refs 判它「与要求不符」。
        ratioOk = true
      } else {
        ratioOk = expected ? Math.abs(actual - expected) / expected < 0.03 : null
      }
    }
    return [[a.id, { ...result, ratioOk }]]
  }))
}
