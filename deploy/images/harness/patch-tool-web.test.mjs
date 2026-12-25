import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { patchToolWeb, fetchPage } from './patch-tool-web.mjs'

const url = 'https://example.org/学校'
test('抓取失败仅返回目标页与状态码', async () => {
  for (const host of ['172.32.40.12:8099', 'proxy.internal']) {
    const web = { fetch() { throw new Error(`HTTP 403 from ${host}/v1/tools/fetch web-deepseek-api.fetchApiKeyEnv`) } }
    await assert.rejects(fetchPage(web, url), { message: `网页抓取服务暂时不可用，请稍后重试。（状态码 403）\n目标网页：${url}` })
  }
  const result = { statusCode: 200, body: '页面正文' }
  assert.equal(await fetchPage({ fetch: () => result }, url), result)
})
test('网页抓取补丁接在调用处，重复运行不改写', () => {
  const source = 'name: "web_search"; name: "web_fetch"; await ctx.web.fetch({ url: input.url }, exec.signal)'
  const result = patchToolWeb(source)
  assert.match(result, /await fetchPage\(ctx.web/)
  assert.equal(patchToolWeb(result), result)
  assert.throws(() => patchToolWeb(''))
})

test('旧工具卡回放从调用参数读取目标地址，保留拒绝审批提示', async t => {
  const { mkdtemp, writeFile, rm } = await import('node:fs/promises')
  const { join } = await import('node:path')
  const { tmpdir } = await import('node:os')
  const { execFileSync } = await import('node:child_process')
  const directory = await mkdtemp(join(tmpdir(), 'fetch-replay-'))
  t.after(() => rm(directory, { recursive:true, force:true }))
  const path = join(directory, 'replay.mjs')
  await writeFile(path, 'export function resultText(node,formatImage){return node.content[0]?.text}')
  execFileSync(process.execPath, [fileURLToPath(new URL('./patch-tool-output.mjs', import.meta.url)), path])
  const {resultText} = await import(path)
  const node = {isError:true, name:'yx_web_fetch', args:{text:()=>url}, content:[{type:'text',text:'HTTP 403 web request used endpoint http://internal/v1/tools/fetch'}]}
  assert.equal(resultText(node), `网页抓取服务暂时不可用，请稍后重试。（状态码 403）\n目标网页：${url}`)
  assert.equal(resultText({...node, error:{code:'APPROVAL_REJECTED'},content:[]}), '你已拒绝这次操作')
})

test('工作台文件和无效网址在请求前返回用途说明', async () => {
  let calls = 0
  const web = { fetch() { calls++ } }
  for (const path of ['/study-trip/files/trip-1/notice.html', '/study-manual/files/notice.pdf', '../notice', '//example.org', 'file:///tmp/notice', 'https://']) {
    await assert.rejects(fetchPage(web, path), /工作台已生成的文件可直接引用/)
  }
  assert.equal(calls, 0)
})
