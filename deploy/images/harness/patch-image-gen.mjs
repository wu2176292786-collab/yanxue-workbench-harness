#!/usr/bin/env node
/**
 * 构建期补丁：dsh-image-gen 0.12.5 的生图工作台记住用户选的模型。
 *
 * 背景（2026-12-05）：插件自带的 Model 下拉只写 React state，刷新/重开工作台
 * 就回到 profile 默认模型（实测 sunburst → flare → 刷新又回 sunburst）。
 * 用户已获准在两个模型间自由切换，要求切换状态持久（刷新不丢）。
 *
 * 这里只在构建镜像时改插件产物的两处逻辑，不 fork npm 包、不改宿主源码：
 *   1) useState 初值从 localStorage 恢复（dsh-ig:studio:model）；
 *   2) applyProvider 不再无条件覆盖成 profile 默认——已选模型仍在候选列表里就保留；
 *   3) 新增一个 effect，把每次选择写回 localStorage。
 * 候选列表来自平台下发的 catalog（openaiCompatModels），因此管理台新增/撤销模型
 * 后，恢复时校验自动跟随，不会恢复到未获准的模型。
 *
 * 用法：node patch-image-gen.mjs <path/to/dsh-image-gen/lib/client.js>
 * 版本不匹配或锚点缺失时构建失败，禁止静默产出没有持久化的镜像。
 */
import { readFileSync, writeFileSync } from 'node:fs'

const target = process.argv[2]
if (!target) {
  console.error('usage: patch-image-gen.mjs <client.js>')
  process.exit(2)
}

const MARK = 'dsh-ig:studio:model'
const source = readFileSync(target, 'utf8')
if (source.includes(MARK)) {
  console.log(`[patch-image-gen] already patched: ${target}`)
  process.exit(0)
}

const useStateAnchor = 'const [model, setModel] = (0, react.useState)("");'
const applyAnchor = 'setModel(profile.model);'
for (const anchor of [useStateAnchor, applyAnchor]) {
  const count = source.split(anchor).length - 1
  if (count !== 1) {
    console.error(`[patch-image-gen] anchor not unique (${count}): ${anchor}`)
    process.exit(1)
  }
}

const useStatePatch =
  'const [model, setModel] = (0, react.useState)(() => { try { return window.localStorage.getItem("' +
  MARK +
  '") || ""; } catch { return ""; } });\n' +
  '\t\t\t(0, react.useEffect)(() => { try { if (model) window.localStorage.setItem("' +
  MARK +
  '", model); } catch {} }, [model]);'

const applyPatch =
  'setModel((prev) => studioModelOptionsForMode(profile, "generate").some((option) => option.value === prev) ? prev : profile.model);'

const patched = source.split(useStateAnchor).join(useStatePatch).split(applyAnchor).join(applyPatch)
if (!patched.includes(MARK) || patched === source) {
  console.error('[patch-image-gen] patch did not apply')
  process.exit(1)
}

writeFileSync(target, patched, 'utf8')
console.log(`[patch-image-gen] patched ${target} (${source.length} → ${patched.length} bytes)`)
