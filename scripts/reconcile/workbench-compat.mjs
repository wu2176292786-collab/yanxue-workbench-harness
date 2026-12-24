// Offline only. Run on an extracted image tree, never on a mounted tenant volume.
// The two approved client files must match the bytes delivered to stable users.
// Keep user data, the catalog revision, model preferences, learning and 2K options untouched.
import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { patchSmoothDragLayout } from '../../deploy/images/harness/patch-smooth-drag.mjs'

const files = [
  {
    path: 'plugins/study-radar/lib/client.js',
    previous: '1848d80e17c9db5754fff90d417c317f24f391d85e7201961a40595a13191860',
    expected: '3bd163bf04bef86cc9e12f40be1a7103bd4d1e415a77997359c83360465c56a9',
    build: (_, radar) => readFileSync(radar),
  },
  {
    path: 'runtime/node_modules/@deepseek-ai/dsh-client-ui-layout/lib/client.js',
    previous: '7bf3ef6f34f0e0c5a3e7ded683080c70279858196ba3f8fc31b823d48ce54ded',
    expected: '38efbb227e4c8d89fb8a14b47af51156dd2f8188d6b07a68104c06dabf7bdf50',
    build: raw => Buffer.from(patchSmoothDragLayout(raw.toString('utf8'))),
  },
]
const sha = bytes => createHash('sha256').update(bytes).digest('hex')

export function checkWorkbench(root, radar) {
  const base = realpathSync(root)
  const changes = []
  for (const file of files) {
    const path = join(base, file.path)
    if (realpathSync(path) !== path || !lstatSync(path).isFile()) throw Error('Unexpected link: ' + file.path)
    const raw = readFileSync(path)
    if (sha(raw) === file.expected) continue
    if (!radar || sha(raw) !== file.previous) throw Error('Unverified client: ' + file.path)
    const output = file.build(raw, radar)
    if (sha(output) !== file.expected) throw Error('Incompatible output: ' + file.path)
    changes.push({ path, output })
  }
  // Validate both inputs before changing either file in the disposable build layer.
  for (const { path, output } of changes) writeFileSync(path, output)
  if (changes.length) checkWorkbench(base)
  return changes.length
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [, , root, flag, radar] = process.argv
  if (!root || (process.argv.length !== 3 && !(process.argv.length === 5 && flag === '--prepare' && radar))) {
    throw Error('Usage: node workbench-compat.mjs extracted-root [--prepare verified-radar-client.js]')
  }
  console.log('Verified both clients. Files updated:', checkWorkbench(root, radar))
}
