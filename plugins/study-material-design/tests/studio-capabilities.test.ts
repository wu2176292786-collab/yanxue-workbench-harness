/**
 * 物料模式选比例：按当前模型过滤后再吸附，不吸到会被上游拒绝的比例。
 *
 * 回归的毛病（2026-12-11 诊断）：插件的比例表是渠道级的 12 个比例，研学条幅 6 个
 * 尺寸、分队手环 3 个尺寸都会吸附到 7:1（3584x512），而 minimax-H3 要求宽高比在
 * 1:3–3:1，7:1 必然 400。过滤后它们落到 3:1（3072x1024，H3 实测精确）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { MATERIALS } from '../src/client/studio/materials.ts'
import { nearestRatio } from '../src/client/studio/prompts.ts'
import { caveatFor, ratiosForModel, type ImageCapabilities } from '../src/client/studio/capabilities.ts'

const here = dirname(fileURLToPath(import.meta.url))
const sharedFile = resolve(here, '..', '..', '..', 'study-mock', 'server', 'src', 'image-model-capabilities.json')

/** 与实例入口、模板中心、GET /api/image-capabilities 同源的那一份。 */
const caps: ImageCapabilities | null = existsSync(sharedFile)
  ? JSON.parse(readFileSync(sharedFile, 'utf8')) as ImageCapabilities
  : null

/** 插件那张渠道级比例表（12 个键）。 */
const PLUGIN_RATIOS = ['1:1', '3:2', '7:5', '4:3', '3:4', '2:3', '16:9', '9:16', '2:1', '3:1', '7:1', '4:9']
const H3 = 'minimax-H3'
const FLARE = 'gpt-image-2.6-flare'

test('能力表在仓库里（插件镜像里没有 study-mock/，那里这条会失败并提醒同步）', () => {
  assert.ok(caps, `读不到 ${sharedFile}`)
  assert.equal(caps!.aspects.length, 12)
  assert.deepEqual(caps!.models[H3]!.rejects, { '7:1': '宽高比 7:1 超出上游要求的 1:3–3:1' })
})

test('minimax-H3 下不提供 7:1，其余 11 个比例各自保留', () => {
  const usable = ratiosForModel(PLUGIN_RATIOS, H3, caps)
  assert.deepEqual(usable, PLUGIN_RATIOS.filter(r => r !== '7:1'))
  assert.ok(!usable.includes('7:1'))
})

test('条幅 6 个尺寸、分队手环 3 个尺寸在 H3 下落到 3:1，不再落到必然 400 的 7:1', () => {
  const usable = ratiosForModel(PLUGIN_RATIOS, H3, caps)
  for (const id of ['banner', 'wristband']) {
    const material = MATERIALS.find(m => m.id === id)!
    assert.ok(material.sizes.length >= 3, id)
    for (const size of material.sizes) {
      const picked = nearestRatio(size, usable)
      assert.ok(picked, `${id} ${size.w}×${size.h} 没有可用的比例`)
      assert.notEqual(picked.value, '7:1', `${id} ${size.w}×${size.h} 吸到了 7:1`)
      assert.equal(picked.value, '3:1', `${id} ${size.w}×${size.h}`)
      assert.equal(picked.exact, false)
    }
  }
})

test('不过滤时（能力表读不到）它们确实会吸到 7:1——说明过滤这一步是必要的', () => {
  const picked = nearestRatio({ w: 500, h: 70 }, PLUGIN_RATIOS)
  assert.equal(picked?.value, '7:1')
})

test('16 种物料的全部尺寸：H3 下没有任何一个吸到会被拒绝的比例', () => {
  const usable = ratiosForModel(PLUGIN_RATIOS, H3, caps)
  for (const material of MATERIALS) {
    for (const size of material.sizes) {
      const picked = nearestRatio(size, usable)
      assert.ok(picked)
      assert.equal(caveatFor(picked.value, H3, caps), null, `${material.id} ${size.w}×${size.h} → ${picked.value}`)
    }
  }
})

test('flare 不拒绝任何比例，但 3:1 / 7:1 会被上游改比例——界面要能拿到这句提示', () => {
  assert.deepEqual(ratiosForModel(PLUGIN_RATIOS, FLARE, caps), PLUGIN_RATIOS)
  assert.equal(caveatFor('3:1', FLARE, caps)?.kind, 'distorts')
  assert.match(caveatFor('3:1', FLARE, caps)!.reason, /2\.4–2\.9:1/)
  assert.equal(caveatFor('1:1', FLARE, caps), null)
  assert.deepEqual(caveatFor('7:1', H3, caps), { kind: 'rejects', reason: '宽高比 7:1 超出上游要求的 1:3–3:1' })
})

test('读不到能力表、模型不在表里、过滤后为空：都不过滤，绝不清空用户的选择', () => {
  assert.deepEqual(ratiosForModel(PLUGIN_RATIOS, H3, null), PLUGIN_RATIOS)
  assert.deepEqual(ratiosForModel(PLUGIN_RATIOS, undefined, caps), PLUGIN_RATIOS)
  assert.deepEqual(ratiosForModel(PLUGIN_RATIOS, 'brand-new-model', caps), PLUGIN_RATIOS)
  const empty = { ...caps!, models: { ...caps!.models, [H3]: { ...caps!.models[H3]!, accepts: [] } } }
  assert.deepEqual(ratiosForModel(PLUGIN_RATIOS, H3, empty), PLUGIN_RATIOS)
  assert.equal(caveatFor('7:1', H3, null), null)
  assert.equal(caveatFor('7:1', 'brand-new-model', caps), null)
})

test('fetchImageCapabilities：后端没起来 / 返回的不是能力表时返回 null，不抛错', async () => {
  const original = globalThis.fetch
  try {
    globalThis.fetch = (async () => { throw new TypeError('Failed to fetch') }) as typeof fetch
    assert.equal(await (await import('../src/client/studio/capabilities.ts')).fetchImageCapabilities(), null)
    globalThis.fetch = (async () => new Response('{}', { status: 200 })) as typeof fetch
    assert.equal(await (await import('../src/client/studio/capabilities.ts')).fetchImageCapabilities(), null)
    globalThis.fetch = (async () => new Response('nope', { status: 502 })) as typeof fetch
    assert.equal(await (await import('../src/client/studio/capabilities.ts')).fetchImageCapabilities(), null)
    globalThis.fetch = (async () => new Response(JSON.stringify(caps), { status: 200 })) as typeof fetch
    assert.deepEqual(await (await import('../src/client/studio/capabilities.ts')).fetchImageCapabilities(), caps)
  } finally {
    globalThis.fetch = original
  }
})
