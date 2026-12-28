import {readFileSync,readdirSync} from 'node:fs'
import { defineConfig } from 'tsdown'

const demo = process.env.npm_lifecycle_event === 'build:demo'
const outDir = demo ? 'dist/demo' : 'lib'

const ink = Object.fromEntries(readdirSync('src/team-art').filter(n=>/^(bridge\.jpg|[ps]\d\.png)$/.test(n))
  .map(n=>[n,readFileSync('src/team-art/'+n,'base64')]))
export default defineConfig([
  { entry: { index: 'src/index.ts' }, outDir, format: 'esm', fixedExtension: false, platform: 'node', define:{__STUDY_DISPATCH_PROJECT__:JSON.stringify(process.env.STUDY_DISPATCH_PROJECT_SHA256??''),__TEAM_INK__:JSON.stringify(ink)}, target: 'es2024', dts: false, clean: true,
    deps: { neverBundle: [/^@deepseek-ai\//] } },
  { entry: { client: 'src/client/index.tsx' }, outDir, format: 'cjs', platform: 'browser', target: 'es2022', dts: false, clean: false,
    define: { __COLLAB_DEMO__: JSON.stringify(demo) },
    deps: { neverBundle: ['react', 'react/jsx-runtime', 'react-dom', /^@deepseek-ai\//] },
    outputOptions: { entryFileNames: 'client.js', banner: 'window.__ModuleLoader__.load({ id: "dsh-study-material-design", factory: (require) => {', footer: 'return module.exports; } });', intro: 'var module = { exports: {} }; var exports = module.exports;' } },
])
