/**
 * 生图模型能力表（比例 ↔ 像素 ↔ 哪些模型真的接受）的读取与求交集。
 *
 * 数据只有一份：`study-mock/server/src/image-model-capabilities.json`。
 * 镜像构建时把它拷到 /opt/harness/bin/（见 Dockerfile），本模块默认从同目录读；
 * 在仓库里直接跑时回落到源码里的那一份——同一份文件，没有第二份数据。
 *
 * 与 study-mock/server/src/templates/image-capabilities.ts 是同一套算法的两个
 * 实现（实例入口是纯 node、不能 import TS；研学后端 tsc 的 rootDir 够不到这里）。
 * 两边由 study-mock/server/test/image-capabilities.test.mjs 的交叉校验盯着，
 * 任何一边改了算法而另一边没改，测试会红。
 */
import { readFileSync } from 'node:fs'

/** 表里没有的模型只开放 dsh-image-gen 的 LEGACY_OPENAI_TABLE 三个尺寸。 */
const LEGACY_LABELS = ['1:1', '3:2', '2:3']

function assertCapabilities(value) {
  const caps = value
  if (!caps || typeof caps !== 'object') throw new Error('生图能力表不是对象')
  if (!Array.isArray(caps.aspects) || caps.aspects.length === 0) throw new Error('生图能力表缺少 aspects')
  for (const aspect of caps.aspects) {
    if (!aspect || typeof aspect.label !== 'string' || typeof aspect.size !== 'string') {
      throw new Error('生图能力表的 aspects 条目格式不对')
    }
  }
  if (!caps.models || typeof caps.models !== 'object') throw new Error('生图能力表缺少 models')
  for (const [id, model] of Object.entries(caps.models)) {
    if (!model || !Array.isArray(model.accepts)) throw new Error(`生图能力表的模型 ${id} 缺少 accepts`)
  }
  if (!caps.unknownModel || !Array.isArray(caps.unknownModel.accepts)) {
    throw new Error('生图能力表缺少 unknownModel.accepts')
  }
  return caps
}

function candidates() {
  return [
    new URL('./image-model-capabilities.json', import.meta.url),
    new URL('../../../study-mock/server/src/image-model-capabilities.json', import.meta.url),
  ]
}

/** @param {string | URL} [file] 显式指定能力表文件（测试用）。 */
export function loadImageCapabilities(file) {
  const list = file === undefined ? candidates() : [file instanceof URL ? file : new URL(`file:${file}`)]
  let lastError = null
  for (const candidate of list) {
    try {
      return assertCapabilities(JSON.parse(readFileSync(candidate, 'utf8')))
    } catch (error) {
      lastError = error
    }
  }
  throw new Error(`读不到生图能力表（${list.map(String).join(' / ')}）：${String(lastError?.message ?? lastError)}`)
}

/** 「7:5」→ 1.4；解析不了返回 null。 */
export function ratioOf(label) {
  const match = /^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/.exec(label)
  if (!match) return null
  const width = Number(match[1])
  const height = Number(match[2])
  if (!(width > 0) || !(height > 0)) return null
  return width / height
}

/** 某个模型接受的比例；表里没有的模型只给三个通用尺寸。 */
export function acceptsOf(caps, modelId) {
  return caps.models[modelId]?.accepts ?? caps.unknownModel.accepts
}

/**
 * 通道能诚实提供的比例：所列模型都接受的比例（按主表顺序）。
 * 不传模型时取表里所有已知模型的交集。
 * @returns {{label: string, size: string, ratio: number}[]}
 */
export function channelAspects(caps, modelIds) {
  const ids = Array.isArray(modelIds) && modelIds.length > 0 ? modelIds : Object.keys(caps.models)
  let allowed = null
  for (const id of ids) {
    const accepts = new Set(acceptsOf(caps, id))
    allowed = allowed === null ? accepts : new Set([...allowed].filter((label) => accepts.has(label)))
  }
  const keep = allowed ?? new Set(LEGACY_LABELS)
  return caps.aspects
    .filter((aspect) => keep.has(aspect.label))
    .map((aspect) => ({ ...aspect, ratio: ratioOf(aspect.label) ?? 1 }))
}

/**
 * dsh-image-gen 的 openaiCompatSizes 形状：{ '1:1': { '1K': '1024x1024' } }。
 * 2026-12-22 起带 size2k 的比例同时发 '2K' 档：宿主工作台的品质选择器会把
 * 两档都列出来且默认选 2K（openAICompatStudioProfile 的既有逻辑），用户可手动
 * 降回 1K；表内档位按 rank 升序排列，未指定档位时落在最低的 1K（预算语义）。
 */
export function sizesTable(aspects) {
  const table = {}
  for (const aspect of aspects) {
    const tiers = { '1K': aspect.size }
    if (typeof aspect.size2k === 'string' && aspect.size2k.length > 0) tiers['2K'] = aspect.size2k
    table[aspect.label] = tiers
  }
  return table
}

/**
 * 图生图（openaiCompatEditModel）用哪个模型。
 *
 * 优先级：环境变量 YX_IMAGE_EDIT_MODEL（实例级覆盖）→ 平台目录的 imageEditModel
 * → 目录里最后一个模型（原逻辑）。目录首选模型在能力表里被标成 edit=no 时，
 * 换成目录里第一个 edit=yes 的模型；只是「拥堵」（status=degraded）不自动换：
 * 表里其它模型的图生图链路都没有验证过，悄悄换掉会把「拥堵」变成「不能编辑」。
 *
 * @returns {{model: string, source: 'env' | 'catalog' | 'fallback' | 'edit-fallback', warning: string}}
 */
export function chooseEditModel(caps, ids, preferred, override) {
  const fallback = ids[ids.length - 1]
  const wanted = typeof override === 'string' ? override.trim() : ''
  const inCatalog = (value) => typeof value === 'string' && ids.includes(value)
  let model = inCatalog(preferred) ? preferred : fallback
  let source = inCatalog(preferred) ? 'catalog' : 'fallback'
  let warning = ''
  if (wanted) {
    if (inCatalog(wanted)) {
      model = wanted
      source = 'env'
    } else {
      warning = `YX_IMAGE_EDIT_MODEL=${wanted} 不在平台目录的生图模型里，仍用 ${model}`
    }
  }
  if (caps.models[model]?.edit === 'no') {
    const usable = ids.find((id) => caps.models[id]?.edit === 'yes')
    if (usable) return { model: usable, source: 'edit-fallback', warning: `${model} 不支持图生图，改用 ${usable}` }
    return { model, source, warning: `${model} 不支持图生图，目录里也没有已验证可编辑的模型` }
  }
  if (caps.models[model]?.status === 'degraded') {
    return {
      model,
      source,
      warning: `${warning}${warning ? '；' : ''}图生图模型 ${model} 上游拥堵（能力表 status=degraded）；验证过别的模型可编辑后，可用 YX_IMAGE_EDIT_MODEL 按实例切换`,
    }
  }
  return { model, source, warning }
}
