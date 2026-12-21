import { MATERIAL_BY_ID, defaultSizeIndex, type MaterialSpec } from './materials.ts'
import { MATERIAL_PROMPTS, type FieldSpec } from './prompts.ts'
import { formOf, rememberGeneration, type StudioState } from './store.ts'
import { composeMaterialImage, confirmSheetItem, getSheet, patchSheetItem, sheetItemPrompt, sheetPatchFromForm, type SheetItem, type SheetForm } from './sheet-api.ts'
import { requestStudioPrompt, studioPromptBody } from './core-api.ts'
import { getVisual, uploadImage, type VisualDoc } from './visual.ts'
import { fetchCreditPricing } from '../credits/api.ts'
import type { ProjectScope } from './workspace.ts'

export type BatchEntry = SheetForm & {
  key: string
  material: MaterialSpec
  row?: SheetItem
  format: 'PNG' | 'JPG'
}

export const FACT_KEY: Record<NonNullable<FieldSpec['from']>, string> = {
  theme: 'theme', school: 'school', date: 'activityDate', location: 'location', audience: 'audience', projectName: 'name',
}

export function eligible(row: SheetItem) {
  return !['queued','running'].includes(row.run?.background?.state??'') && row.supported && row.materialId && row.materialId !== 'keyvisual' && MATERIAL_BY_ID.has(row.materialId)
    && !!row.size && !row.assetId && row.state !== 'done' && typeof row.revision === 'number'
}

/**
 * @param opened 这一行正开在右边的表单里：用户刚在表单里填的内容还没存回清单，勾选时以表单为准，
 *   不然批量窗口会说「请填写队名」，而用户明明刚填过。
 */
export function entryFor(material: MaterialSpec, state: StudioState, facts: ProjectScope['facts'], row?: SheetItem, opened = false): BatchEntry {
  const id = material.id
  const picked = row ? (row.size?.custom ? 'custom' : row.size?.index ?? 0) : state.sizeIndex[id] ?? defaultSizeIndex(material)
  const custom = state.custom[id]
  const size = row?.size ?? (picked === 'custom'
    ? { w: Number(custom?.w || 0), h: Number(custom?.h || 0), unit: custom?.unit ?? material.sizes[0]!.unit }
    : material.sizes[picked] ?? material.sizes[0]!)
  const values = { ...(row ? row.values : state.values[id]) }
  if (row && opened) {
    for (const field of MATERIAL_PROMPTS[id]!.fields) {
      const typed = state.values[id]?.[field.key]
      if (typed === undefined) continue
      if (typed.trim()) values[field.key] = typed; else delete values[field.key]
    }
  }
  if (!row && facts) {
    for (const field of MATERIAL_PROMPTS[id]!.fields) {
      if (!field.from || Object.hasOwn(values, field.key)) continue
      const v = facts[FACT_KEY[field.from]] ?? (field.from === 'theme' ? facts.name : undefined)
      if (typeof v === 'string' && v.trim() && [...v.trim()].length <= (field.max ?? 200)) values[field.key] = v.trim()
    }
  }
  return {
    key: row ? 'row:' + row.rowId : 'new:' + id, row, material, materialId: id,
    picked, size, values, style: row && !opened ? row.style ?? '' : state.style,
    extra: row && !opened ? row.extra ?? '' : state.extras[id] ?? '', format: 'PNG',
  }
}

export function problems(entry: BatchEntry): string[] {
  const { w, h, unit } = entry.size
  const errors = []
  if (![w, h].every(n => n > 0 && n <= 20000)) errors.push('宽高须在 0 到 20000 之间')
  if (unit === 'px' && (![w, h].every(Number.isInteger) || w > 8192 || h > 8192 || w * h > 16000000)) errors.push('像素须为整数，单边最多 8192，总计最多 1600 万像素')
  for (const field of MATERIAL_PROMPTS[entry.materialId]!.fields) {
    const v = entry.values[field.key]?.trim() ?? ''
    if (field.required && !v) errors.push('请填写' + field.label)
    if (v && field.max && [...v].length > field.max) errors.push(field.label + '超长')
  }
  return errors
}

