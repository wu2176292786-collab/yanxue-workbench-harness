import {
  approveSheetRun,
  addSheetItems,
  confirmSheetItem,
  getSheet,
  patchSheetItem,
  sheetAddFromForm,
  sheetPatchFromForm,
} from './sheet-api.ts'
import { eligible, problems, unitPrice, type BatchEntry } from './batch.ts'
import { getVisual, type VisualDoc } from './visual.ts'
import { requestStudioPrompt, studioPromptBody } from './core-api.ts'

export async function backgroundAvailable(model: string, hero: boolean, price: number, signal: AbortSignal) {
  const query = new URLSearchParams({ model, hero: hero ? '1' : '0' })
  const response = await fetch('/study/api/studio/background/status?' + query, { cache: 'no-store', signal })
  if (!response.ok) throw Error('无法确认后台服务或积分单价，请稍后再试')
  const result = (await response.json()) as { enabled: boolean; price?: number }
  if (result.enabled && result.price !== price) throw Error('积分单价已变化，请重新核对')
  return result.enabled
}

// All previews must succeed before the first write. Only the final signed POST authorises spending.
export async function approveBackground(
  projectId: string,
  entries: BatchEntry[],
  visual: VisualDoc,
  model: string,
  ratios: string[],
  price: number,
  signal: AbortSignal,
  guard: () => void
) {
  if (entries.length < 1 || entries.length > 20 || new Set(entries.map((e) => e.key)).size !== entries.length)
    throw Error('每批请选择 1 至 20 项不同的物料')
  const sheet = await getSheet(projectId, signal)
  if (sheet.projectId !== projectId) throw Error('项目已变化，请重新选择')
  const prepared = []
  for (const e of entries) {
    guard()
    const row = e.row
    if (e.materialId === 'keyvisual' || problems(e).length) throw Error('请补齐物料内容')
    if (row) {
      const current = sheet.items.find((i) => i.rowId === row.rowId)
      if (
        !current ||
        !eligible(current) ||
        current.revision !== row.revision ||
        current.materialId !== e.materialId
      )
        throw Error(e.material.name + '已变化，请重新选择')
    }
    const built = await requestStudioPrompt(
      studioPromptBody({ ...e, projectId, model, ratios, scenePlan: null }),
      signal
    )
    if (!ratios.includes(built.aspectRatio) || built.visualSpecRevision !== (visual.spec?.revision ?? null))
      throw Error('画幅或视觉规范变化，请重新核对')
    prepared.push({ e, built })
  }
  const [latest, cost] = await Promise.all([getVisual(projectId, signal), unitPrice(model, signal)])
  if (
    cost !== price ||
    latest.hero?.assetId !== visual.hero?.assetId ||
    latest.hero?.setAt !== visual.hero?.setAt ||
    latest.spec?.revision !== visual.spec?.revision
  )
    throw Error('积分单价或主视觉已变化，请重新核对')
  guard()
  const rows = []
  for (const { e, built } of prepared) {
    guard()
    let item = e.row
      ? (await patchSheetItem(projectId, e.row.rowId, sheetPatchFromForm(e.row, e), signal)).item
      : (await addSheetItems(projectId, [sheetAddFromForm(e)], signal)).added[0]
    if (!item) throw Error('未保存清单，请刷新后核对')
    if (!item.confirmed) item = (await confirmSheetItem(projectId, item.rowId, signal, fetch, item.revision)).item
    if (item.revision === undefined) throw Error('清单版本无效')
    rows.push({
      rowId: item.rowId,
      expectedRevision: item.revision,
      prompt: built.prompt,
      aspectRatio: built.aspectRatio,
    })
  }
  guard()
  return approveSheetRun(
    projectId,
    {
      background: true,
      unitPrice: price,
      rows,
      model,
      ratios,
      useHero: !!visual.hero,
      heroAssetId: visual.hero?.assetId ?? null,
      heroSetAt: visual.hero?.setAt,
      visualSpecRevision: visual.spec?.revision ?? null,
    },
    signal
  )
}
