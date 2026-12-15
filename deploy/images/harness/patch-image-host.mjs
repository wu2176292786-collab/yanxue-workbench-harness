/**
 * 构建期补丁：打进 pin 住的 dsh-image-gen Host bundle（lib/index.js）。
 *
 * 改动一组，锚点唯一、版本不符直接失败：
 * fileSizeReceipt：保存回执按文件头实测尺寸纠正输出。
 *
 * 2026-12-15：按用户决定移除 requirePaidImagePermit 注入。直接创意生图恢复可用；
 * 项目物料的批次批准与一次性派单仍在服务端强制（dispatch 的 claimedAt 原子消费
 * 与 generationKey 比对），防重复扣费不依赖宿主拦截。成本由网关积分/配额体系承担。
 *
 * CLI: node patch-image-host.mjs <path-to-lib/index.js>（幂等，原地改写）。
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { fileSizeReceipt } from './image-file-size.mjs'

function replace(source, anchor, replacement) {
  if (source.split(anchor).length !== 2) throw new Error('生图 Host 版本不匹配：' + anchor.slice(0, 80))
  return source.replace(anchor, () => replacement)
}

export function patchImageHost(source) {
  if (!source.includes('function fileSizeReceipt(')) {
    const signature = 'async function saveGenerated(ctx, generated, provider, model, output, config, exec, knownRoots) {'
    source = replace(source, signature, fileSizeReceipt.toString() + '\n' + signature)
    source = replace(source, 'const animation = animationOf(raster);', 'const receipt = fileSizeReceipt(raster, output);\n\tconst animation = animationOf(raster);')
    source = replace(source, 'output,\n\t\t...typeof generated.seed', '...receipt,\n\t\t...typeof generated.seed')
    source = replace(source, 'output,\n\t\tsvg: new TextDecoder()', '...fileSizeReceipt(generated, output),\n\t\tsvg: new TextDecoder()')
    source = replace(source, 'output: value.output,\n\t\t\t...value.channel', 'output: value.output,\n\t\t\t...(value.notice ? { notice: value.notice } : {}),\n\t\t\t...value.channel')
    source = replace(source, 'attachment,\n\t\t\toutput,\n\t\t\t...(input.output', 'attachment,\n\t\t\t...fileSizeReceipt(generated, output),\n\t\t\t...(input.output')
  }
  return source
}

if (process.argv[1] && process.argv[1].endsWith('patch-image-host.mjs') && process.argv[2]) {
  const path = process.argv[2]
  writeFileSync(path, patchImageHost(readFileSync(path, 'utf8')))
}
