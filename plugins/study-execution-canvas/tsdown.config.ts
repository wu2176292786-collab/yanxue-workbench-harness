import { defineConfig } from 'tsdown'

export default defineConfig([
  { entry: { index: 'src/host/index.ts' }, outDir: 'lib', format: 'esm', fixedExtension: false, platform: 'node', target: 'es2024', dts: false, clean: true,
    deps: { neverBundle: [/^@deepseek-ai\//] } },
  { entry: { client: 'src/client/index.tsx' }, outDir: 'lib', format: 'cjs', platform: 'browser', target: 'es2022', dts: false, clean: false, minify: true, inputOptions: { resolve: { mainFields: ['browser', 'module', 'main'] } },
    define: { 'process.env.NODE_ENV': '"production"' },
    deps: { neverBundle: ['react', 'react/jsx-runtime', 'react-dom', /^@deepseek-ai\//] },
    outputOptions: { entryFileNames: 'client.js', banner: 'window.__ModuleLoader__.load({ id: "dsh-study-execution-canvas", factory: (require) => {', footer: 'return module.exports; } });', intro: 'var module = { exports: {} }; var exports = module.exports;' } },
])
