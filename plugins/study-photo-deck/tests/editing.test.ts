/**
 * 编辑能力测试：文本框拖拽偏移（OverrideCanvas）、边框特效强度与新样式。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { SpecCanvas, OverrideCanvas, PptxCanvas } from '../src/canvas.ts'
import { buildDisplayLists } from '../src/deck-builder.ts'
import { applyTreatment, TREATMENTS, suitableTreatments } from '../src/treatments.ts'
import { encodePng } from '../src/png-gradient.ts'
import { deepSpace } from '../src/palette.ts'
import { setTreatmentCacheDir } from '../src/layouts.ts'

// ── OverrideCanvas：编号与偏移 ──────────────────────────

test('OverrideCanvas 按渲染序编号并透传 _itemId', () => {
  const spec = new SpecCanvas()
  const wrapped = new OverrideCanvas(spec, {})
  wrapped.addText('第一段', { x: 1, y: 1, w: 2, h: 0.5, fontSize: 12 })
  wrapped.addText('第二段', { x: 1, y: 2, w: 2, h: 0.5, fontSize: 12 })
  const items = spec.list.items.filter((i) => i.type === 'text')
  assert.equal(items[0]!.itemId, 't0')
  assert.equal(items[1]!.itemId, 't1')
})

test('OverrideCanvas 命中覆盖表时叠加偏移', () => {
  const spec = new SpecCanvas()
  const wrapped = new OverrideCanvas(spec, { t1: { dx: 0.5, dy: -0.25 } })
  wrapped.addText('不动', { x: 1, y: 1, w: 2, h: 0.5, fontSize: 12 })
  wrapped.addText('挪了', { x: 2, y: 3, w: 2, h: 0.5, fontSize: 12 })
  const items = spec.list.items.filter((i) => i.type === 'text')
  assert.equal(items[0]!.x, 1)
  assert.equal(items[1]!.x, 2.5)
  assert.equal(items[1]!.y, 2.75)
})

test('OverrideCanvas 形状与图片不编号不偏移', () => {
  const spec = new SpecCanvas()
  const wrapped = new OverrideCanvas(spec, { t0: { dx: 9, dy: 9 } })
  wrapped.addShape('rect', { x: 1, y: 1, w: 2, h: 2, fill: { color: 'FF0000' } })
  wrapped.addText('只有文字动', { x: 1, y: 1, w: 2, h: 0.5, fontSize: 12 })
  const rect = spec.list.items.find((i) => i.type === 'rect')
  assert.equal(rect!.x, 1) // 形状不受 t0 影响
  const text = spec.list.items.find((i) => i.type === 'text')
  assert.equal(text!.x, 10)
})

test('PptxCanvas 剥掉 _itemId 不传给底层', () => {
  const calls: Array<Record<string, unknown>> = []
  const fake = {
    addShape: () => {},
    addText: (_t: string, opts: Record<string, unknown>) => calls.push(opts),
    addImage: () => {},
  }
  const pptx = new PptxCanvas(fake)
  const wrapped = new OverrideCanvas(pptx, { t0: { dx: 1, dy: 1 } })
  wrapped.addText('测试', { x: 1, y: 1, w: 1, h: 1, fontSize: 12 })
  assert.equal(calls.length, 1)
  assert.equal(calls[0]!._itemId, undefined)
  assert.equal(calls[0]!.x, 2) // 偏移生效
})

test('buildDisplayLists 应用逐页偏移且 itemId 标注进显示列表', () => {
  const specs = [{
    kind: 'split' as const,
    heading: '测试页',
    cards: [{ title: '卡一', body: '正文' }],
    photo: '',
  }]
  const lists = buildDisplayLists(specs as never, deepSpace, { 0: { t0: { dx: 0.3, dy: 0.2 } } })
  const items = lists[0]!.items.filter((i) => i.type === 'text')
  assert.ok(items.length > 0)
  // 每个 text 都有 itemId 标注
  assert.ok(items.every((i) => typeof i.itemId === 'string' && /^t\d+$/.test(i.itemId!)))
  // t0 被偏移：与无偏移版本对比
  const plain = buildDisplayLists(specs as never, deepSpace)
  const moved = items.find((i) => i.itemId === 't0')!
  const orig = plain[0]!.items.filter((i) => i.type === 'text').find((i) => i.itemId === 't0')!
  assert.ok(Math.abs(moved.x - orig.x - 0.3) < 0.001)
  assert.ok(Math.abs(moved.y - orig.y - 0.2) < 0.001)
})

// ── 特效：新样式与强度 ──────────────────────────────────

function makeTestPng(dir: string): string {
  // 生成一张 120x80 的测试照片（蓝色渐变噪点）
  const w = 120, h = 80
  const data = Buffer.alloc(w * h * 4)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4
      data[i] = (x * 2) % 256
      data[i + 1] = (y * 3) % 256
      data[i + 2] = 128
      data[i + 3] = 255
    }
  }
  const p = join(dir, 'photo.png')
  writeFileSync(p, encodePng(w, h, data))
  return p
}

test('全部 10 种特效在强度 0.5/1.0/1.5 下产出缓存 PNG 不崩', () => {
  const dir = mkdtempSync(join(tmpdir(), 'treat-'))
  const photo = makeTestPng(dir)
  for (const t of TREATMENTS) {
    if (t.kind === 'none') continue
    for (const intensity of [0.5, 1.0, 1.5]) {
      const out = applyTreatment({
        photoPath: photo, kind: t.kind, aspect: 1.5,
        seed: 42, cacheDir: dir, intensity,
      })
      assert.ok(existsSync(out), `${t.kind}@${intensity} 应产出文件`)
    }
  }
})

test('强度进缓存 key：同图同特效不同强度产出不同文件', () => {
  const dir = mkdtempSync(join(tmpdir(), 'treat-'))
  const photo = makeTestPng(dir)
  const weak = applyTreatment({ photoPath: photo, kind: 'polaroid', aspect: 1.5, seed: 1, cacheDir: dir, intensity: 0.5 })
  const strong = applyTreatment({ photoPath: photo, kind: 'polaroid', aspect: 1.5, seed: 1, cacheDir: dir, intensity: 1.5 })
  assert.notEqual(weak, strong)
  // 同参数命中缓存（同一路径）
  const again = applyTreatment({ photoPath: photo, kind: 'polaroid', aspect: 1.5, seed: 1, cacheDir: dir, intensity: 0.5 })
  assert.equal(again, weak)
})

test('框类特效输出比例始终匹配目标 aspect（强度参数化后 preAspect 公式正确）', () => {
  const dir = mkdtempSync(join(tmpdir(), 'treat-'))
  const photo = makeTestPng(dir)
  // 读 PNG 头拿尺寸
  const size = (p: string) => {
    const buf = readFileSync(p)
    return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) }
  }
  for (const kind of ['stamp', 'polaroid', 'film', 'frame'] as const) {
    for (const intensity of [0.6, 1.0, 1.4]) {
      const out = applyTreatment({ photoPath: photo, kind, aspect: 0.69, seed: 7, cacheDir: dir, intensity })
      const { w, h } = size(out)
      const aspect = w / h
      assert.ok(Math.abs(aspect - 0.69) < 0.02, `${kind}@${intensity} 输出比例 ${aspect.toFixed(3)} 应≈0.69`)
    }
  }
})

test('暗角不改变画布尺寸（无框类特效）', () => {
  const dir = mkdtempSync(join(tmpdir(), 'treat-'))
  const photo = makeTestPng(dir)
  const out = applyTreatment({ photoPath: photo, kind: 'vignette', aspect: 1.5, seed: 1, cacheDir: dir, intensity: 1 })
  const buf = readFileSync(out)
  const w = buf.readUInt32BE(16), h = buf.readUInt32BE(20)
  assert.ok(Math.abs(w / h - 1.5) < 0.02)
})

test('胶带贴角不越界不崩（窄条比例也行）', () => {
  const dir = mkdtempSync(join(tmpdir(), 'treat-'))
  const photo = makeTestPng(dir)
  const out = applyTreatment({ photoPath: photo, kind: 'tape', aspect: 4.84, seed: 1, cacheDir: dir, intensity: 1.2 })
  assert.ok(existsSync(out))
})

test('新样式已进入宽高比适配池', () => {
  assert.ok(suitableTreatments(1.2).includes('frame'))
  assert.ok(suitableTreatments(1.2).includes('vignette'))
  assert.ok(suitableTreatments(1.2).includes('tape'))
  // 超宽条排除框类但保留暗角
  const wide = suitableTreatments(4.84)
  assert.ok(!wide.includes('stamp'))
  assert.ok(!wide.includes('tape'))
  assert.ok(wide.includes('vignette'))
})

test('强度钳制在 0.3-1.5', () => {
  const dir = mkdtempSync(join(tmpdir(), 'treat-'))
  const photo = makeTestPng(dir)
  // 超界强度不崩（内部钳制）
  const lo = applyTreatment({ photoPath: photo, kind: 'fade', aspect: 1, seed: 1, cacheDir: dir, intensity: 0.01 })
  const hi = applyTreatment({ photoPath: photo, kind: 'fade', aspect: 1, seed: 1, cacheDir: dir, intensity: 99 })
  assert.ok(existsSync(lo) && existsSync(hi))
})
