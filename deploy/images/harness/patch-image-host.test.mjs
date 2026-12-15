/** 生图 Host 构建期补丁：锚点唯一、幂等、版本不符报错。 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { patchImageHost } from './patch-image-host.mjs'

// 锚点与 dsh-image-gen 0.12.5 的真实 bundle 逐字一致的最小夹具。
const fixture = [
  'async function saveGenerated(ctx, generated, provider, model, output, config, exec, knownRoots) {',
  '\treturn null',
  '}',
  'const generateSingle = async (rawArgs, exec) => {',
  '\t\tconst cleaned = cleanImageToolArgs(rawArgs);',
  '\t\treturn cleaned',
  '}',
  'const animation = animationOf(raster);',
  'output,',
  '\t\t...typeof generated.seed',
  'output,',
  '\t\tsvg: new TextDecoder()',
  'output: value.output,',
  '\t\t\t...value.channel',
  'attachment,',
  '\t\t\toutput,',
  '\t\t\t...(input.output',
  '\t\t\t\t\t}, exec);',
  '\t\t\t\t\timages.push({',
  'async execute(rawArgs, exec) {',
  '\t\t\tconst cleaned = cleanImageToolArgs(rawArgs);',
  '\t\t\tconst requestConfig = configForToolCall(current(), providerOverrideOf(cleaned.provider), cleaned.channel);',
  'async execute(rawArgs, exec) {',
  '\t\t\tconst args = cleanImageToolArgs(rawArgs);',
  '\t\t\tconst workspaceRoot = exec.agent?.session.header.cwd;',
].join('\n')

test('补丁注入实测尺寸回执，重复运行结果一致', () => {
  const patched = patchImageHost(fixture)
  assert.match(patched, /function fileSizeReceipt\(/)
  assert.match(patched, /const receipt = fileSizeReceipt\(raster, output\);/)
  assert.doesNotMatch(patched, /requirePaidImagePermit/, '2026-12-15 起不再注入付费许可检查：直接生图恢复可用')
  assert.equal(patchImageHost(patched), patched, '幂等：第二次运行不再改动')
})

test('锚点缺失或重复时报错，不会静默跳过', () => {
  assert.throws(() => patchImageHost(fixture.replace('const animation = animationOf(raster);', 'const anim = animationOf(raster);')), /生图 Host 版本不匹配/)
  // 重复的锚点：两份。
  const duplicated = fixture + '\nconst animation = animationOf(raster);'
  assert.throws(() => patchImageHost(duplicated), /生图 Host 版本不匹配/)
})
