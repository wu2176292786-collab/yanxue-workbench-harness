import { defineConfig } from 'tsdown'

export default defineConfig([
  { entry: { index: 'src/index.ts', showcase: 'src/showcase-jobs.ts' }, outDir: 'lib', format: 'esm', fixedExtension: false, platform: 'node', target: 'es2024', dts: false, clean: true,
    deps: { neverBundle: [/^@deepseek-ai\//] } },
])
