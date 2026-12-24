/**
 * 「超分印刷 PDF」一键链的纯逻辑（无 React）：入单（如需）→ 表单写回 → 读画布 →
 * 裁切超分预览 → 排队制版。抽出来是为了 node 测试可达；PrintQuick.tsx 只做状态呈现。
 */
import { canPrint, previewPrint, queuePress } from './print-api.ts'
import { patchSheetItem, sheetPatchFromForm, type Fetch, type SheetForm, type SheetItem } from './sheet-api.ts'

/** 画布的图可能是任意编码：印刷链只认 PNG/JPEG，其余如实转一道 PNG。 */
export async function asPrintInput(blob: Blob): Promise<Blob> {
  if (blob.type === 'image/png' || blob.type === 'image/jpeg') return blob
  const bitmap = await createImageBitmap(blob)
  try {
    const canvas = document.createElement('canvas')
    canvas.width = bitmap.width
    canvas.height = bitmap.height
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('canvas')
    ctx.drawImage(bitmap, 0, 0)
    const png = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'))
    if (!png) throw new Error('encode')
    return png
  } finally {
    bitmap.close()
  }
}

/** 行在结构上可印（尺寸/物料/画稿开关）；内容缺失不由这里挡——写回后服务端权威校验。 */
export function printableShape(row: SheetItem): boolean {
  return !!row.size && !!row.confirmed && canPrint(row, row.size.unit) && row.revision !== undefined
}

export interface PrintQuickResult {
  row: SheetItem
  queued: { state: string }
  /** 本次点击顺手把内容加进了清单：反馈里要如实说。 */
  joined: boolean
}

export async function runPrintQuick({
  projectId,
  row,
  ensureRow,
  form,
  readCanvas,
  openedRevision,
  signal,
  f,
}: {
  projectId: string
  /** 当前打开着的清单行；内容还没入清单时为 null——点击即自动入单。 */
  row: SheetItem | null
  ensureRow: (() => Promise<SheetItem | null>) | undefined
  form: () => SheetForm
  readCanvas: () => Promise<Blob | null>
  openedRevision: number | null
  signal: AbortSignal
  f?: Fetch
}): Promise<PrintQuickResult> {
  let useRow = row
  let joined = false
  if (!useRow) {
    if (!ensureRow) throw new Error('这份内容还不在物料清单里，请先加入清单')
    useRow = await ensureRow()
    if (!useRow) throw new Error('没有加入清单，请重试')
    joined = true
  } else if (useRow.revision !== openedRevision) {
    throw new Error('这行物料已经更新，请重新打开清单行核对后再制版。')
  }
  if (signal.aborted) throw new DOMException('aborted', 'AbortError')
  // 表单内容先写回这一行：印出去的文字和用户在表单里看到的是同一份。
  const patched = await patchSheetItem(projectId, useRow.rowId, sheetPatchFromForm(useRow, form()), signal, f)
  const revision = patched.item.revision ?? useRow.revision!
  if (signal.aborted) throw new DOMException('aborted', 'AbortError')
  const raw = await readCanvas()
  if (!raw) throw new Error('画布上的图读取失败，请重新选中这张图')
  const input = await asPrintInput(raw)
  if (signal.aborted) throw new DOMException('aborted', 'AbortError')
  const proof = await previewPrint({ projectId, rowId: useRow.rowId, revision }, input, 'standard', signal, f)
  const queued = await queuePress(proof, 3, signal, f)
  return { row: useRow, queued, joined }
}
