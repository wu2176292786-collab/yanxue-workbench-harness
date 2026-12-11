/**
 * 生图能力表（deploy/images/harness/image-capabilities.mjs）的回归。
 *
 * 入口脚本是纯 node、读的是镜像里的 JSON，所以这里直接测那份文件和求交集的
 * 算法，并盯住三件容易悄悄坏掉的事：
 *   - 入口脚本里不能再出现写死的比例表；
 *   - Dockerfile 必须把能力表和本模块拷进镜像，dockerignore 必须放行它；
 *   - 能力表里的每个尺寸要和它的比例标签自洽。
 */
import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  acceptsOf,
  channelAspects,
  chooseEditModel,
  loadImageCapabilities,
  ratioOf,
  sizesTable,
} from './image-capabilities.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(here, '..', '..', '..')
const sharedFile = join(repoRoot, 'study-mock', 'server', 'src', 'image-model-capabilities.json')
const caps = loadImageCapabilities(sharedFile)

const ALL = caps.aspects.map((aspect) => aspect.label)
const H3 = 'minimax-H3'
const FLARE = 'gpt-image-2.6-flare'
const SUNBURST = 'gpt-image-2.6-sunburst'

describe('能力表本身', () => {
  test('12 个比例各自映射到自己的 size，标签与像素自洽', () => {
    assert.equal(caps.aspects.length, 12)
    assert.equal(new Set(ALL).size, 12, '比例标签不能重复')
    assert.equal(new Set(caps.aspects.map((a) => a.size)).size, 12, '每个比例要有自己的像素尺寸')
    for (const aspect of caps.aspects) {
      const [w, h] = aspect.size.split('x').map(Number)
      assert.ok(Number.isInteger(w) && Number.isInteger(h), `${aspect.label} 的尺寸格式不对：${aspect.size}`)
      const label = ratioOf(aspect.label)
      // 7:5 用的是 A4 横版的 √2（1584x1120 ≈ 1.414），标签是约数，放宽到 2%。
      assert.ok(Math.abs(w / h - label) / label < 0.02, `${aspect.label} 的标签与 ${aspect.size} 比例不一致`)
    }
    assert.deepEqual(
      Object.fromEntries(caps.aspects.map((a) => [a.label, a.size])),
      {
        '1:1': '1024x1024',
        '3:2': '1536x1024',
        '7:5': '1584x1120',
        '4:3': '1152x864',
        '3:4': '864x1152',
        '2:3': '1024x1536',
        '16:9': '1536x864',
        '9:16': '864x1536',
        '2:1': '2048x1024',
        '3:1': '3072x1024',
        '7:1': '3584x512',
        '4:9': '1024x2304',
      },
    )
  })

  test('模型只声明主表里有的比例，且写明了依据', () => {
    for (const [id, model] of Object.entries(caps.models)) {
      for (const label of [...model.accepts, ...Object.keys(model.rejects), ...Object.keys(model.distorts)]) {
        assert.ok(ALL.includes(label), `${id} 引用了主表里没有的比例 ${label}`)
      }
      assert.ok(model.evidence.length > 20, `${id} 缺依据说明`)
      assert.ok(['yes', 'no', 'unverified'].includes(model.edit), `${id} 的 edit 取值不对`)
      // 被明确拒绝的比例不能同时出现在 accepts 里。
      for (const label of Object.keys(model.rejects)) assert.ok(!model.accepts.includes(label), `${id} 的 ${label} 既接受又拒绝`)
    }
    assert.deepEqual(caps.models[H3].rejects['7:1'], '宽高比 7:1 超出上游要求的 1:3–3:1')
  })
})

describe('通道比例（求交集）', () => {
  test('目录里有 minimax-H3 时不开放 7:1，其余 11 个各自保留自己的 size', () => {
    const aspects = channelAspects(caps, [FLARE, SUNBURST, H3])
    assert.deepEqual(aspects.map((a) => a.label), ALL.filter((label) => label !== '7:1'))
    for (const aspect of aspects) {
      assert.equal(aspect.size, caps.aspects.find((a) => a.label === aspect.label).size)
    }
    assert.deepEqual(sizesTable(aspects)['3:1'], { '1K': '3072x1024' })
    assert.equal(sizesTable(aspects)['7:1'], undefined)
  })

  test('不传模型 = 所有已知模型的交集（模板中心用）：同样没有 7:1', () => {
    assert.deepEqual(channelAspects(caps).map((a) => a.label), ALL.filter((label) => label !== '7:1'))
  })

  test('只有 flare / sunburst 时 12 个全开放', () => {
    assert.deepEqual(channelAspects(caps, [FLARE, SUNBURST]).map((a) => a.label), ALL)
  })

  test('能力表里没有的模型只开放 1:1 / 3:2 / 2:3，并且会把交集收窄', () => {
    assert.deepEqual(acceptsOf(caps, 'brand-new-model'), ['1:1', '3:2', '2:3'])
    assert.deepEqual(channelAspects(caps, ['brand-new-model']).map((a) => a.label), ['1:1', '3:2', '2:3'])
    assert.deepEqual(channelAspects(caps, [H3, 'brand-new-model']).map((a) => a.label), ['1:1', '3:2', '2:3'])
  })

  test('空目录不会得到空表', () => {
    assert.deepEqual(channelAspects(caps, []).map((a) => a.label), ALL.filter((label) => label !== '7:1'))
  })
})

