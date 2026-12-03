/** Bundle the TASK-2.4 visual verification page. */
import { build } from 'rolldown'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
await build({
  input: resolve(here, 'preview.tsx'),
  platform: 'browser',
  resolve: { mainFields: ['browser', 'module', 'main'] },
  define: { 'process.env.NODE_ENV': '"production"' },
  output: { file: resolve(here, 'dist/preview.js'), format: 'iife' },
})
console.log('preview bundle written')