export async function unitPrice(model: string, signal: AbortSignal) {
  const prices = await fetchCreditPricing(signal)
  const cost = prices.imageModels.find(m => m.model === model)?.creditsPerImage
  if (typeof cost !== 'number' || !Number.isFinite(cost) || cost < 0) throw Error('未找到当前模型的积分单价')
  return cost
}

// The host publishes the new selection separately from the busy flag. Never start the
// next paid job on a timer or on a busy -> idle transition without the matching result.
export interface BatchHost {
  referenceModel?: string
  quality: string
  generating: boolean
  configured: boolean
  canReference?: boolean
  error: string | null
  selected: { id: string; prompt: string; projectId?: string | null; historyFailed?: boolean } | null
  selectedBlob?(): Promise<Blob | null>
  generate(prompt: string, ratio: string, options: { reference: File; count: 1; projectId: string }): void
}

export function waitForImage(host: () => BatchHost, previousId: string | undefined, projectId: string, prompt: string, signal: AbortSignal) {
  return new Promise<BatchHost>((resolve, reject) => {
    const started = Date.now()
    let idleSince = 0
    let busySeen = false
    const stop = () => { clearInterval(timer); signal.removeEventListener('abort', cancel) }
    const cancel = () => { stop(); reject(new Error('已停止后续任务')) }
    const timer = setInterval(() => {
      const now = host()
      if (now.generating) busySeen = true
      if (!now.generating && now.selected && now.selected.id !== previousId &&
          now.selected.projectId === projectId && now.selected.prompt.trim() === prompt.trim()) {
        stop()
        resolve(now)
        return
      }
      if (busySeen && !now.generating && !idleSince) idleSince = Date.now()
      if ((!now.generating && now.error) || (idleSince && Date.now() - idleSince > 8000) ||
          Date.now() - started > (busySeen ? 900000 : 30000)) {
        stop()
        reject(Error(now.error || '未收到对应的出图结果，请先查看历史，避免重复扣费'))
      }
    }, 150)
    signal.addEventListener('abort', cancel, { once: true })
    if (signal.aborted) cancel()
  })
}

export interface BatchRun {
  entries: BatchEntry[]
  scope: ProjectScope
  state: StudioState
  visual: VisualDoc
  reference: File
  price: number
  ratios: string[]
  host(): BatchHost
  signal: AbortSignal
  progress(key: string, status: string, blob?: Blob, revision?: number): void
}

/** 用户点「保存并验收」时先入素材中心。取消验收、手动复核或重试都复用这份素材。 */
export async function saveBatchDraft(projectId: string, entry: BatchEntry, image: Blob, signal?: AbortSignal, upload = uploadImage, compose = composeMaterialImage, expectedRevision?:number) {
  if (!entry.row) throw Error('这一项不在物料清单里，没有可归档的行')
  // 素材中心按文件内容校验类型，只收 PNG / JPEG；别的格式如实说明，不悄悄转码。
  if (!/^image\/(png|jpeg)$/.test(image.type)) throw Error(`这张图是 ${image.type || '未知格式'}，素材中心只收 PNG / JPEG，请下载后另行处理`)
  // 文字层倒置：生图模型只画无字底图，标题、校名、日期等精确文字由后端按这一行的内容矢量合成。
  // 合成失败如实抛出——把无字底图归档成成品，比失败更糟糕。返回 null = 这行没有可叠的文字，用原图。
  const composited = await compose(projectId, entry.row.rowId, image, signal, fetch, expectedRevision)
  if (composited) image = composited
  const name = `${entry.material.name}${entry.values.title ? '-' + entry.values.title : ''}`.replaceAll('/', '-').slice(0, 60) + (image.type === 'image/png' ? '.png' : '.jpg')
  return upload(image, name, projectId, signal, [entry.material.name], {
    materialId: entry.row.projectMaterialId, materialRowId: entry.row.rowId,
  })
}

