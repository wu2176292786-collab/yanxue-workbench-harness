import type { SheetItem, Fetch } from './sheet-api.ts'

export type PrintMode = 'standard' | 'upscale' | 'ink' | 'physical'
export type PrintTarget = { projectId: string; rowId: string; revision: number }
export type PrintProof = PrintTarget & {
  mode: PrintMode
  pressAvailable?: boolean
  label: string
  title: string
  proofId: string
  width: number
  height: number
  print: { effective: number; minimum: number; pass: boolean }
  baseScan: 'skipped' | 'residue' | 'unavailable' | 'clean'
  physical: { width: number; height: number; dpi: number } | null
  cropped: boolean
  offRatio: boolean
  visualRevision: number | null
  input: Blob
  png: Blob
  vector: Blob | null
}
export function canPrint(row: SheetItem | undefined, unit: string) {
  return (
    !!row?.artworkEnabled &&
    row.supported &&
    !row.assetId &&
    unit !== 'px' &&
    row.materialId !== 'keyvisual' &&
    row.materialId !== 'social'
  )
}
async function send(
  target: PrintTarget,
  input: Blob,
  mode: PrintMode,
  signal: AbortSignal,
  proofId?: string,
  f: Fetch = fetch,
  bleed?: number
) {
  signal.throwIfAborted()
  if (!Number.isInteger(target.revision)) throw Error('清单版本缺失，请重新打开物料')
  if (!input.size || input.size > 11 * 1024 * 1024 || !['image/png', 'image/jpeg'].includes(input.type))
    throw Error('请使用 11 MiB 以内的 PNG 或 JPEG 素材')
  const form = new FormData()
  form.set('file', input, 'source')
  form.set('mode', mode)
  form.set('expectedRevision', String(target.revision))
  form.set('printAction', bleed !== undefined ? 'press' : proofId ? 'save' : 'preview')
  if (bleed !== undefined) form.set('bleed', String(bleed))
  if (proofId) {
    form.set('proofId', proofId)
    if (bleed === undefined) form.set('checked', 'yes')
  }
  const response = await f(
    '/study/api/projects/' +
      encodeURIComponent(target.projectId) +
      '/studio/sheet/items/' +
      encodeURIComponent(target.rowId) +
      '/artwork',
    {
      method: 'POST',
      credentials: 'same-origin',
      body: form,
      signal: AbortSignal.any([signal, AbortSignal.timeout(mode === 'physical' ? 210000 : 90000)]),
    }
  )
  const body = await response.json().catch(() => null)
  signal.throwIfAborted()
  if (!response.ok) throw Error(body?.message || '成稿处理失败，请保留原图')
  if (
    !body ||
    body.rowId !== target.rowId ||
    body.projectId !== target.projectId ||
    body.revision !== target.revision ||
    body.mode !== mode ||
    !/^[a-f0-9]{64}$/.test(body.proofId) ||
    (proofId && body.proofId !== proofId)
  )
    throw Error('成稿与这行清单不符，请刷新后重试')
  return body
}
export async function previewPrint(
  target: PrintTarget,
  input: Blob,
  mode: PrintMode,
  signal: AbortSignal,
  f?: Fetch
): Promise<PrintProof> {
  const { data, vector, ...meta } = await send(target, input, mode, signal, undefined, f)
  if (typeof data !== 'string' || !data.startsWith('iVBORw0KGgo') || !meta.print || (mode === 'ink' && !vector))
    throw Error('无法读取成稿，请保留原图')
  const bytes = atob(data)
  const pixels = new Uint8Array(bytes.length)
  for (let i = 0; i < bytes.length; i++) pixels[i] = bytes.charCodeAt(i)
  return {
    ...meta,
    input,
    png: new Blob([pixels], { type: 'image/png' }),
    vector: vector ? new Blob([vector], { type: 'image/svg+xml' }) : null,
  }
}
export async function savePrint(proof: PrintProof, signal: AbortSignal, f?: Fetch): Promise<string> {
  if (!proof.proofId) throw Error('请先核对预览')
  const result = await send(proof, proof.input, proof.mode, signal, proof.proofId, f)
  if (typeof result.asset?.id !== 'string' || !result.asset.id.startsWith('a_'))
    throw Error('无法确认保存结果，请先查看素材中心')
  return result.asset.id
}

export async function queuePress(
  proof: PrintProof,
  bleed: number,
  signal: AbortSignal,
  f?: Fetch
): Promise<NonNullable<SheetItem['press']>> {
  if (proof.mode !== 'standard' || !proof.proofId) throw Error('请先核对原尺寸版')
  const result = await send(proof, proof.input, 'standard', signal, proof.proofId, f, bleed)
  if (!result.job?.id) throw Error('无法确认印刷任务')
  return result.job
}
