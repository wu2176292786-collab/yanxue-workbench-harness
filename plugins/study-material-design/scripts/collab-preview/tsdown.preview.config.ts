import { defineConfig } from 'tsdown'

/** 独立预览：把 React / lucide 一起打进来，浏览器直接打开即可。 */
export default defineConfig({
  entry: { preview: 'preview.tsx' },
  outDir: 'dist',
  format: 'iife',
  platform: 'browser',
  target: 'es2022',
  dts: false,
  clean: true,
  sourcemap: false,
})
