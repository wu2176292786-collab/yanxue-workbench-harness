/**
 * 图像工作台物料层的 Agent 工具，以及浏览器里那份物料规格与后端权威版本的一致性。
 * 用假的后端，不发真实请求，不生图。
 */
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { test } from 'node:test'
import { StudyApi, StudyApiError, type StudioCatalog, type StudioPromptResult } from '../src/study-api.ts'
import { describeCatalog, describePrompt, studioTools } from '../src/studio-tools.ts'

const CATALOG: StudioCatalog = {
  styles: ['自动', '国潮'],
  materials: [{
    id: 'handheld', name: '手举牌', projectMaterialId: 'sign', group: 'onsite', groupLabel: '活动现场',
    sizes: [{ index: 0, w: 40, h: 30, unit: 'cm', text: '40 × 30 cm', ratio: '4 : 3' }, { index: 1, w: 30, h: 20, unit: 'cm', text: '30 × 20 cm', ratio: '3 : 2' }],
    defaultSizeIndex: 1, ppi: '150–300', delivery: '平面稿及必要刀模', needsStructure: true, digitalOnly: false,
    mode: 'ai_creative', modeLabel: 'AI 创意设计', modeNote: '',
    fields: [
      { key: 'title', label: '主口号 / 队名', required: true, role: 'drawn', max: 16, options: null, multiline: false, placeholder: null, fromProject: null },
      { key: 'shape', label: '轮廓类型', required: true, role: 'design', max: null, options: ['矩形', '圆形'], multiline: false, placeholder: null, fromProject: null },
    ],
    reserved: ['真实 Logo'],
  }],
}

const RESULT: StudioPromptResult = {
  material: { id: 'handheld', name: '手举牌', projectMaterialId: 'sign', mode: 'ai_creative', modeLabel: 'AI 创意设计' },
  size: { w: 40, h: 30, unit: 'cm', text: '40 × 30 cm', ratio: '4 : 3' },
  values: { title: '探索队', shape: '圆形' },
  filledFromProject: [{ key: 'title', label: '主口号 / 队名', value: '探索队' }],
  aspectRatio: '4:3', exactRatio: true,
  drawn: [{ key: 'title', label: '主口号 / 队名', value: '探索队' }],
  reserved: ['真实 Logo'], visualSpecRevision: 2,
  notes: ['手举牌有结构区域（缝边、夹持、刀模等），成品尺寸之外的结构要向制作厂家确认。'],
  prompt: '角色：……', imageGenArgs: { prompt: '角色：……', aspect_ratio: '4:3' },
}

async function withBackend(handler: (url: string, body: unknown) => { status?: number; json: unknown }, run: (api: StudyApi, seen: { method: string; url: string; auth: string | undefined; body: unknown }[]) => Promise<void>) {
  const seen: { method: string; url: string; auth: string | undefined; body: unknown }[] = []
  const server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', chunk => chunks.push(chunk))
    req.on('end', () => {
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : undefined
      seen.push({ method: req.method ?? '', url: req.url ?? '', auth: req.headers.authorization, body })
      const { status = 200, json } = handler(req.url ?? '', body)
      res.statusCode = status
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify(json))
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  try {
    await run(new StudyApi({ baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, tenantToken: 'tenant-token' }), seen)
  } finally {
    await new Promise(resolve => server.close(resolve))
  }
}

const tool = (api: StudyApi, name: string) => studioTools(api).find(t => t.name === name) as any
const exec = { signal: new AbortController().signal }

test('浏览器里的物料规格和提示词拼装，与后端权威版本逐字相同', () => {
  for (const file of ['materials.ts', 'prompts.ts']) {
    const source = new URL(`../../../study-mock/server/src/studio/${file}`, import.meta.url)
    assert.ok(existsSync(source), `找不到权威版本 ${file}`)
    assert.equal(readFileSync(new URL(`../src/client/studio/${file}`, import.meta.url), 'utf8'), readFileSync(source, 'utf8'), `${file} 两份不一致：改权威那份后运行 node scripts/sync-studio-core.mjs`)
  }
})

test('study_studio_materials：读后端目录；总览只列必填项，带 materialId 给全部字段', async () => {
  await withBackend(() => ({ json: CATALOG }), async (api, seen) => {
    const t = tool(api, 'study_studio_materials')
    const value = await t.execute({}, exec)
    assert.deepEqual(seen.map(r => [r.method, r.url, r.auth]), [['GET', '/api/studio/materials', 'Bearer tenant-token']])
    const overview = t.output.render({}, value)[0].text
    assert.match(overview, /- handheld · 手举牌：默认 30 × 20 cm；必填 title、shape/)
    const detail = t.output.render({ materialId: 'handheld' }, value)[0].text
    assert.match(detail, /尺寸（不填 sizeIndex 用 1）：0 = 40 × 30 cm；1 = 30 × 20 cm/)
    assert.match(detail, /- title（主口号 \/ 队名）：必填；会逐字画进图里；最多 16 字/)
    assert.match(detail, /- shape（轮廓类型）：必填；只影响画面，不是文字；只能是：矩形 \/ 圆形/)
    assert.match(detail, /只留位置、不让模型画：真实 Logo/)
  })
})

test('认不出的物料：列出可用的，不编', () => {
  assert.equal(describeCatalog(CATALOG, 'sign'), '没有物料 sign。可用的物料：handheld（手举牌）')
})

test('study_studio_prompt：只发调用方给了的参数；结果里写清怎么生成、核对什么、归档用哪个 id', async () => {
  await withBackend(() => ({ json: RESULT }), async (api, seen) => {
    const t = tool(api, 'study_studio_prompt')
    const value = await t.execute({ materialId: 'handheld', values: { shape: '圆形' }, projectId: 'p_1', model: 'minimax-H3' }, exec)
    assert.deepEqual(seen[0], { method: 'POST', url: '/api/studio/prompt', auth: 'Bearer tenant-token', body: { materialId: 'handheld', values: { shape: '圆形' }, projectId: 'p_1', model: 'minimax-H3' } })
    const text = t.output.render({}, value)[0].text
    assert.match(text, /成品 40 × 30 cm，出图比例 4:3。/)
    assert.match(text, /从项目资料带入：主口号 \/ 队名「探索队」。/)
    assert.match(text, /已用上这个项目的视觉规范（第 2 版）。/)
    assert.ok(text.includes(JSON.stringify(RESULT.imageGenArgs, null, 2)))
    assert.match(text, /出图后逐字核对这些文字：主口号 \/ 队名「探索队」。/)
    assert.match(text, /study_register_asset 的 materialId 用 sign。/)
  })
})

test('没有文字的物料、比例不一致：如实说', () => {
  const text = describePrompt({ ...RESULT, material: { ...RESULT.material, projectMaterialId: null }, exactRatio: false, drawn: [], filledFromProject: [], visualSpecRevision: null })
  assert.match(text, /出图比例 4:3（和成品比例不同）/)
  assert.match(text, /这张图不应出现任何文字。/)
  assert.ok(!text.includes('study_register_asset'))
  assert.ok(!text.includes('视觉规范'))
})

test('后端拒绝时，原因原样传回给模型', async () => {
  await withBackend(() => ({ status: 400, json: { error: 'unknown_field', message: '「研学条幅」没有字段 slogan。可用的字段：title（活动主标题）' } }), async (api) => {
    await assert.rejects(tool(api, 'study_studio_prompt').execute({ materialId: 'banner', values: { slogan: 'x' } }, exec), (error: unknown) =>
      error instanceof StudyApiError && error.status === 400 && /可用的字段：title（活动主标题）/.test(error.message))
  })
})
