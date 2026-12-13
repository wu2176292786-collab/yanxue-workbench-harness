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