export async function runBatch(opts: BatchRun) {
  const { entries, scope, state, visual, reference, price, ratios, host, signal, progress } = opts
  const projectId = scope.projectId
  if (!projectId || !visual.hero || !reference.size || !entries.length || !ratios.length) throw Error('请选择项目主视觉和物料')
  if (new Set(entries.map(e => e.key)).size !== entries.length) throw Error('本批包含重复物料')
  const { referenceModel: model, quality } = host()
  if (!model) throw Error('请升级图像工作台后再批量生成')
  const guard = () => {
    signal.throwIfAborted()
    scope.signal.throwIfAborted()
    const h = host()
    if (!h.configured || !h.canReference || h.generating || h.referenceModel !== model || h.quality !== quality)
      throw Error('出图通道或模型已变化，请重新核对')
  }
  guard()
  const sheet = entries.some(e => e.row) ? await getSheet(projectId, signal) : null
  if (sheet && sheet.projectId !== projectId) throw Error('项目已变化，请重新选择物料')
  const prepared = []
  // Preflight every item through the read-only prompt endpoint before touching any row.
  for (const e of entries) {
    guard()
    const row = e.row
    if (e.materialId === 'keyvisual' || problems(e).length) throw Error('请补齐物料内容')
    if (row) {
      const latest = sheet?.items.find(i => i.rowId === row.rowId)
      if (!latest || !eligible(latest) || latest.revision !== row.revision || latest.materialId !== e.materialId)
        throw Error(e.material.name + '已变化，请返回清单重新选择')
    }
    const built = await requestStudioPrompt(studioPromptBody({ ...e, projectId, model, ratios, scenePlan: null }), signal)
    if (!ratios.includes(built.aspectRatio)) throw Error(e.material.name + '的画幅不受当前模型支持')
    prepared.push({ e, built })
  }
  guard()
  for (const { e, built } of prepared) {
    guard()
    progress(e.key, '正在核对')
    const [current, cost] = await Promise.all([getVisual(projectId, signal), unitPrice(model, signal)])
    if (cost !== price || current.hero?.assetId !== visual.hero.assetId || current.hero?.setAt !== visual.hero.setAt ||
        (current.spec?.revision ?? null) !== built.visualSpecRevision || current.spec?.revision !== visual.spec?.revision) {
      throw Error('积分单价或主视觉已变化，请重新核对')
    }
    guard()
    let revision: number | undefined
    if (e.row) {
      const rowId = e.row.rowId
      let { item } = await patchSheetItem(projectId, rowId, sheetPatchFromForm(e.row, e), signal)
      if (!item.confirmed) item = (await confirmSheetItem(projectId, rowId, signal, fetch, item.revision)).item
      const actual = await sheetItemPrompt(projectId, rowId, { model, ratios, expectedRevision: item.revision }, signal)
      revision = actual.item.revision
      if (actual.prompt !== built.prompt || actual.aspectRatio !== built.aspectRatio || actual.visualSpecRevision !== built.visualSpecRevision)
        throw Error('清单内容与预览不符，已停止提交')
    }
    guard()
    const active = host()
    const previous = active.selected?.id
    progress(e.key, '生成中')
    active.generate(built.prompt, built.aspectRatio, { count: 1, projectId, reference })
    const result = await waitForImage(host, previous, projectId, built.prompt, signal)
    const id = e.materialId
    rememberGeneration(scope.storage, built.prompt, {
      ...formOf(state), materialId: id, sizeIndex: { [id]: e.picked }, values: { [id]: e.values },
      custom: e.picked === 'custom' ? { [id]: { w: String(e.size.w), h: String(e.size.h), unit: e.size.unit } } : {},
      style: e.style, extras: { [id]: e.extra },
    }, Date.now(), built.visualSpecRevision)
    const image = await result.selectedBlob?.().catch(() => null)
    if (result.selected?.historyFailed || result.error) {
      progress(e.key, '已生成，需核对', image ?? undefined, revision)
      const reason = result.selected?.historyFailed ? '历史保存失败' : result.error
      throw Error(reason + '，已停止后续任务。' + (image ? '请先下载当前图片。' : '请在画布核对当前图片。'))
    }
    progress(e.key, image ? '已生成' : '已生成，见历史', image ?? undefined, revision)
  }
}
