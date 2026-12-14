/** Export screen assets at stated pixel dimensions without claiming print resolution. */
export interface RasterSize { width: number; height: number }
const MAX_PIXELS = 16_000_000
const MAX_SOURCE_BYTES = 24 * 1024 * 1024
const valid = ({ width, height }: RasterSize): boolean =>
  Number.isSafeInteger(width) && Number.isSafeInteger(height) && width > 0 && height > 0 &&
  width <= 8192 && height <= 8192 && width * height <= MAX_PIXELS

/** Only a proportionally matching image can become an exact-size material export. */
export function canExportRaster(source: RasterSize, target: RasterSize): boolean {
  return valid(source) && valid(target) && Math.abs((source.width / source.height) / (target.width / target.height) - 1) <= 0.001
}

export function rasterPlacement(source: RasterSize, target: RasterSize): { x: number; y: number; width: number; height: number } {
  if (!canExportRaster(source, target)) throw new Error('原图比例不符，不能导出为目标尺寸')
  const scale = Math.min(target.width / source.width, target.height / source.height)
  const width = source.width * scale
  const height = source.height * scale
  return { x: (target.width - width) / 2, y: (target.height - height) / 2, width, height }
}

export function validRasterBlob(source: Blob): boolean {
  return source.size > 0 && source.size <= MAX_SOURCE_BYTES && /^image\/(png|jpeg|webp)$/.test(source.type)
}

export async function exactPng(source: Blob, target: RasterSize): Promise<Blob> {
  if (!valid(target) || !validRasterBlob(source)) {
    throw new Error('当前图片不能转换为目标像素稿')
  }
  const decoded = await createImageBitmap(source)
  try {
    const p = rasterPlacement(decoded, target)
    const canvas = document.createElement('canvas')
    canvas.width = target.width
    canvas.height = target.height
    const context = canvas.getContext('2d')
    if (!context) throw new Error('浏览器暂时不能导出图片')
    context.imageSmoothingQuality = 'high'
    context.drawImage(decoded, p.x, p.y, p.width, p.height)
    return await new Promise<Blob>((resolve, reject) => canvas.toBlob(
      blob => blob ? resolve(blob) : reject(new Error('目标像素稿生成失败')), 'image/png',
    ))
  } finally {
    decoded.close()
  }
}

export async function downloadExactPng(blob: Blob, target: RasterSize, name = '研学物料'): Promise<void> {
  const png = await exactPng(blob, target)
  const url = URL.createObjectURL(png)
  const link = document.createElement('a')
  link.href = url
  link.download = `${name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 70)}-${target.width}x${target.height}.png`
  document.body.append(link)
  try { link.click() } finally {
    link.remove()
    setTimeout(() => URL.revokeObjectURL(url), 5_000)
  }
}