describe('图生图模型', () => {
  const ids = [FLARE, SUNBURST, H3]

  test('默认跟随平台目录，不因为「拥堵」自动换模型，但启动时留一行警告', () => {
    assert.equal(caps.models[SUNBURST].status, 'degraded')
    const chosen = chooseEditModel(caps, ids, SUNBURST, '')
    assert.equal(chosen.model, SUNBURST)
    assert.equal(chosen.source, 'catalog')
    assert.match(chosen.warning, /拥堵/)
    assert.match(chosen.warning, /YX_IMAGE_EDIT_MODEL/)
    // 状态正常的模型没有警告。
    assert.deepEqual(chooseEditModel(caps, ids, H3, ''), { model: H3, source: 'catalog', warning: '' })
  })

  test('YX_IMAGE_EDIT_MODEL 可以按实例覆盖', () => {
    assert.deepEqual(chooseEditModel(caps, ids, SUNBURST, ' minimax-H3 '), { model: H3, source: 'env', warning: '' })
    // 覆盖成同样拥堵的模型：照做，但仍然警告。
    assert.match(chooseEditModel(caps, ids, SUNBURST, SUNBURST).warning, /拥堵/)
  })

  test('覆盖值不在目录里时退回目录默认并留下一行警告', () => {
    const chosen = chooseEditModel(caps, ids, SUNBURST, 'not-in-catalog')
    assert.equal(chosen.model, SUNBURST)
    assert.equal(chosen.source, 'catalog')
    assert.match(chosen.warning, /not-in-catalog/)
  })

  test('目录首选模型被标成 edit=no 时换成已验证可编辑的模型', () => {
    const patched = { ...caps, models: { ...caps.models, [H3]: { ...caps.models[H3], edit: 'no' } } }
    const chosen = chooseEditModel(patched, ids, H3, '')
    assert.equal(chosen.model, SUNBURST)
    assert.equal(chosen.source, 'edit-fallback')
  })

  test('目录没有 imageEditModel 时退回最后一个模型（原逻辑）', () => {
    assert.deepEqual(chooseEditModel(caps, ids, undefined, ''), { model: H3, source: 'fallback', warning: '' })
  })
})

describe('不会悄悄退回写死的比例表', () => {
  const entrypoint = readFileSync(join(here, 'entrypoint.mjs'), 'utf8')
  const dockerfile = readFileSync(join(here, 'Dockerfile'), 'utf8')
  const dockerignore = readFileSync(join(here, 'Dockerfile.dockerignore'), 'utf8')

  test('入口脚本从能力表算 openaiCompatSizes，不再内联任何像素尺寸', () => {
    assert.match(entrypoint, /openaiCompatSizes: sizesTable\(aspects\)/)
    for (const aspect of caps.aspects) {
      assert.ok(!entrypoint.includes(aspect.size), `entrypoint.mjs 里又写死了 ${aspect.size}`)
    }
    assert.match(entrypoint, /openaiCompatEditModel: edit\.model/)
  })

  test('镜像里带着能力表和本模块，dockerignore 放行了这一个文件', () => {
    assert.ok(existsSync(sharedFile))
    assert.match(dockerfile, /COPY study-mock\/server\/src\/image-model-capabilities\.json \/opt\/harness\/bin\/image-model-capabilities\.json/)
    assert.match(dockerfile, /COPY deploy\/images\/harness\/image-capabilities\.mjs \/opt\/harness\/bin\/image-capabilities\.mjs/)
    assert.match(dockerignore, /!study-mock\/server\/src\/image-model-capabilities\.json/)
    assert.ok(!/^study-mock\/$/m.test(dockerignore), 'study-mock/ 整层排除后无法再放行单个文件')
  })

  test('默认从同目录读：仓库里跑时回落到源码里那一份', () => {
    assert.deepEqual(loadImageCapabilities(), caps)
  })
})
