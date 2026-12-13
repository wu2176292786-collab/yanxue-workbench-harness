import test from 'node:test'
import assert from 'node:assert/strict'
import { canExportRaster, rasterPlacement } from '../src/client/studio/raster-export.ts'

test('主视觉 1536×864 可按比例导出 1920×1080，无裁剪或变形', () => {
  const p = rasterPlacement({ width: 1536, height: 864 }, { width: 1920, height: 1080 })
  assert.deepEqual(p, { x: 0, y: 0, width: 1920, height: 1080 })
})

test('超宽印刷规格、错误方向、非法尺寸不能冒充精确导出', () => {
  assert.equal(canExportRaster({ width: 1536, height: 512 }, { width: 5000, height: 700 }), false)
  assert.equal(canExportRaster({ width: 1536, height: 864 }, { width: 1080, height: 1920 }), false)
  assert.equal(canExportRaster({ width: 0, height: 0 }, { width: 1024, height: 1024 }), false)
  assert.equal(canExportRaster({ width: 1024, height: 1024 }, { width: 8192, height: 8192 }), false)
})

test('相符比例的竖版可按目标像素导出', () => {
  assert.deepEqual(rasterPlacement({ width: 864, height: 1152 }, { width: 1080, height: 1440 }), { x: 0, y: 0, width: 1080, height: 1440 })
})


// Exercise the browser API boundary without network, model calls, or hidden canvas state.
test('导出用确切目标画布，并在成功与尺寸不符时释放解码图', async () => {
  const { exactPng } = await import('../src/client/studio/raster-export.ts')
  let closed = 0
  const draw: number[][] = []
  const mockCanvas = {
    width: 0, height: 0,
    getContext: () => ({ drawImage: (_image: unknown, ...numbers: number[]) => draw.push(numbers) }),
    toBlob: (cb: (b: Blob) => void, mime: string) => cb(new Blob(['png-stub'], { type: mime })),
  }
  const oldDocument = Object.getOwnPropertyDescriptor(globalThis, 'document')
  const oldDecode = Object.getOwnPropertyDescriptor(globalThis, 'createImageBitmap')
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: () => mockCanvas } })
  Object.defineProperty(globalThis, 'createImageBitmap', { configurable: true, value: async () => ({ width: 1536, height: 864, close: () => { closed++ } }) })
  try {
    const input = new Blob(['source-stub'], { type: 'image/png' })
    const outcome = await exactPng(input, { width: 1920, height: 1080 })
    assert.equal(outcome.type, 'image/png')
    assert.deepEqual([mockCanvas.width, mockCanvas.height], [1920, 1080])
    assert.deepEqual(draw, [[0, 0, 1920, 1080]])
    await assert.rejects(exactPng(input, { width: 1080, height: 1920 }), /比例不符/)
    assert.equal(closed, 2)
  } finally {
    if (oldDocument) Object.defineProperty(globalThis, 'document', oldDocument)
    else Reflect.deleteProperty(globalThis, 'document')
    if (oldDecode) Object.defineProperty(globalThis, 'createImageBitmap', oldDecode)
    else Reflect.deleteProperty(globalThis, 'createImageBitmap')
  }
})

