import { readFileSync, writeFileSync } from 'node:fs'
import { fileSizeReceipt } from './image-file-size.mjs'

const path = process.argv[2]
let source = readFileSync(path, 'utf8')
if (!source.includes('function fileSizeReceipt(')) {
  function replace(anchor, replacement) {
    if (source.split(anchor).length !== 2) throw new Error('生图 Host 版本不匹配：' + anchor)
    source = source.replace(anchor, () => replacement)
  }
  const signature = 'async function saveGenerated(ctx, generated, provider, model, output, config, exec, knownRoots) {'
  replace(signature, fileSizeReceipt.toString() + '\n' + signature)
  replace('const animation = animationOf(raster);', 'const receipt = fileSizeReceipt(raster, output);\n\tconst animation = animationOf(raster);')
  replace('output,\n\t\t...typeof generated.seed', '...receipt,\n\t\t...typeof generated.seed')
  replace('output,\n\t\tsvg: new TextDecoder()', '...fileSizeReceipt(generated, output),\n\t\tsvg: new TextDecoder()')
  replace('output: value.output,\n\t\t\t...value.channel', 'output: value.output,\n\t\t\t...(value.notice ? { notice: value.notice } : {}),\n\t\t\t...value.channel')
  replace('attachment,\n\t\t\toutput,\n\t\t\t...(input.output', 'attachment,\n\t\t\t...fileSizeReceipt(generated, output),\n\t\t\t...(input.output')
  writeFileSync(path, source)
}
