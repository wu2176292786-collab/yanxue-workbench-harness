#!/usr/bin/env node
/**
 * 试验台的本地服务（仅开发期）：
 *   - 打包并提供试验台页面；
 *   - /study/api/* 转给研学后端的 /api/*，不转发 x-yx-actor（和插件的同源代理一样，界面请求在后端一律是 user）；
 *   - /study/api/workspace 由这里回答（真实环境里是插件宿主回答的）：当前项目 = 后端里最新的那个项目。
 * 不提供任何生图接口。
 *
 *   node dev/studio-bench/server.mjs --backend http://127.0.0.1:8897 --port 5199
 */
import { createServer } from 'node:http'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'rolldown'

const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : fallback }
const backend = arg('backend', 'http://127.0.0.1:8897')
const port = Number(arg('port', '5199'))
const here = dirname(fileURLToPath(import.meta.url))
const out = mkdtempSync(join(tmpdir(), 'yx-studio-bench-'))

await build({
  input: join(here, 'bench.tsx'),
  platform: 'browser',
  transform: { define: { 'process.env.NODE_ENV': '"development"' } },
  output: { file: join(out, 'bench.js'), format: 'iife' },
})
const bundle = readFileSync(join(out, 'bench.js'))
const PAGE = '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>图像工作台 · 本地试验台</title></head><body><div id="root"></div><script src="/bench.js"></script></body></html>'

const json = (res, status, body) => { res.statusCode = status; res.setHeader('content-type', 'application/json; charset=utf-8'); res.end(JSON.stringify(body)) }
const read = req => new Promise(resolve => { const chunks = []; req.on('data', c => chunks.push(c)); req.on('end', () => resolve(Buffer.concat(chunks))) })

createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? '/', 'http://local')
    if (url.pathname === '/') { res.setHeader('content-type', 'text/html; charset=utf-8'); return res.end(PAGE) }
    if (url.pathname === '/bench.js') { res.setHeader('content-type', 'text/javascript; charset=utf-8'); return res.end(bundle) }
    if (url.pathname === '/study/api/studio/background/status') return json(res, 200, { enabled: false })
    if (url.pathname === '/__yx/credits/pricing') {
      const imageModels = ['gpt-image-2.6-sunburst', 'gpt-image-2.6-flare', 'minimax-H3'].map(model => ({ model, creditsPerImage: 10 }))
      return json(res, 200, { pricing: { imageModels } })
    }
    if (req.method === 'GET' && url.pathname.startsWith('/study/files/api/files/')) {
      const file = await fetch(backend + url.pathname.slice('/study/files'.length))
      res.statusCode = file.status
      res.setHeader('content-type', file.headers.get('content-type') ?? 'application/octet-stream')
      return res.end(Buffer.from(await file.arrayBuffer()))
    }
    if (url.pathname === '/study/api/workspace') {
      const list = await (await fetch(`${backend}/api/projects?limit=20`)).json()
      const latest = (list.projects ?? []).find(p => p.status === 'active') ?? list.projects?.[0]
      return json(res, 200, latest ? { projectId: latest.projectId, facts: latest } : { projectId: null, facts: null })
    }
    if (url.pathname.startsWith('/study/api/')) {
      const body = req.method === 'GET' || req.method === 'HEAD' ? undefined : await read(req)
      const headers = {}
      for (const name of ['content-type', 'authorization']) if (req.headers[name]) headers[name] = req.headers[name]
      const upstream = await fetch(`${backend}/api/${url.pathname.slice('/study/api/'.length)}${url.search}`, { method: req.method, headers, body: body?.length ? body : undefined })
      res.statusCode = upstream.status
      res.setHeader('content-type', upstream.headers.get('content-type') ?? 'application/json')
      return res.end(Buffer.from(await upstream.arrayBuffer()))
    }
    json(res, 404, { error: 'not_found', message: '试验台没有这个接口' })
  } catch (error) {
    json(res, 502, { error: 'bench_proxy', message: `连不上研学后端 ${backend}：${error.message}` })
  }
}).listen(port, '127.0.0.1', () => console.log(`[studio-bench] http://127.0.0.1:${port}  →  ${backend}`))
