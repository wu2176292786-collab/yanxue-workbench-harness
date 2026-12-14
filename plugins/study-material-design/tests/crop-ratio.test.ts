import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cropToRatio } from '../src/crop-ratio.ts'

// 生成一张测试图：中央横带有内容，上下是净底（模拟条幅底图）。
function makeBanner(path: string, w = 2118, h = 742) {
  const py = `
from PIL import Image, ImageDraw
im = Image.new('RGB', (${w}, ${h}), (30, 60, 120))
d = ImageDraw.Draw(im)
d.rectangle([0, ${Math.floor(h/2) - 90}, ${w}, ${Math.floor(h/2) + 90}], fill=(200, 220, 255))
im.save(${JSON.stringify(path)})
`
  execFileSync('python3', ['-c', py])
}

test('cropToRatio: 条幅底图裁到 50:7，成品比例精确且内容带保留（问题 1 产品方案）', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'yx-crop-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const src = join(dir, 'banner.png')
  const dst = join(dir, 'banner-cropped.png')
  makeBanner(src)
  const result = await cropToRatio(src, dst, 50 / 7)
  assert.equal(result.width, 2118)
  const ratio = result.width / result.height
  assert.ok(Math.abs(ratio - 50 / 7) / (50 / 7) < 0.01, `ratio ${ratio}`)
  // 内容带中心 0.5，窗口应居中：top + crop_h/2 ≈ h/2。
  assert.ok(Math.abs(result.top + result.height / 2 - 742 / 2) < 20, `top ${result.top} h ${result.height}`)
})

test('cropToRatio: 已达目标比例拒绝裁切；非法比例与缺文件报错', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'yx-crop-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const wide = join(dir, 'wide.png')
  makeBanner(wide, 3584, 512) // 7:1
  await assert.rejects(cropToRatio(wide, join(dir, 'x.png'), 7), { code: 'already_wide' })
  await assert.rejects(cropToRatio(wide, join(dir, 'x.png'), 0.5), /大于 1/)
  await assert.rejects(cropToRatio(join(dir, 'missing.png'), join(dir, 'x.png'), 7), /找不到/)
})

test('cropToRatio: 内容偏上时裁切窗口跟着内容走，不按几何中心', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'yx-crop-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const src = join(dir, 'offcenter.png')
  const py = `
from PIL import Image, ImageDraw
im = Image.new('RGB', (2118, 742), (30, 60, 120))
d = ImageDraw.Draw(im)
d.rectangle([0, 60, 2118, 200], fill=(230, 230, 250))  # 内容带在上方
im.save(${JSON.stringify(src)})
`
  execFileSync('python3', ['-c', py])
  const dst = join(dir, 'out.png')
  const result = await cropToRatio(src, dst, 50 / 7)
  // 窗口中心应明显偏向内容带（≈130）而不是几何中心 371。
  const windowCenter = result.top + result.height / 2
  assert.ok(windowCenter < 300, `window center ${windowCenter}`)
})
